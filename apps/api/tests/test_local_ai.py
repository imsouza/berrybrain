import io
import json
import unittest
import urllib.error
from unittest.mock import patch

from pydantic import ValidationError
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from berrybrain_api import ai_gateway
from berrybrain_api.ai_configuration import (
    AIConfiguration,
    BackgroundSlot,
    HippoRagSlot,
    JudgeSlot,
    ModelSlot,
    background_route,
    configuration_fingerprint,
    provider_endpoint,
)
from berrybrain_api.ai_gateway import (
    GraphAIUnavailable,
    background_generation_config,
    generation_timeout,
    ollama_request_options,
)
from berrybrain_api.database import Base
from berrybrain_api.jobs import claim_next_job
from berrybrain_api.learning import PROMPT_GUIDANCE_CHARACTERS, prompt_guidance
from berrybrain_api.models import JobRecord
from berrybrain_api.routers.judge import _with_judge_route


def configuration(**values) -> AIConfiguration:
    slot = {"provider_id": "openai", "model_id": "chat"}
    return AIConfiguration(
        mode="cloud",
        endpoint_url="https://api.openai.com/v1",
        main=ModelSlot(**slot),
        embedding=ModelSlot(provider_id="openai", model_id="embed"),
        judge=JudgeSlot(**slot),
        hipporag=HippoRagSlot(**slot),
        **values,
    )


class LocalRequestTest(unittest.TestCase):
    def test_context_grows_in_steps_and_the_prompt_is_never_cut(self):
        short = ollama_request_options(300, 512)
        self.assertEqual(short["options"]["num_ctx"], 8192)
        self.assertFalse(short["truncate"])
        self.assertFalse(short["think"])
        self.assertEqual(
            ollama_request_options(30_000, 4096)["options"]["num_ctx"], 16_384
        )
        self.assertEqual(
            ollama_request_options(9_000_000, 4096)["options"]["num_ctx"], 32_768
        )

    def test_a_prompt_over_the_context_has_a_clear_error(self):
        body = json.dumps(
            {"error": "input (9000 tokens) exceeds the available context size"}
        ).encode()
        error = urllib.error.HTTPError(
            "http://ollama.test", 400, "Bad Request", {}, io.BytesIO(body)
        )
        with (
            patch.object(ai_gateway.urllib.request, "urlopen", side_effect=error),
            self.assertRaises(GraphAIUnavailable) as refused,
        ):
            ai_gateway._ollama_json(
                {"ollama_base_url": "http://ollama.test", "ollama_model": "qwen"},
                "prompt",
                "system",
                30,
                512,
            )
        self.assertEqual(refused.exception.failure_kind, "context_too_long")

    def test_a_local_model_has_more_time_than_the_cloud(self):
        self.assertEqual(generation_timeout({"provider": "cloud"}, 45), 45)
        self.assertEqual(generation_timeout({"provider": "local"}, 45), 300)


class BackgroundModelTest(unittest.TestCase):
    def setUp(self):
        self.background = BackgroundSlot(
            model_id="qwen3:4b", endpoint_url="http://192.168.0.20:11434/"
        )

    def test_only_ollama_is_accepted(self):
        with self.assertRaises(ValidationError):
            BackgroundSlot(provider_id="openai", model_id="chat")

    def test_the_route_uses_its_own_address_and_keeps_the_main_one(self):
        saved = configuration(background=self.background)
        route = background_route(saved)
        self.assertEqual(route["background_base_url"], "http://192.168.0.20:11434")
        self.assertEqual(
            provider_endpoint(saved, "openai"), "https://api.openai.com/v1"
        )
        self.assertNotEqual(
            configuration_fingerprint(saved), configuration_fingerprint(configuration())
        )

    def test_background_work_never_falls_back_to_the_cloud(self):
        config = {
            "provider": "cloud",
            "cloud_model": "chat",
            "fallback_cloud_model": "other",
            **background_route(configuration(background=self.background)),
        }
        routed = background_generation_config(config)
        self.assertEqual(routed["provider"], "local")
        self.assertEqual(routed["ollama_model"], "qwen3:4b")
        self.assertFalse([key for key in routed if key.startswith("fallback_")])
        self.assertEqual(_with_judge_route(config)["ollama_model"], "qwen3:4b")

    def test_each_kind_of_work_can_stay_in_the_cloud(self):
        self.background.generation = False
        config = {
            "provider": "cloud",
            **background_route(configuration(background=self.background)),
        }
        self.assertEqual(background_generation_config(config), config)
        self.assertEqual(_with_judge_route(config)["provider"], "local")


class PausedJobsTest(unittest.TestCase):
    def test_the_worker_receives_only_jobs_that_it_can_run(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        with sessionmaker(engine)() as session:
            session.add_all(
                [JobRecord(type="JUDGE_ARTIFACT"), JobRecord(type="PARSE_NOTE")]
            )
            session.commit()
            job = claim_next_job(session, excluded_types=["JUDGE_ARTIFACT"])
            self.assertEqual(job.type, "PARSE_NOTE")
            self.assertIsNone(
                claim_next_job(session, excluded_types=["JUDGE_ARTIFACT"])
            )
            waiting = claim_next_job(session)
            self.assertEqual((waiting.type, waiting.attempts), ("JUDGE_ARTIFACT", 1))


class PromptGuidanceTest(unittest.TestCase):
    def test_a_stored_signal_cannot_fill_the_request(self):
        signal = {
            "artifactKind": "node",
            "artifactKey": "k",
            "action": "edit",
            "after": {"label": "Grafo", "ai_summary": "x" * 50_000},
        }
        guidance = prompt_guidance(
            {"corrections": [signal] * 40, "instructions": ["Respect corrections."]}
        )
        size = len(json.dumps(guidance))
        self.assertLess(size, PROMPT_GUIDANCE_CHARACTERS + 400)
        self.assertEqual(guidance["corrections"][0]["values"]["label"], "Grafo")

    def test_no_feedback_adds_nothing(self):
        self.assertEqual(prompt_guidance({"instructions": ["x"]}), {})


if __name__ == "__main__":
    unittest.main()
