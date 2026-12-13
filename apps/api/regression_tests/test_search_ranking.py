"""Search must rank the best match first and reach every note."""

import tempfile
import unittest
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from berrybrain_api import search
from berrybrain_api.database import Base
from berrybrain_api.models import ChunkRecord, NoteRecord


class SearchRanking(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        engine = create_engine(f"sqlite:///{temp.name}/test.db")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.session = Session(engine)
        self.addCleanup(self.session.close)
        search.init_fts(self.session)

    def note(self, title, content, chunks=(), age_days=0):
        slug = title.lower().replace(" ", "-")
        record = NoteRecord(
            title=title,
            slug=slug,
            path=f"inbox/{slug}.md",
            content=content,
            content_hash=slug,
        )
        self.session.add(record)
        self.session.flush()
        for index, text in enumerate(chunks):
            self.session.add(
                ChunkRecord(
                    note_id=record.id,
                    note_version=slug,
                    content_hash=slug,
                    chunk_index=index,
                    heading_path="",
                    text=text,
                    updated_at=datetime.now(UTC) - timedelta(days=age_days),
                )
            )
        self.session.commit()
        return record

    def test_best_lexical_match_comes_first(self):
        filler = "Unrelated text about other subjects and many more words. " * 12
        self.note("Weak", f"{filler} photosynthesis {filler}")
        best = self.note(
            "Photosynthesis", "Photosynthesis chlorophyll photosynthesis light."
        )
        for index in range(6):
            self.note(f"Noise {index}", filler)

        lexical = search.text_search(self.session, "photosynthesis chlorophyll")
        hybrid = search.hybrid_search(self.session, "photosynthesis chlorophyll")

        self.assertEqual(lexical[0]["id"], best.id)
        self.assertEqual(lexical[0]["score"], 0.0)
        self.assertGreater(lexical[1]["score"], 0.5)
        self.assertLessEqual(lexical[1]["score"], 1.0)
        self.assertEqual(hybrid[0]["id"], best.id)
        self.assertLess(hybrid[0]["score"], hybrid[1]["score"])

    def test_number_of_matching_chunks_does_not_outrank_relevance(self):
        self.note(
            "Long note",
            "orbital " + "padding words " * 200,
            chunks=[f"orbital section {index}" for index in range(12)],
        )
        best = self.note(
            "Orbital mechanics",
            "Orbital mechanics explains orbital transfer.",
            chunks=["Orbital mechanics explains orbital transfer."],
        )
        for index in range(5):
            self.note(f"Other {index}", "nothing in common")

        results = search.hybrid_search(self.session, "orbital mechanics")

        self.assertEqual(results[0]["id"], best.id)
        chunks = search.chunk_search(self.session, "orbital")
        self.assertLessEqual(len(chunks), 4)

    def test_chunk_search_ignores_diacritics_in_both_directions(self):
        note = self.note(
            "Avaliação", "texto", chunks=["A revisão sistemática da literatura."]
        )
        for query in ("revisao sistematica", "REVISÃO", "avaliacao"):
            with self.subTest(query=query):
                results = search.chunk_search(self.session, query)
                self.assertEqual([item["id"] for item in results], [note.id])
        snippet = search._snippet("x" * 200 + " revisão final", ["revisao"])
        self.assertIn("revisão final", snippet)

    def test_chunk_search_reaches_notes_older_than_the_recent_window(self):
        old = self.note(
            "Arquivo", "espectroscopia", chunks=["espectroscopia"], age_days=400
        )
        for index in range(4):
            self.note(f"Recent {index}", "filler", chunks=["filler"])
        with patch.object(search, "RECENT_CHUNK_LIMIT", 3):
            results = search.chunk_search(self.session, "espectroscopia")
        self.assertEqual([item["id"] for item in results], [old.id])

    def test_portuguese_function_words_do_not_drive_the_ranking(self):
        self.assertEqual(
            search.query_tokens("a revisão do método para o artigo"),
            ["revisao", "metodo", "artigo"],
        )
        self.assertEqual(search.query_tokens("para"), ["para"])


if __name__ == "__main__":
    unittest.main()
