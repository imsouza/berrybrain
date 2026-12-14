import unittest
from datetime import timedelta
from unittest.mock import patch

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from berrybrain_api import agent_activity
from berrybrain_api.agent_activity import AGENTS, live_agents, report_paused_types
from berrybrain_api.database import Base
from berrybrain_api.home_summary import _recent_failures
from berrybrain_api.jobs import utc_now
from berrybrain_api.models import (
    JobAttemptRecord,
    JobRecord,
    NoteRecord,
    WorkerStatus,
)


class LiveAgentsTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(engine)
        self.session = sessionmaker(bind=engine)()
        self.addCleanup(engine.dispose)
        self.addCleanup(self.session.close)
        self.addCleanup(report_paused_types, set())
        report_paused_types(set())
        self.now = utc_now()

    def worker(self, age=timedelta(seconds=5)):
        self.session.add(WorkerStatus(last_heartbeat=self.now - age))
        self.session.commit()

    def job(self, job_type, status, **values):
        job = JobRecord(type=job_type, status=status, **values)
        self.session.add(job)
        self.session.commit()
        return job

    def agent(self, agent_id):
        payload = live_agents(self.session)
        return next(item for item in payload["agents"] if item["id"] == agent_id)

    def test_every_worker_job_belongs_to_exactly_one_agent(self):
        types = [job_type for agent in AGENTS for job_type in agent.job_types]
        self.assertEqual(len(types), len(set(types)))

    def test_a_running_job_shows_note_stage_and_model(self):
        self.worker()
        note = NoteRecord(
            path="a/grafo.md", slug="grafo", title="Grafo", content_hash="h"
        )
        self.session.add(note)
        self.session.commit()
        job = self.job(
            "FIND_CONNECTIONS",
            "running",
            note_id=note.id,
            note_path=note.path,
            started_at=self.now - timedelta(seconds=40),
        )
        for stage, model in (("claimed", ""), ("model_calling", "qwen3:4b")):
            self.session.add(
                JobAttemptRecord(
                    job_id=job.id,
                    job_type=job.type,
                    stage=stage,
                    resolved_model=model,
                )
            )
        self.session.commit()

        agent = self.agent("connector")

        self.assertEqual(agent["state"], "working")
        shown = agent["jobs"][0]
        self.assertEqual(shown["noteTitle"], "Grafo")
        self.assertEqual(shown["stage"], "model_calling")
        self.assertEqual(shown["model"], "qwen3:4b")
        self.assertGreaterEqual(shown["elapsedSeconds"], 40)

    def test_waiting_idle_and_the_last_day(self):
        self.worker()
        self.job("JUDGE_ARTIFACT", "pending")
        self.job("JUDGE_ARTIFACT", "completed", completed_at=self.now)
        self.job("JUDGE_ARTIFACT", "dead_letter", completed_at=self.now)
        self.job(
            "JUDGE_ARTIFACT", "completed", completed_at=self.now - timedelta(days=3)
        )

        judge = self.agent("judge")

        self.assertEqual((judge["state"], judge["queued"]), ("waiting", 1))
        self.assertEqual(judge["completedLastDay"], 1)
        self.assertEqual(judge["failedLastDay"], 1)
        self.assertEqual(self.agent("reader")["state"], "idle")

    def test_jobs_that_the_worker_holds_are_paused_until_the_report_is_old(self):
        self.worker()
        self.job("GENERATE_EMBEDDING", "pending")
        report_paused_types({"GENERATE_EMBEDDING"})
        self.assertEqual(self.agent("memory")["state"], "paused")
        self.job("HIPP_INDEX", "pending")
        self.assertEqual(self.agent("memory")["state"], "waiting")

        later = agent_activity.time.monotonic() + 600
        with patch.object(agent_activity.time, "monotonic", return_value=later):
            self.assertEqual(agent_activity.paused_types(), frozenset())

    def test_no_agent_works_while_the_worker_is_offline(self):
        self.job("PARSE_NOTE", "running", started_at=self.now)
        self.assertEqual(self.agent("reader")["state"], "offline")
        self.worker(age=timedelta(minutes=5))
        payload = live_agents(self.session)
        self.assertFalse(payload["worker"]["online"])
        self.assertEqual(payload["working"], 0)
        self.assertEqual({item["state"] for item in payload["agents"]}, {"offline"})

    def test_old_failures_do_not_ask_for_attention(self):
        self.job("PARSE_NOTE", "failed", completed_at=self.now)
        self.job("PARSE_NOTE", "failed", completed_at=self.now - timedelta(days=30))
        self.assertEqual(_recent_failures(self.session, self.now), 1)


if __name__ == "__main__":
    unittest.main()
