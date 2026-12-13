"""An insight must follow the notes that support it, in the database and graph."""

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker

from berrybrain_api.database import Base
from berrybrain_api.graph_write_service import GraphWriteService
from berrybrain_api.insight_lifecycle import stabilize_feedback_keys
from berrybrain_api.insight_service import dismiss_insight
from berrybrain_api.models import (
    GraphEdgeRecord,
    GraphFeedbackRecord,
    GraphNodeRecord,
    InsightRecord,
)
from berrybrain_api.second_brain import expand_knowledge_graph
from berrybrain_api.sync import remove_note_record, sync_note_record

CONCEPT = "Indian Ocean Trade"
PATTERN = f'Connection pattern: "{CONCEPT.lower()}" links'


class InsightLifecycle(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.vault = Path(temp.name) / "vault"
        self.vault.mkdir()
        self.engine = create_engine(f"sqlite:///{temp.name}/test.db")
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        self.session = Session(self.engine)
        self.addCleanup(self.session.close)
        environment = patch.dict(os.environ, {"BERRYBRAIN_VAULT_PATH": str(self.vault)})
        environment.start()
        self.addCleanup(environment.stop)

    def write(self, name, text=None):
        body = text or f"Historical study of the {CONCEPT} in regional archives."
        path = self.vault / "inbox" / f"{name}.md"
        path.parent.mkdir(exist_ok=True)
        path.write_text(f"# Archive {name}\n\n{body}", encoding="utf-8")
        return sync_note_record(self.session, self.vault, f"inbox/{name}.md")

    def delete(self, name):
        (self.vault / "inbox" / f"{name}.md").unlink()
        remove_note_record(
            self.session, f"inbox/{name}.md", self.vault, enqueue_jobs=False
        )

    def rebuild(self):
        expand_knowledge_graph(self.session)

    def patterns(self):
        return [
            row
            for row in self.session.scalars(select(InsightRecord))
            if CONCEPT.casefold() in row.title.casefold()
        ]

    def pattern_nodes(self):
        return [
            row
            for row in self.session.scalars(
                select(GraphNodeRecord).where(GraphNodeRecord.type == "insight")
            )
            if CONCEPT.casefold() in row.label.casefold()
        ]

    def model_insight(self, notes, evidence, **values):
        insight = InsightRecord(
            type="hypothesis",
            title="Monsoon calendars coordinated distant port cities",
            description="The notes together suggest that seasonal winds set the pace.",
            why_it_matters="It explains why the ports prospered at the same time.",
            suggested_action="Compare the calendars of both ports in a new note.",
            graph_impact="Connects the two archive notes through seasonal winds.",
            related_notes=json.dumps([note.id for note in notes]),
            evidence=json.dumps(evidence),
            provider="cloud",
            model="test-model",
            **values,
        )
        self.session.add(insight)
        self.session.commit()
        return insight.id

    def test_support_change_updates_one_insight_instead_of_adding_another(self):
        for name in ("alpha", "beta", "gamma", "delta"):
            self.write(name)
        self.rebuild()
        (first,) = self.patterns()
        first_id = first.id
        self.assertTrue(first.title.endswith("links 4 notes"), first.title)

        self.delete("delta")
        self.rebuild()
        self.write("gamma", "This passage was retracted by its author.")
        self.rebuild()

        (current,) = self.patterns()
        (node,) = self.pattern_nodes()
        survivors = sorted(
            row[0]
            for row in self.session.execute(
                select(GraphNodeRecord.source_id).where(
                    GraphNodeRecord.type == "note",
                    GraphNodeRecord.label.in_(("Archive alpha", "Archive beta")),
                )
            )
        )
        self.assertEqual(current.id, first_id)
        self.assertTrue(current.title.endswith("links 2 notes"), current.title)
        self.assertEqual(json.loads(current.related_notes), survivors)
        self.assertNotIn("gamma", current.evidence)
        self.assertEqual(node.label, current.title)
        self.assertEqual(node.title, current.title)
        self.assertEqual(json.loads(node.source_note_ids), survivors)
        edges = self.session.scalars(
            select(GraphEdgeRecord).where(
                (GraphEdgeRecord.source_node_id == node.id)
                | (GraphEdgeRecord.target_node_id == node.id)
            )
        ).all()
        self.assertTrue(edges)
        for edge in edges:
            self.assertNotIn("gamma", f"{edge.reason}{edge.evidence}")
            self.assertNotIn("links 4", f"{edge.reason}{edge.evidence}")
            self.assertLessEqual(set(json.loads(edge.source_note_ids)), set(survivors))

    def test_incremental_rebuild_equals_a_clean_one(self):
        for name in ("alpha", "beta", "gamma", "delta"):
            self.write(name)
        self.rebuild()
        self.delete("alpha")
        self.rebuild()
        incremental = self.signature()

        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        with Session(engine) as clean:
            for path in sorted((self.vault / "inbox").glob("*.md")):
                sync_note_record(clean, self.vault, f"inbox/{path.name}")
            expand_knowledge_graph(clean)
            self.assertEqual(incremental, self.signature(clean))

    def signature(self, session=None):
        session = session or self.session
        nodes = {row.id: row for row in session.scalars(select(GraphNodeRecord))}
        return sorted(
            [(row.type, row.label, row.title, row.summary) for row in nodes.values()]
            + [
                (
                    row.type,
                    nodes[row.source_node_id].label,
                    nodes[row.target_node_id].label,
                    row.reason,
                )
                for row in session.scalars(select(GraphEdgeRecord))
                if "insight"
                in (nodes[row.source_node_id].type, nodes[row.target_node_id].type)
            ]
        )

    def test_duplicates_left_by_older_versions_are_merged(self):
        for name in ("alpha", "beta"):
            self.write(name)
        self.rebuild()
        (current,) = self.patterns()
        for count, status in ((3, "accepted"), (4, "suggested")):
            self.session.add(
                InsightRecord(
                    type=current.type,
                    title=current.title.replace("links 2", f"links {count}"),
                    status=status,
                    provider=current.provider,
                    model=current.model,
                    evidence=current.evidence,
                    related_notes=current.related_notes,
                )
            )
        self.session.commit()

        self.rebuild()

        (merged,) = self.patterns()
        self.assertEqual(merged.status, "accepted")
        self.assertTrue(merged.title.endswith("links 2 notes"))
        self.assertEqual(len(self.pattern_nodes()), 1)

    def test_user_decisions_survive_a_change_in_support(self):
        for name in ("alpha", "beta", "gamma"):
            self.write(name)
        self.rebuild()
        (insight,) = self.patterns()
        dismiss_insight(self.session, insight.id)

        self.delete("gamma")
        self.rebuild()

        (dismissed,) = self.patterns()
        self.assertEqual(dismissed.status, "dismissed")
        self.assertEqual(self.pattern_nodes(), [])

    def test_insight_deleted_from_the_graph_does_not_return_with_a_new_count(self):
        for name in ("alpha", "beta", "gamma"):
            self.write(name)
        self.rebuild()
        (node,) = self.pattern_nodes()
        GraphWriteService(self.session).delete_node(node.id, user_decision=True)

        self.delete("gamma")
        self.rebuild()

        self.assertTrue(
            all(row.status == "ignored" for row in self.pattern_nodes()),
        )

    def test_decisions_stored_with_the_old_key_still_apply(self):
        key = 'node:insight:connection pattern: "x" links 3 notes'
        self.session.add(
            GraphFeedbackRecord(
                artifact_kind="node",
                artifact_key=key,
                context_key="context",
                action="deleted",
                source_note_ids="[1,2]",
                original_payload="{}",
                replacement_payload="{}",
                active=True,
            )
        )
        self.session.commit()
        self.assertEqual(stabilize_feedback_keys(self.session), 1)
        row = self.session.scalar(select(GraphFeedbackRecord))
        self.assertEqual(
            row.artifact_key, 'node:insight:connection pattern: "x" links n notes'
        )

    def test_model_insight_expires_when_a_cited_note_is_deleted(self):
        notes = [self.write(name) for name in ("alpha", "beta", "gamma")]
        for status in ("suggested", "accepted"):
            with self.subTest(status=status):
                insight_id = self.model_insight(
                    notes,
                    [
                        "Archive alpha: monsoon winds open the season",
                        "inbox/gamma.md: the calendars agree",
                    ],
                    status=status,
                )
        self.rebuild()
        self.delete("gamma")
        self.session.expire_all()
        self.assertEqual(self.session.get(InsightRecord, insight_id).status, "expired")
        self.rebuild()
        self.assertFalse(
            self.session.scalars(
                select(GraphNodeRecord).where(
                    GraphNodeRecord.type == "insight",
                    GraphNodeRecord.source_id == insight_id,
                )
            ).all()
        )

    def test_model_insight_survives_when_the_deleted_note_was_not_cited(self):
        notes = [self.write(name) for name in ("alpha", "beta", "gamma")]
        insight_id = self.model_insight(
            notes,
            ["Archive alpha: monsoon winds", "Archive beta: monsoon calendar"],
        )
        self.delete("gamma")
        insight = self.session.get(InsightRecord, insight_id)
        self.assertEqual(insight.status, "suggested")
        self.assertEqual(json.loads(insight.related_notes), [notes[0].id, notes[1].id])

    def test_edit_retires_a_model_insight_only_if_its_evidence_is_gone(self):
        cited = "Seasonal monsoon winds dictated when merchants could leave harbour."
        notes = [self.write("alpha", cited), self.write("beta")]
        insight_id = self.model_insight(
            notes,
            [
                "Archive alpha: monsoon winds dictated when merchants leave harbour",
                "Archive beta: the trade spanned regional archives",
            ],
        )

        self.write("alpha", cited.replace("harbour", "port") + " More text was added.")
        self.assertEqual(
            self.session.get(InsightRecord, insight_id).status, "suggested"
        )

        self.write("alpha", "Only a short remark about pottery remains.")
        self.session.expire_all()
        self.assertEqual(self.session.get(InsightRecord, insight_id).status, "expired")

    def test_isolated_note_gap_disappears_once_the_note_is_connected(self):
        self.write("alone", "Quartz veins.")
        self.rebuild()

        def gaps():
            return [
                row.title
                for row in self.session.scalars(select(InsightRecord))
                if row.type == "knowledge_gap" and "alone" in row.title
            ]

        self.assertEqual(len(gaps()), 1)
        self.write("alone")
        self.write("other")
        self.rebuild()
        self.assertEqual(gaps(), [])


class MinimumSupport(unittest.TestCase):
    def test_cross_note_insight_needs_two_notes_and_a_gap_needs_one(self):
        from berrybrain_api.routers import insights

        engine = create_engine("sqlite://", connect_args={"check_same_thread": False})
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        from sqlalchemy.pool import StaticPool

        engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        sessions = sessionmaker(engine)
        from berrybrain_api.models import NoteRecord

        with sessions() as session:
            session.add(
                NoteRecord(title="Solo", slug="solo", path="inbox/solo.md", content="x")
            )
            session.commit()
        item = {
            "title": "Monsoon calendars coordinated distant harbours",
            "description": "The note suggests that seasonal winds set the pace of trade.",
            "why_it_matters": "It explains the rhythm of commerce.",
            "suggested_action": "Look for a second source on the subject.",
            "graph_impact": "Adds an evidence-backed claim to the graph.",
            "evidence": ["inbox/solo.md: winds set the season", "note: solo calendar"],
            "related_notes": ["inbox/solo.md"],
        }
        with patch.object(insights, "SessionLocal", sessions):
            result = insights.sync_insights_from_ai(
                insights.SyncInsightsRequest(
                    payload={
                        "insights": [
                            {**item, "type": "hypothesis"},
                            {**item, "type": "weak_note"},
                        ]
                    }
                )
            )
        self.assertEqual(result["insights_created"], 1)
        self.assertEqual(
            [row["reason"] for row in result["skipped"]], ["insufficient_note_support"]
        )


if __name__ == "__main__":
    unittest.main()
