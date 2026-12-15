import unittest
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException
from sqlalchemy import create_engine, inspect, select, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from berrybrain_api.ai_gateway import generate_graph_answer
from berrybrain_api.ai_usage import (
    collect_usage,
    load_model_prices,
    record_response_usage,
    save_model_prices,
    usage_report,
)
from berrybrain_api.database import Base, ensure_sqlite_columns
from berrybrain_api.models import ModelInvocationRecord
from berrybrain_api.routers import ai_configuration as routes


class UsageCollectionTest(unittest.TestCase):
    def test_both_response_formats_and_retries_are_added(self):
        with collect_usage() as usage:
            record_response_usage(
                {"usage": {"prompt_tokens": 10, "completion_tokens": 2, "cost": 0.5}}
            )
            record_response_usage({"prompt_eval_count": 7, "eval_count": 3})
        self.assertEqual((usage.input_tokens, usage.output_tokens), (17, 5))
        self.assertEqual(usage.cost_usd, 0.5)

    def test_a_response_without_usage_stays_unmeasured(self):
        with collect_usage() as usage:
            for payload in (
                {"choices": []},
                "text",
                {"usage": {"prompt_tokens": True, "completion_tokens": -1}},
                {"usage": {"cost": float("nan")}},
            ):
                record_response_usage(payload)
        self.assertIsNone(usage.input_tokens)
        self.assertIsNone(usage.output_tokens)
        self.assertEqual(usage.cost_usd, 0.0)


class UsageReportTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine)
        self.session = self.sessions()
        self.addCleanup(self.session.close)

    def call(self, model="cloud-a", **values):
        defaults = {
            "capability": "graph_inference",
            "provider": "cloud",
            "model": model,
            "prompt_version": "artifact-judge.v3.md",
            "status": "completed",
            "remote": True,
            "started_at": datetime.now(UTC),
        }
        self.session.add(ModelInvocationRecord(**{**defaults, **values}))
        self.session.commit()

    async def test_a_model_call_stores_its_tokens(self):
        def answer(*_args, **_kwargs):
            record_response_usage({"prompt_eval_count": 120, "eval_count": 8})
            return {"answer": "grounded"}

        with patch("berrybrain_api.ai_gateway._ollama_json", side_effect=answer):
            await generate_graph_answer(
                {
                    "provider": "local",
                    "ollama_base_url": "http://ollama.test",
                    "ollama_model": "qwen",
                },
                "question",
                "system",
                session=self.session,
                prompt_version="ask-answer.v1",
            )
        record = self.session.scalars(select(ModelInvocationRecord)).one()
        self.assertEqual((record.input_tokens, record.output_tokens), (120, 8))
        report = usage_report(self.session)
        self.assertEqual(report["tasks"][0]["name"], "ask-answer")
        self.assertEqual(report["total"]["costUsd"], 0.0)
        self.assertTrue(report["total"]["costComplete"])

    def test_owner_prices_apply_to_measured_tokens_only(self):
        self.call(input_tokens=1_000_000, output_tokens=500_000)
        self.call("reports-cost", input_tokens=10, estimated_cost_usd=0.25)
        before = usage_report(self.session)
        self.assertFalse(before["total"]["costComplete"])
        self.assertEqual(before["unpricedModels"], ["cloud-a"])
        self.assertEqual(before["total"]["costUsd"], 0.25)

        save_model_prices(self.session, {"cloud-a": {"input": 0.1, "output": 0.4}})
        after = usage_report(self.session)
        self.assertTrue(after["total"]["costComplete"])
        self.assertEqual(after["total"]["costUsd"], 0.55)
        self.assertEqual(after["unpricedModels"], [])

    def test_a_cloud_call_without_token_count_has_an_unknown_cost(self):
        save_model_prices(self.session, {"cloud-a": {"input": 1, "output": 1}})
        self.call()
        report = usage_report(self.session)
        self.assertFalse(report["total"]["costComplete"])
        self.assertEqual(report["total"]["measuredCalls"], 0)
        self.assertEqual(report["unpricedModels"], [])

    def test_failed_calls_and_old_calls(self):
        self.call(status="failed")
        self.call(started_at=datetime.now(UTC) - timedelta(days=40), input_tokens=9)
        report = usage_report(self.session, days=30)
        self.assertEqual((report["total"]["calls"], report["total"]["failed"]), (1, 1))
        self.assertTrue(report["total"]["costComplete"])
        self.assertEqual(len(report["daily"]), 1)

    def test_local_and_cloud_tokens_are_kept_apart(self):
        self.call(input_tokens=900, output_tokens=100)
        self.call(
            "qwen3:4b",
            remote=False,
            provider="ollama",
            input_tokens=300,
            output_tokens=20,
        )
        self.call("qwen3:4b", remote=False, provider="ollama", status="failed")
        report = usage_report(self.session)
        for bucket in (report["total"], report["daily"][0], report["tasks"][0]):
            self.assertEqual((bucket["cloudCalls"], bucket["cloudTokens"]), (1, 1000))
            self.assertEqual((bucket["localCalls"], bucket["localTokens"]), (2, 320))
        local = next(model for model in report["models"] if model["name"] == "qwen3:4b")
        self.assertEqual((local["localTokens"], local["cloudTokens"]), (320, 0))

    def test_invalid_prices_are_refused(self):
        for price in (
            {"input": -1},
            {"input": "1"},
            {"input": True},
            {"output": float("inf")},
        ):
            with self.subTest(price=price), self.assertRaises(ValueError):
                save_model_prices(self.session, {"cloud-a": price})
        self.assertEqual(load_model_prices(self.session), {})

    def test_only_the_worker_can_add_a_call(self):
        payload = routes.WorkerInvocationPayload(
            capability="embedding",
            provider="ollama",
            model="bge-m3",
            task="embedding",
            remote=False,
            succeeded=True,
            latency_ms=12,
            input_tokens=44,
        )
        with patch.object(routes, "SessionLocal", self.sessions):
            with (
                patch.object(routes, "is_service_request", return_value=False),
                self.assertRaises(HTTPException) as refused,
            ):
                routes.record_worker_invocation(payload, SimpleNamespace())
            self.assertEqual(refused.exception.status_code, 403)
            with patch.object(routes, "is_service_request", return_value=True):
                routes.record_worker_invocation(payload, SimpleNamespace())
            report = routes.get_ai_usage(days=7)
        self.assertEqual(report["total"]["calls"], 1)
        self.assertEqual(report["models"][0]["inputTokens"], 44)

    def test_an_old_database_receives_the_columns_and_the_index(self):
        with self.engine.begin() as connection:
            for column in ("input_tokens", "output_tokens"):
                connection.execute(
                    text(f"ALTER TABLE model_invocations DROP COLUMN {column}")
                )
            connection.execute(text("DROP INDEX ix_model_invocations_started_at"))
        ensure_sqlite_columns(self.engine)
        columns = {
            column["name"]
            for column in inspect(self.engine).get_columns("model_invocations")
        }
        self.assertLessEqual({"input_tokens", "output_tokens"}, columns)
        with self.engine.connect() as connection:
            plan = connection.execute(
                text(
                    "EXPLAIN QUERY PLAN SELECT count(*) FROM model_invocations "
                    "WHERE started_at >= '2026-01-01'"
                )
            ).all()
        self.assertIn("ix_model_invocations_started_at", str(plan))


if __name__ == "__main__":
    unittest.main()
