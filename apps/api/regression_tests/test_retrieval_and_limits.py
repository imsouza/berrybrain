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

from berrybrain_api import security
from berrybrain_api.concept_extraction import _extract_content_concepts
from berrybrain_api.config import Settings
from berrybrain_api.database import Base
from berrybrain_api.models import InsightRecord, NoteRecord, SettingRecord
from berrybrain_api.routers import insights, monitor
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


class AccountLock(DatabaseCase):
    def test_one_typo_after_a_served_lock_does_not_lock_again(self):
        from starlette.responses import Response

        from berrybrain_api.models import UserRecord
        from berrybrain_api.routers import auth

        settings = Settings(session_secret="x" * 40)
        user = UserRecord(
            email="owner@example.test",
            password_hash=security.hash_password("right-password-123", "x" * 40),
            failed_login_count=5,
            locked_until=datetime.now(UTC) - timedelta(minutes=1),
            email_verified=True,
        )
        self.session.add(user)
        self.session.commit()
        request = Request(
            {
                "type": "http",
                "headers": [],
                "client": ("192.0.2.1", 1),
                "method": "POST",
            }
        )
        with (
            patch.object(auth, "SessionLocal", self.sessions),
            patch.object(auth, "get_settings", lambda: settings),
            self.assertRaises(HTTPException) as failure,
        ):
            auth.login(
                auth.LoginRequest(email=user.email, password="wrong"),
                request,
                Response(),
            )
        self.assertEqual(failure.exception.status_code, 401)
        self.session.refresh(user)
        self.assertEqual(user.failed_login_count, 1)
        self.assertIsNone(user.locked_until)


if __name__ == "__main__":
    unittest.main()
