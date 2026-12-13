"""Similarity, concept candidates, request limits and client identification."""

import os
import subprocess
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from starlette.requests import Request
from starlette.responses import Response

from berrybrain_api import security, settings_store
from berrybrain_api.concept_extraction import _extract_content_concepts
from berrybrain_api.config import Settings
from berrybrain_api.database import Base
from berrybrain_api.models import (
    InsightRecord,
    LoginAttemptRecord,
    NoteRecord,
    SettingRecord,
    UserRecord,
)
from berrybrain_api.routers import auth, insights, monitor
from berrybrain_api.services import (
    find_similar_chunk_notes,
    find_similar_chunks_by_vector,
    find_similar_notes,
    store_embedding,
)
from berrybrain_api.vector_store import index_knowledge_base

ROOT = Path(__file__).resolve().parents[3]


class DatabaseCase(unittest.TestCase):
    def setUp(self):
        engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.sessions = sessionmaker(engine)
        self.session = self.sessions()
        self.addCleanup(self.session.close)

    def note(self, name, *vectors, model="model-a"):
        note = NoteRecord(
            title=name,
            slug=name,
            path=f"inbox/{name}.md",
            content=f"Text of {name}",
            content_hash=f"hash-{name}",
        )
        self.session.add(note)
        self.session.commit()
        for index, vector in enumerate(vectors):
            store_embedding(
                self.session,
                note.id,
                note.content_hash,
                vector,
                model,
                chunk_index=index,
                chunk_text=f"{name} {index}",
                provider="cloud",
            )
        return note


class Similarity(DatabaseCase):
    def test_note_with_several_chunks_appears_once_with_its_best_score(self):
        source = self.note("source", [1.0, 0.0], [0.0, 1.0])
        long_note = self.note("long", [0.0, 1.0], [1.0, 0.1], [0.5, 0.5])
        other = self.note("other", [0.2, 1.0])
        results = find_similar_notes(
            self.session, [1.0, 0.0], exclude_note_id=source.id, limit=2
        )
        self.assertEqual([row["note_id"] for row in results], [long_note.id, other.id])
        self.assertAlmostEqual(results[0]["similarity"], 0.995, places=3)

    def test_route_accepts_a_note_with_several_chunks(self):
        source = self.note("source", [1.0, 0.0], [0.0, 1.0])
        self.note("other", [1.0, 0.0])
        with patch.object(monitor, "SessionLocal", self.sessions):
            result = monitor.similar_notes(source.id)
        self.assertEqual([row["title"] for row in result["similar"]], ["other"])

    def test_vectors_of_different_models_are_not_compared(self):
        source = self.note("source", [1.0, 0.0])
        self.note("same", [1.0, 0.1])
        self.note("foreign", [1.0, 0.0], model="model-b")
        by_chunk = find_similar_chunk_notes(self.session, source.id)
        self.assertEqual([row["title"] for row in by_chunk], ["same"])
        by_query = find_similar_chunks_by_vector(
            self.session, [1.0, 0.0], model="model-a"
        )
        self.assertEqual({row["title"] for row in by_query}, {"source", "same"})

    def test_local_index_does_not_pay_for_embeddings_it_would_discard(self):
        self.note("one", [1.0, 0.0])
        self.session.add(SettingRecord(key="kb_vector_store", value="sqlite"))
        self.session.commit()
        with patch(
            "berrybrain_api.vector_store.generate_query_embedding",
            side_effect=AssertionError("no embedding should be requested"),
        ):
            result = index_knowledge_base(self.session)
        self.assertEqual(result["status"], "indexed")
        self.assertEqual(result["chunks"], 1)


class ConceptCandidates(unittest.TestCase):
    def concepts(self, content):
        note = NoteRecord(title="Nota", slug="nota", path="inbox/n.md", content=content)
        return {name.casefold() for name in _extract_content_concepts(note)}

    def test_portuguese_sentence_openers_are_not_concepts(self):
        found = self.concepts(
            "Quando a corte chegou, o porto mudou. Sobre isso há muitas fontes, "
            "mas não em Março. Segundo Dom Pedro, a Independência foi inevitável. "
            "Para Celso Furtado, o Ciclo do Ouro explica a ocupação."
        )
        self.assertFalse(found & {"quando", "sobre", "março", "segundo", "para"})
        self.assertIn("dom pedro", found)
        self.assertIn("celso furtado", found)
        self.assertIn("independência", found)

    def test_english_notes_are_unchanged(self):
        self.assertIn(
            "como", self.concepts("Perry was raised near Como. The lake is deep.")
        )


class InsightById(DatabaseCase):
    def test_one_insight_is_available_by_id(self):
        insight = InsightRecord(type="hypothesis", title="Monsoon calendars")
        self.session.add(insight)
        self.session.commit()
        with patch.object(insights, "SessionLocal", self.sessions):
            self.assertEqual(
                insights.get_insight(insight.id)["insight"]["title"],
                "Monsoon calendars",
            )
            with self.assertRaises(HTTPException) as missing:
                insights.get_insight(999)
        self.assertEqual(missing.exception.status_code, 404)


