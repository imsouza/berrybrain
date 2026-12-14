import json
import unittest

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from berrybrain_api.database import Base
from berrybrain_api.judge_rules import template_only_reason
from berrybrain_api.models import GraphEdgeRecord, GraphNodeRecord, NoteRecord


class TemplateRuleTest(unittest.TestCase):
    """Twelve notes with one template; only two of them are about tides."""

    def setUp(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.session = sessionmaker(engine)()
        self.addCleanup(self.session.close)
        for index in range(12):
            subject = "As marés e a gravitação." if index < 2 else "Outro assunto."
            self.session.add(
                NoteRecord(
                    title=f"Nota {index}",
                    slug=f"n{index}",
                    path=f"n{index}.md",
                    content_hash=str(index),
                    content=f"# Nota {index}\n\n{subject}\n\n"
                    "## Próximos passos\n\nRevisar o exemplo do caderno.\n",
                )
            )
        self.nodes = [
            GraphNodeRecord(type="note", label="Nota 0"),
            GraphNodeRecord(type="note", label="Nota 1"),
            GraphNodeRecord(type="concept", label="caderno"),
        ]
        self.session.add_all(self.nodes)
        self.session.commit()

    def edge(self, *terms, **values):
        defaults = {
            "source_node_id": self.nodes[0].id,
            "target_node_id": self.nodes[1].id,
            "type": "related",
            "label": "shared concept",
            "created_by": "system",
            "evidence": json.dumps(terms),
        }
        edge = GraphEdgeRecord(**{**defaults, **values})
        self.session.add(edge)
        self.session.commit()
        return edge

    def reason(self, edge, artifact_type="edge"):
        return template_only_reason(self.session, artifact_type, edge)

    def test_section_titles_and_stock_words_do_not_relate_two_notes(self):
        reason = self.reason(self.edge("proximos passos", "caderno"))
        self.assertIn('"proximos passos"', reason)

    def test_one_specific_term_sends_the_edge_to_the_judge(self):
        self.assertIsNone(self.reason(self.edge("proximos passos", "gravitação")))

    def test_a_common_subject_may_still_be_mentioned(self):
        mention = {"type": "mentions", "target_node_id": self.nodes[2].id}
        self.assertIsNone(self.reason(self.edge("caderno", **mention)))
        self.assertIsNotNone(self.reason(self.edge("próximos passos", **mention)))

    def test_only_unconfirmed_automatic_edges_are_rejected(self):
        for values in (
            {"created_by": "user"},
            {"status": "confirmed"},
            {"label": "explains"},
            {"type": "explains"},
            {"evidence": "not json"},
            {"evidence": json.dumps([{"quote": "caderno"}])},
        ):
            with self.subTest(values=values):
                self.assertIsNone(self.reason(self.edge("caderno", **values)))
        self.assertIsNone(self.reason(self.edge("caderno"), artifact_type="node"))

    def test_the_titles_of_the_two_notes_are_not_evidence(self):
        self.assertIsNone(self.reason(self.edge("Nota 0", "Nota 1")))

    def test_a_changed_note_updates_the_counts(self):
        edge = self.edge("gravitação")
        self.assertIsNone(self.reason(edge))
        for note in self.session.query(NoteRecord):
            note.content += "\nA gravitação aparece aqui.\n"
            note.source_version += 1
        self.session.commit()
        self.assertIsNotNone(self.reason(edge))

    def test_a_small_vault_has_no_template(self):
        for note in self.session.query(NoteRecord).limit(4):
            self.session.delete(note)
        self.session.commit()
        self.assertIsNone(self.reason(self.edge("caderno")))


if __name__ == "__main__":
    unittest.main()
