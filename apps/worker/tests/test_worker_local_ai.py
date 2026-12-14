import json
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from berrybrain_worker import main, ollama_gateway, resilience
from berrybrain_worker.api_client import claim_next_job
from berrybrain_worker.config import WorkerSettings
from berrybrain_worker.model_usage import collect_usage, record_response_usage
from berrybrain_worker.ollama_gateway import OllamaError, context_size, generate_json

BACKGROUND = {
    "configuration_valid": True,
    "provider": "cloud",
    "cloud_api_url": "https://provider.test/v1",
    "cloud_api_key": "key",
    "cloud_model": "cloud-model",
    "remote_content_consent": "true",
    "background_generation": "true",
    "background_judge": "true",
    "background_model": "qwen3:4b",
    "background_base_url": "http://ollama.test",
}


def ollama(status=200, **payload):
    """Run the gateway against a fake Ollama and keep the requests."""
    requests = []

    def answer(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        return httpx.Response(status, json=payload)

    client = httpx.AsyncClient
    return requests, patch.object(
        ollama_gateway.httpx,
        "AsyncClient",
        lambda **options: client(transport=httpx.MockTransport(answer), **options),
    )


class LocalAnswerTest(unittest.IsolatedAsyncioTestCase):
    async def test_json_is_read_and_tokens_are_counted(self):
        requests, server = ollama(
            response='Here it is:\n```json\n{"summary": "ok"}\n```',
            prompt_eval_count=90,
            eval_count=12,
        )
        with server, collect_usage() as usage:
            answer = await generate_json("http://ollama.test", "qwen", "prompt")
        self.assertEqual(answer, {"summary": "ok"})
        self.assertEqual((usage.input_tokens, usage.output_tokens), (90, 12))
        self.assertEqual(requests[0]["format"], "json")
        self.assertFalse(requests[0]["truncate"])
        self.assertFalse(requests[0]["think"])

    async def test_an_answer_that_is_not_json_is_an_error(self):
        for response in ("", "I cannot do that.", "[1, 2]"):
            _requests, server = ollama(response=response)
            with (
                self.subTest(response=response),
                server,
                self.assertRaises(OllamaError),
            ):
                await generate_json("http://ollama.test", "qwen", "prompt")

    async def test_a_prompt_over_the_context_says_what_to_do(self):
        _requests, server = ollama(
            400, error="input (9000 tokens) exceeds the available context size"
        )
        with server, self.assertRaisesRegex(OllamaError, "OLLAMA_NUM_CTX") as failed:
            await generate_json("http://ollama.test", "qwen", "prompt")
        self.assertTrue(resilience.is_permanent_job_error(failed.exception))

    def test_context_grows_in_steps(self):
        self.assertEqual(context_size(300, 8192), 8192)
        self.assertEqual(context_size(30_000, 8192), 16_384)
        self.assertEqual(context_size(9_000_000, 8192), 32_768)

    def test_a_response_without_usage_stays_unmeasured(self):
        with collect_usage() as usage:
            record_response_usage({"choices": []})
            record_response_usage({"usage": {"prompt_tokens": True}})
        self.assertIsNone(usage.input_tokens)


class BackgroundWorkTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        resilience._provider_circuit.clear()
        self.addCleanup(resilience._provider_circuit.clear)
        self.client = AsyncMock()
        self.settings = WorkerSettings(api_url="http://api", local_ai_timeout=300)

    def configure(self, **values):
        patcher = patch.object(main, "_ai_config", {**BACKGROUND, **values})
        patcher.start()
        self.addCleanup(patcher.stop)

    async def call(self):
        return await main.ollama_call(
            self.client, "http://api", self.settings, "inbox/a.md", "old-env", "prompt"
        )

    async def test_background_work_uses_the_local_model_and_reports_it(self):
        self.configure()
        local = AsyncMock(return_value={"summary": "ok"})
        cloud = AsyncMock()
        with (
            patch.object(main, "generate_json", local),
            patch.object(main, "cloud_generate_json", cloud),
            patch.object(main, "check_health", AsyncMock(return_value=True)),
        ):
            self.assertEqual(await self.call(), {"summary": "ok"})
        cloud.assert_not_awaited()
        self.assertEqual(local.await_args.args[:2], ("http://ollama.test", "qwen3:4b"))
        self.assertEqual(local.await_args.args[4], 300)
        report = next(
            call.kwargs["json"]
            for call in self.client.post.await_args_list
            if call.args[0].endswith("/api/v1/ai/usage")
        )
        self.assertEqual((report["provider"], report["model"]), ("ollama", "qwen3:4b"))
        self.assertFalse(report["remote"])
        self.assertTrue(report["succeeded"])

    async def test_without_a_background_model_the_main_model_answers(self):
        self.configure(background_generation="false")
        cloud = AsyncMock(return_value={"summary": "ok"})
        with patch.object(main, "cloud_generate_json", cloud):
            await self.call()
        self.assertEqual(cloud.await_args.args[2], "cloud-model")

    async def test_a_failed_call_is_reported_and_never_goes_to_the_cloud(self):
        self.configure()
        cloud = AsyncMock()
        with (
            patch.object(main, "cloud_generate_json", cloud),
            patch.object(main, "check_health", AsyncMock(return_value=False)),
            self.assertRaises(OllamaError),
        ):
            await self.call()
        cloud.assert_not_awaited()
        report = self.client.post.await_args_list[-1].kwargs["json"]
        self.assertFalse(report["succeeded"])

    async def test_jobs_wait_while_ollama_is_off(self):
        self.configure()
        with patch.object(main, "check_health", AsyncMock(return_value=False)):
            waiting = await main.paused_job_types()
        self.assertIn("JUDGE_ARTIFACT", waiting)
        self.assertNotIn("PARSE_NOTE", waiting)
        with patch.object(main, "check_health", AsyncMock(return_value=True)):
            self.assertEqual(await main.paused_job_types(), set())

    async def test_jobs_wait_until_the_ai_setup_ends(self):
        self.configure(configuration_valid=False)
        waiting = await main.paused_job_types()
        self.assertEqual(waiting, main.AI_REQUIRED_JOB_TYPES)

    async def test_a_changed_configuration_applies_to_the_next_claim(self):
        self.configure()
        ready = {**BACKGROUND, "background_generation": "false"}
        self.client.get.side_effect = [
            httpx.Response(200, json=values)
            for values in ({"configuration_valid": False}, ready, ready)
        ]
        claims = []

        async def claim(_client, _api_url, paused):
            claims.append(set(paused))
            if len(claims) == 2:
                raise RuntimeError("stop")

        with (
            patch.object(main, "CONFIG_MAX_AGE_SECONDS", -1),
            patch.object(main, "claim_next_job", claim),
            patch.object(main, "check_health", AsyncMock(return_value=True)),
            patch.object(main.asyncio, "sleep", AsyncMock()),
            self.assertRaisesRegex(RuntimeError, "stop"),
        ):
            self.settings.max_concurrent_jobs = 1
            await main.run_loop(self.client, self.settings)
        self.assertEqual(claims[-1], set())

    async def test_cloud_work_does_not_wait_for_ollama(self):
        self.configure(background_generation="false", background_judge="false")
        offline = AsyncMock(return_value=False)
        with patch.object(main, "check_health", offline):
            self.assertEqual(await main.paused_job_types(), set())
        offline.assert_not_awaited()
        self.assertEqual(main.worker_ai_mode(), "cloud")

    async def test_the_claim_names_the_waiting_jobs(self):
        seen = []

        def answer(request: httpx.Request) -> httpx.Response:
            seen.append(request.url.params.get_list("exclude"))
            return httpx.Response(200, json={"job": None})

        async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as client:
            await claim_next_job(client, "http://api", {"B", "A"})
            await claim_next_job(client, "http://api")
        self.assertEqual(seen, [["A", "B"], []])

    async def test_an_incomplete_answer_is_tried_again(self):
        self.configure()
        self.client.get.return_value = httpx.Response(
            200,
            json={"sourceFingerprint": "a", "label": "Graph"},
            request=httpx.Request("GET", "http://api"),
        )
        answer = AsyncMock(return_value={"meaning_in_context": "only one field"})
        with (
            patch.object(main, "ollama_call", answer),
            self.assertRaises(resilience.IncompleteAnswerError) as failed,
        ):
            await main.process_enrich_graph_node(
                self.client, self.settings, {"id": 1}, {"node_id": 2}
            )
        self.assertFalse(resilience.is_permanent_job_error(failed.exception))
        message = resilience.format_job_failure("ENRICH_GRAPH_NODE", failed.exception)
        self.assertIn("incomplete AI response", message)
        self.assertNotIn("source note", message)

    def test_names_of_the_prompt_example_are_dropped(self):
        result = main.without_prompt_examples(
            {
                "entities": [{"name": "Entity name"}, {"name": "Docker"}],
                "context": {"domain": "x"},
                "confidence": 0.8,
            }
        )
        self.assertEqual(result["entities"], [{"name": "Docker"}])
        self.assertEqual(result["context"], {"domain": "x"})

    def test_a_local_timeout_is_not_tried_again(self):
        self.assertTrue(
            resilience.is_local_model_timeout(OllamaError("Ollama timeout after 300s"))
        )
        self.assertFalse(resilience.is_local_model_timeout(TimeoutError()))
        self.assertGreater(
            resilience.timeout_for_job(self.settings, "JUDGE_ARTIFACT", local=True),
            resilience.timeout_for_job(self.settings, "JUDGE_ARTIFACT"),
        )


if __name__ == "__main__":
    unittest.main()
