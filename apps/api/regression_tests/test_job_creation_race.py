"""Two requests that create the same job at once must share one job."""

import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import create_engine, func, select, text
from sqlalchemy.orm import sessionmaker

from berrybrain_api import jobs
from berrybrain_api.database import Base
from berrybrain_api.models import JobRecord, NoteRecord

ACTIVE_JOB_INDEX = (
    "CREATE UNIQUE INDEX idx_jobs_active_idempotency_key ON jobs(idempotency_key) "
    "WHERE idempotency_key != '' AND status IN ('pending', 'running')"
)
PAYLOAD = {"idempotency_key": "stats:1"}


class JobCreationRace(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        engine = create_engine(
            f"sqlite:///{Path(folder.name) / 'jobs.db'}", connect_args={"timeout": 30}
        )
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        with engine.begin() as connection:
            connection.execute(text(ACTIVE_JOB_INDEX))
        self.sessions = sessionmaker(engine, autoflush=False)

    def count(self):
        with self.sessions() as session:
            return session.scalar(select(func.count(JobRecord.id)))

    def create(self, **options):
        with self.sessions() as session:
            job = jobs.create_job(session, jobs.UPDATE_GRAPH_STATS, PAYLOAD, **options)
            return job.id

    def test_a_job_created_after_the_check_is_reused(self):
        first = self.create()
        check, answers = jobs._active_job, [None]

        def late_check(session, key):
            return answers.pop() if answers else check(session, key)

        for autocommit in (True, False):
            answers[:] = [None]
            with (
                self.subTest(autocommit=autocommit),
                patch.object(jobs, "_active_job", late_check),
            ):
                self.assertEqual(self.create(autocommit=autocommit), first)
                self.assertEqual(answers, [])
        self.assertEqual(self.count(), 1)

    def test_concurrent_requests_create_one_job(self):
        start, found, errors = threading.Barrier(8), set(), []

        def request():
            start.wait()
            try:
                found.add(self.create())
            except Exception as error:
                errors.append(error)

        threads = [threading.Thread(target=request) for _ in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(errors, [])
        self.assertEqual((len(found), self.count()), (1, 1))

    def test_a_finished_job_does_not_block_a_new_one(self):
        first = self.create()
        with self.sessions() as session:
            session.get(JobRecord, first).status = jobs.COMPLETED
            session.commit()
        self.assertNotEqual(self.create(), first)

    def test_without_autocommit_the_caller_decides(self):
        with self.sessions() as session:
            note = NoteRecord(
                title="N", slug="n", path="n.md", content="", content_hash="h"
            )
            session.add(note)
            jobs.create_job(session, jobs.UPDATE_GRAPH_STATS, PAYLOAD, autocommit=False)
            self.assertIsNotNone(note.id)
            session.rollback()
        self.assertEqual(self.count(), 0)


if __name__ == "__main__":
    unittest.main()
