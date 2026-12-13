"""The Judge must not evaluate the same content again on every heartbeat."""

import asyncio
import json
import unittest
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from sqlalchemy import create_engine, func, inspect, select, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from berrybrain_api.agent_monitor import ensure_agent_monitoring
from berrybrain_api.database import Base, ensure_sqlite_columns
from berrybrain_api.judge_committee import JudgeConfig, JudgeMode, save_judge_config
from berrybrain_api.models import (
    ArtifactEvaluationRecord,
    GraphEdgeRecord,
    GraphNodeRecord,
    JobRecord,
    NoteRecord,
)
from berrybrain_api.routers.judge import (
    EvaluateInternalRequest,
    evaluate_artifact_internal,
)

REVIEW = {
    "verdict": "review",
    "rubric": {
        "accuracy": 7,
        "relevance": 7,
        "semantic_coherence": 7,
        "evidence_quality": 7,
        "clarity": 7,
    },
    "reasoning": "A person should decide.",
}


class JudgeRepetition(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine)
        self.configuration = SimpleNamespace(
            validated_at=datetime.now(UTC), configuration_fingerprint="model-a"
        )
        self.model = AsyncMock(return_value=REVIEW)
        for target, value in (
            ("berrybrain_api.routers.judge.SessionLocal", self.sessions),
            (
                "berrybrain_api.ai_gateway.get_ai_config",
                lambda session: {
                    "provider": "cloud",
                    "judge_provider": "nvidia-nim",
                    "judge_model": "judge",
                },
            ),
            ("berrybrain_api.ai_gateway.generate_graph_answer", self.model),
            (
                "berrybrain_api.agent_monitor.load_configuration",
                lambda session: self.configuration,
            ),
            (
                "berrybrain_api.judge_inputs.load_configuration",
                lambda session: self.configuration,
            ),
            (
                "berrybrain_api.ai_configuration.load_configuration",
                lambda session: self.configuration,
            ),
        ):
            patcher = patch(target, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        with self.sessions() as session:
            note = NoteRecord(
                title="Source", slug="s", path="inbox/s.md", content_hash="v1"
            )
            session.add(note)
            session.flush()
            nodes = [
                GraphNodeRecord(
                    type="concept",
                    label=f"Concept {index}",
                    status="suggested",
                    semantic_status="active",
                    semantic_state="completed",
                    ai_summary="done",
                    created_by="ai",
                    source_note_ids=json.dumps([note.id]),
                )
                for index in range(2)
            ]
            session.add_all(nodes)
            session.flush()
            session.add(
                GraphEdgeRecord(
                    source_node_id=nodes[0].id,
                    target_node_id=nodes[1].id,
                    type="related_to",
                    label="related",
                    reason="Both appear in the source.",
                    evidence='["Source"]',
                    source_note_ids=json.dumps([note.id]),
                    status="suggested",
                    semantic_status="active",
                    created_by="ai",
                )
            )
            session.commit()

    def cycle(self, times=1):
        """One heartbeat followed by the worker draining the Judge queue."""
        for _ in range(times):
            with self.sessions() as session:
                ensure_agent_monitoring(session)
                jobs = session.scalars(
                    select(JobRecord).where(
                        JobRecord.type == "JUDGE_ARTIFACT",
                        JobRecord.status == "pending",
                    )
                ).all()
                payloads = []
                for job in jobs:
                    payloads.append(json.loads(job.payload))
                    job.status = "completed"
                session.commit()
            for payload in payloads:
                asyncio.run(
                    evaluate_artifact_internal(
                        EvaluateInternalRequest(
                            artifact_type=payload["artifact_type"],
                            artifact_id=payload["artifact_id"],
                            artifact_version=payload["artifact_version"],
                        )
                    )
                )

    def evaluations(self):
        with self.sessions() as session:
            return session.scalar(select(func.count(ArtifactEvaluationRecord.id)))

    def touch(self, model, **values):
        with self.sessions() as session:
            row = session.scalar(select(model).order_by(model.id).limit(1))
            for name, value in values.items():
                setattr(row, name, value)
            if hasattr(row, "updated_at"):
                row.updated_at = datetime.now(UTC) + timedelta(seconds=30)
            session.commit()

    def test_review_is_judged_once_while_nothing_changes(self):
        self.cycle(30)
        self.assertEqual(self.model.await_count, 3)
        self.assertEqual(self.evaluations(), 3)

    def test_touched_but_unchanged_artifact_is_not_judged_again(self):
        self.cycle(2)
        self.touch(GraphEdgeRecord)
        self.cycle(3)
        self.assertEqual(self.model.await_count, 3)

    def test_an_invalid_stored_verdict_is_judged_once_more(self):
        self.cycle(2)
        for calls, status in enumerate(("best", "", ")"), start=4):
            with self.subTest(status=status):
                with self.sessions() as session:
                    session.scalar(select(GraphEdgeRecord)).quality_gate_status = status
                    session.commit()
                self.cycle(3)
                self.assertEqual(self.model.await_count, calls)
                with self.sessions() as session:
                    self.assertEqual(
                        session.scalar(select(GraphEdgeRecord.quality_gate_status)),
                        "review",
                    )

    def test_changed_content_source_or_policy_is_judged_once_more(self):
        self.cycle(2)
        self.touch(GraphEdgeRecord, reason="They share a mechanism.")
        self.cycle(3)
        self.assertEqual(self.model.await_count, 4)

        self.touch(NoteRecord, content_hash="v2")
        self.touch(GraphNodeRecord)
        self.cycle(3)
        self.assertEqual(self.model.await_count, 5)

        self.configuration.configuration_fingerprint = "model-b"
        self.cycle(3)
        self.assertEqual(self.model.await_count, 8)

    def test_deterministic_mode_records_one_review_per_artifact(self):
        with self.sessions() as session:
            save_judge_config(session, JudgeConfig(mode=JudgeMode.DETERMINISTIC))
        self.cycle(20)
        self.assertEqual(self.evaluations(), 3)
        self.model.assert_not_awaited()

    def test_exhausted_evaluation_is_left_to_job_recovery(self):
        with self.sessions() as session:
            ensure_agent_monitoring(session)
            for job in session.scalars(
                select(JobRecord).where(JobRecord.type == "JUDGE_ARTIFACT")
            ):
                job.status = "dead_letter"
            session.commit()
            before = session.scalar(select(func.count(JobRecord.id)))
            ensure_agent_monitoring(session)
            self.assertEqual(session.scalar(select(func.count(JobRecord.id))), before)

    def test_evaluations_from_older_versions_are_not_repeated(self):
        self.cycle(1)
        with self.sessions() as session:
            session.execute(
                text(
                    "UPDATE artifact_evaluations "
                    "SET input_fingerprint = '', input_checked_at = NULL"
                )
            )
            session.commit()
        self.cycle(5)
        self.assertEqual(self.model.await_count, 3)

    def test_existing_database_receives_the_new_columns(self):
        with self.engine.begin() as connection:
            for column in ("input_fingerprint", "input_checked_at"):
                connection.execute(
                    text(f"ALTER TABLE artifact_evaluations DROP COLUMN {column}")
                )
        ensure_sqlite_columns(self.engine)
        columns = {
            column["name"]
            for column in inspect(self.engine).get_columns("artifact_evaluations")
        }
        self.assertLessEqual({"input_fingerprint", "input_checked_at"}, columns)


if __name__ == "__main__":
    unittest.main()
