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


class AgentRunsAndDetailsTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(engine)
        self.session = sessionmaker(bind=engine)()
        self.addCleanup(engine.dispose)
        self.addCleanup(self.session.close)
        self.now = utc_now().replace(tzinfo=None)
        self.session.add(WorkerStatus(last_heartbeat=self.now))
        self.note = NoteRecord(
            path="a/sono.md", slug="sono", title="Sono", content_hash="h"
        )
        self.session.add(self.note)
        self.session.commit()

    def job(self, job_type, status, started, finished=None, **values):
        job = JobRecord(
            type=job_type,
            status=status,
            note_id=self.note.id,
            note_path=self.note.path,
            started_at=self.now - started,
            completed_at=self.now - finished if finished is not None else None,
            **values,
        )
        self.session.add(job)
        self.session.commit()
        return job

    def test_runs_follow_a_note_from_agent_to_agent(self):
        from berrybrain_api.agent_activity import agent_runs

        parse = self.job(
            "PARSE_NOTE", "completed", timedelta(minutes=9), timedelta(minutes=8)
        )
        self.session.add(
            JobAttemptRecord(job_id=parse.id, job_type="PARSE_NOTE", stage="completed")
        )
        connect = self.job("FIND_CONNECTIONS", "running", timedelta(minutes=2))
        self.session.add(
            JobAttemptRecord(
                job_id=connect.id,
                job_type="FIND_CONNECTIONS",
                stage="model_calling",
                resolved_provider="ollama",
                resolved_model="qwen3:4b",
            )
        )
        self.job("ASSIMILATE_NOTE", "completed", timedelta(hours=3), timedelta(hours=2))
        self.session.commit()

        payload = agent_runs(self.session, minutes=60)

        self.assertEqual([run["id"] for run in payload["runs"]], [connect.id, parse.id])
        newest = payload["runs"][0]
        self.assertEqual(newest["agent"], "connector")
        self.assertEqual(newest["noteTitle"], "Sono")
        self.assertEqual(newest["stage"], "model_calling")
        self.assertEqual(newest["model"], "qwen3:4b")
        self.assertGreaterEqual(newest["durationMs"], 119_000)
        self.assertTrue(newest["startedAt"].endswith("Z"))
        self.assertEqual(payload["runs"][1]["durationMs"], 60_000)
        self.assertEqual(len(payload["agents"]), len(AGENTS))

    def test_details_tell_the_queue_the_history_and_the_failures(self):
        from berrybrain_api.agent_activity import agent_details

        self.job(
            "JUDGE_ARTIFACT", "completed", timedelta(minutes=30), timedelta(minutes=29)
        )
        self.job(
            "JUDGE_ARTIFACT",
            "failed",
            timedelta(minutes=20),
            timedelta(minutes=19),
            error_message="The model did not answer in 120 s.",
        )
        self.session.add(
            JobRecord(type="JUDGE_ARTIFACT", status="pending", note_id=self.note.id)
        )
        self.session.add(
            JobRecord(type="PARSE_NOTE", status="pending", note_id=self.note.id)
        )
        self.session.commit()

        details = agent_details(self.session, "judge")

        self.assertEqual(details["name"], "Judge")
        self.assertEqual(len(details["queue"]), 1)
        self.assertEqual(details["queue"][0]["noteTitle"], "Sono")
        self.assertEqual(
            [run["status"] for run in details["recent"]], ["failed", "completed"]
        )
        self.assertEqual(
            details["recent"][0]["error"], "The model did not answer in 120 s."
        )
        self.assertEqual(details["lastDay"]["completed"], 1)
        self.assertEqual(details["lastDay"]["failed"], 1)
        self.assertEqual(details["lastDay"]["medianSeconds"], 60)
        self.assertIsNone(agent_details(self.session, "nobody"))
