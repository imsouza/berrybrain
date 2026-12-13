import json
import unittest
from types import SimpleNamespace

import httpx

from berrybrain_worker.main import process_create_note_from_insight


class CreateNoteFromInsightTest(unittest.IsolatedAsyncioTestCase):
    async def run_job(self, insight_response: httpx.Response) -> list[httpx.Request]:
        requests: list[httpx.Request] = []

        def respond(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            if request.url.path == "/api/v1/insights/id/77":
                return insight_response
            return httpx.Response(200, json={"note": {"path": "permanent/x.md"}})

        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            await process_create_note_from_insight(
                client,
                SimpleNamespace(api_url="http://api.test"),
                {"id": 5},
                {"insight_id": 77},
            )
        return requests

    async def test_note_goes_to_a_folder_that_the_api_accepts(self) -> None:
        requests = await self.run_job(
            httpx.Response(
                200,
                json={"insight": {"id": 77, "title": "Monsoon", "evidence": ["a"]}},
            )
        )
        created = next(item for item in requests if item.url.path == "/api/v1/notes")
        self.assertEqual(json.loads(created.content)["folder"], "permanent")
        paths = [item.url.path for item in requests]
        self.assertIn("/api/v1/insights/77/converted-to-note", paths)
        self.assertTrue(paths[-1].endswith("/complete"), paths)

    async def test_missing_insight_fails_without_creating_a_note(self) -> None:
        requests = await self.run_job(httpx.Response(404, json={"detail": "x"}))
        paths = [item.url.path for item in requests]
        self.assertNotIn("/api/v1/notes", paths)
        self.assertTrue(any("/fail" in path for path in paths), paths)


if __name__ == "__main__":
    unittest.main()