class ClientAddress(unittest.TestCase):
    def address(self, *headers, trust=True, hops=1):
        request = Request(
            {
                "type": "http",
                "headers": [(b"x-forwarded-for", value.encode()) for value in headers],
                "client": ("172.18.0.5", 1234),
            }
        )
        settings = SimpleNamespace(trust_x_forwarded_for=trust, trusted_proxy_hops=hops)
        with patch.object(security, "get_settings", lambda: settings):
            return security.client_ip(request)

    def test_client_cannot_choose_its_address(self):
        self.assertEqual(self.address("1.1.1.1, 203.0.113.7"), "203.0.113.7")
        self.assertEqual(self.address("1.1.1.1", "203.0.113.7"), "203.0.113.7")

    def test_address_behind_two_proxies(self):
        self.assertEqual(
            self.address("1.1.1.1, 203.0.113.7, 198.51.100.2", hops=2), "203.0.113.7"
        )
        self.assertEqual(self.address("203.0.113.7", hops=2), "203.0.113.7")

    def test_header_is_ignored_without_a_trusted_proxy(self):
        self.assertEqual(self.address("1.1.1.1", trust=False), "172.18.0.5")
        self.assertEqual(self.address(), "172.18.0.5")


class Limits(unittest.TestCase):
    def test_default_attachment_limit_fits_the_request_limit(self):
        from berrybrain_api.routers.notes import ATTACHMENT_DEFAULT_LIMITS_MB

        encoded = ATTACHMENT_DEFAULT_LIMITS_MB["other"] * 1024 * 1024 * 4 / 3
        limit = Settings.model_fields["max_request_body_bytes"].default
        self.assertGreater(limit, encoded + 64 * 1024)


class ProductionEnvironment(unittest.TestCase):
    def validate(self, **values):
        environment = {
            "PATH": os.environ["PATH"],
            "BERRYBRAIN_ENV": "production",
            "BERRYBRAIN_API_TOKEN": "a-real-token-for-this-test",
            "BERRYBRAIN_SESSION_SECRET": "s" * 48,
            "BERRYBRAIN_DATABASE_URL": "sqlite:////tmp/x.db",
            "BERRYBRAIN_VAULT_PATH": "/tmp",
            "BERRYBRAIN_SESSION_SECURE_COOKIE": "true",
            **values,
        }
        return subprocess.run(
            ["sh", str(ROOT / "scripts/validate-env.sh"), "api"],
            env=environment,
            capture_output=True,
            text=True,
            check=False,
        )

    def test_example_values_are_rejected(self):
        self.assertEqual(self.validate().returncode, 0)
        for example in (".env.example", ".env.prod.example"):
            for line in (ROOT / example).read_text(encoding="utf-8").splitlines():
                name, _, value = line.partition("=")
                if name in {"BERRYBRAIN_API_TOKEN", "BERRYBRAIN_SESSION_SECRET"}:
                    with self.subTest(example=example, name=name):
                        self.assertEqual(self.validate(**{name: value}).returncode, 1)


class LoginLimits(DatabaseCase):
    PASSWORD = "right-Password-123"

    def setUp(self):
        super().setUp()
        self.settings = Settings(session_secret="x" * 40)
        self.user = UserRecord(
            email="owner@example.test",
            password_hash=security.hash_password(self.PASSWORD, "x" * 40),
            email_verified=True,
            two_factor_enabled=False,
        )
        self.session.add(self.user)
        self.session.commit()
        for name, value in (
            ("SessionLocal", self.sessions),
            ("get_settings", lambda: self.settings),
        ):
            change = patch.object(auth, name, value)
            change.start()
            self.addCleanup(change.stop)

    def login(self, address, password="wrong", email="owner@example.test", cookies=""):
        """Return the HTTP status and, after a login, the response."""
        request = Request(
            {
                "type": "http",
                "method": "POST",
                "headers": [(b"cookie", cookies.encode())],
                "client": (address, 1),
            }
        )
        response = Response()
        try:
            auth.login(
                auth.LoginRequest(email=email, password=password), request, response
            )
        except HTTPException as error:
            return error.status_code, None
        return 200, response

    @staticmethod
    def cookies(response, *names):
        values = [
            value.decode().split(";")[0]
            for name, value in response.raw_headers
            if name == b"set-cookie"
        ]
        return "; ".join(v for v in values if not names or v.split("=")[0] in names)

    def age_attempts(self, minutes):
        for attempt in self.session.query(LoginAttemptRecord):
            attempt.created_at -= timedelta(minutes=minutes)
        self.session.commit()

    def test_a_stranger_cannot_lock_the_owner_out(self):
        self.assertEqual(self.login("192.0.2.1", self.PASSWORD)[0], 200)
        for _ in range(30):
            self.login("198.51.100.9")
        self.assertEqual(self.login("198.51.100.9", self.PASSWORD)[0], 429)
        self.assertEqual(self.login("192.0.2.1", self.PASSWORD)[0], 200)
        self.assertEqual(self.login("192.0.2.77", self.PASSWORD)[0], 200)

    def test_open_sessions_survive_wrong_passwords(self):
        _, response = self.login("192.0.2.1", self.PASSWORD)
        cookies = self.cookies(response)
        for _ in range(10):
            self.login("198.51.100.9")
            self.login("192.0.2.1")
        request = Request({"type": "http", "headers": [(b"cookie", cookies.encode())]})
        self.session.expire_all()
        self.assertIsNotNone(
            security.get_session_user(self.session, self.settings, request)
        )

    def test_five_failures_block_the_address_for_the_lock_period(self):
        statuses = [self.login("198.51.100.9")[0] for _ in range(7)]
        self.assertEqual(statuses, [401] * 5 + [429] * 2)
        self.age_attempts(self.settings.auth_lockout_minutes + 1)
        self.assertEqual(self.login("198.51.100.9")[0], 401)
        self.assertEqual(self.login("198.51.100.9", self.PASSWORD)[0], 200)

    def test_a_login_resets_the_count_of_its_address(self):
        for _ in range(3):
            for _ in range(2):
                self.assertEqual(self.login("192.0.2.1")[0], 401)
            self.assertEqual(self.login("192.0.2.1", self.PASSWORD)[0], 200)

    def test_one_address_cannot_try_many_accounts(self):
        limit = self.settings.auth_rate_limit_max_attempts
        statuses = [
            self.login("198.51.100.9", email=f"user{n}@example.test")[0]
            for n in range(limit + 1)
        ]
        self.assertEqual(statuses, [401] * limit + [429])

    def test_guessing_from_many_addresses_is_limited(self):
        self.assertEqual(self.login("192.0.2.1", self.PASSWORD)[0], 200)
        limit = (
            self.settings.auth_rate_limit_max_attempts * security.ACCOUNT_LIMIT_FACTOR
        )
        statuses = [self.login(f"198.51.100.{n}")[0] for n in range(limit + 1)]
        self.assertEqual(statuses, [401] * limit + [429])
        self.assertEqual(self.login("192.0.2.1", self.PASSWORD)[0], 200)

    def test_a_known_browser_does_not_share_the_failures_of_its_proxy(self):
        """Without client addresses, every visitor comes from the same proxy."""
        proxy = "172.18.0.5"
        device = self.cookies(self.login(proxy, self.PASSWORD)[1], "bb_device")
        for _ in range(60):
            self.login(proxy)
        self.assertEqual(self.login(proxy, self.PASSWORD)[0], 429)
        status, response = self.login(proxy, self.PASSWORD, cookies=device)
        self.assertEqual(status, 200)
        renewed = self.cookies(response, "bb_device")
        self.assertNotEqual(renewed, device)
        self.assertEqual(self.login(proxy, cookies=renewed)[0], 401)

    def test_a_known_browser_has_its_own_limit(self):
        device = self.cookies(self.login("192.0.2.1", self.PASSWORD)[1], "bb_device")
        statuses = [self.login(f"198.51.100.{n}", cookies=device)[0] for n in range(7)]
        self.assertEqual(statuses, [401] * 5 + [429] * 2)

    def test_a_device_cookie_works_only_for_its_account_and_signature(self):
        device = self.cookies(self.login("192.0.2.1", self.PASSWORD)[1], "bb_device")
        for email, cookie in (
            ("other@example.test", device),
            ("owner@example.test", device[:-1] + ("0" if device[-1] != "0" else "1")),
            ("owner@example.test", "bb_device=chosen"),
            ("owner@example.test", "bb_device=."),
            ("owner@example.test", ""),
        ):
            request = Request(
                {
                    "type": "http",
                    "headers": [(b"cookie", cookie.encode())],
                    "client": ("198.51.100.9", 1),
                }
            )
            with self.subTest(email=email, cookie=cookie):
                self.assertEqual(
                    security.login_source(request, self.settings, email),
                    "198.51.100.9",
                )

    def test_a_device_cookie_alone_gives_no_access(self):
        device = self.cookies(self.login("192.0.2.1", self.PASSWORD)[1], "bb_device")
        request = Request({"type": "http", "headers": [(b"cookie", device.encode())]})
        self.assertIsNone(
            security.get_session_user(self.session, self.settings, request)
        )

    def test_an_administrator_lock_still_applies(self):
        self.user.locked_until = datetime.now(UTC) + timedelta(days=1)
        self.session.commit()
        self.assertEqual(self.login("192.0.2.1", self.PASSWORD)[0], 423)


class ProviderKeyEncryption(unittest.TestCase):
    def test_no_secret_means_no_encryption_key(self):
        with (
            patch.object(
                settings_store, "get_settings", lambda: Settings(session_secret="")
            ),
            patch.dict(os.environ, {"BERRYBRAIN_SESSION_SECRET": ""}),
            self.assertRaisesRegex(RuntimeError, "BERRYBRAIN_SESSION_SECRET"),
        ):
            settings_store.encode_setting_value("ai_api_key", "example")


if __name__ == "__main__":
    unittest.main()
