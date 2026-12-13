"""Rebuilding the derived graph must keep decisions and add nothing by itself."""

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import create_engine, event, func, select
from sqlalchemy.orm import Session

from berrybrain_api.database import Base
from berrybrain_api.graph_write_service import (
    SHARED_CONTEXT_LINKER,
    GraphWriteService,
)
from berrybrain_api.models import (
    AutomationLogRecord,
    ConnectionRecord,
    GraphEdgeRecord,
    GraphNodeRecord,
    NoteRecord,
)
from berrybrain_api.second_brain import expand_knowledge_graph
from berrybrain_api.services import set_connection_status
from berrybrain_api.sync import remove_note_record, sync_note_record

BODY = "We study Calvin Cycle Theory and Indian Ocean Trade in depth."


class GraphRebuild(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.vault = Path(temp.name) / "vault"
        (self.vault / "inbox").mkdir(parents=True)
        self.engine = create_engine("sqlite://")
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        self.session = Session(self.engine)
        self.addCleanup(self.session.close)
        environment = patch.dict(os.environ, {"BERRYBRAIN_VAULT_PATH": str(self.vault)})
        environment.start()
        self.addCleanup(environment.stop)

    def write(self, name, body=BODY):
        (self.vault / "inbox" / f"{name}.md").write_text(
            f"# Archive {name}\n\n{body}\n", encoding="utf-8"
        )
        return sync_note_record(self.session, self.vault, f"inbox/{name}.md")

    def rebuild(self, session=None):
        expand_knowledge_graph(session or self.session)
        (session or self.session).expire_all()

    def edges(self, *conditions):
        return self.session.scalars(
            select(GraphEdgeRecord).where(*conditions).order_by(GraphEdgeRecord.id)
        ).all()

    def pair(self):
        for edge in self.edges(GraphEdgeRecord.created_by == SHARED_CONTEXT_LINKER):
            if "calvin" in edge.reason and "indian" in edge.reason:
                return edge
        self.fail("concept pair not found")

    def test_confirmed_edges_stay_confirmed(self):
        for name in ("alpha", "beta", "gamma"):
            self.write(name)
        self.rebuild()
        confirmed = [edge.id for edge in self.edges()]
        self.assertTrue(confirmed)
        for edge_id in confirmed:
            GraphWriteService(self.session).set_edge_status(
                edge_id, "confirmed", user_decision=True
            )
        self.write("delta")
        self.rebuild()
        for edge_id in confirmed:
            edge = self.session.get(GraphEdgeRecord, edge_id)
            self.assertEqual(edge.status, "confirmed", edge.reason)

    def test_restoring_an_edge_still_withdraws_the_confirmation(self):
        for name in ("alpha", "beta"):
            self.write(name)
        self.rebuild()
        edge_id = self.edges()[0].id
        for status in ("confirmed", "suggested"):
            GraphWriteService(self.session).set_edge_status(
                edge_id, status, user_decision=True
            )
        self.rebuild()
        self.assertEqual(self.session.get(GraphEdgeRecord, edge_id).status, "suggested")

    def test_ignored_connection_between_notes_stays_ignored(self):
        for name in ("alpha", "beta"):
            self.write(name)
        self.rebuild()
        connection = self.session.scalar(select(ConnectionRecord))
        set_connection_status(self.session, connection.id, "ignored")
        self.rebuild()
        self.assertEqual(
            self.session.get(ConnectionRecord, connection.id).status, "ignored"
        )

    def test_corrected_edge_type_does_not_bring_the_old_edge_back(self):
        for name in ("alpha", "beta"):
            self.write(name)
        self.rebuild()
        edge_id = self.pair().id
        before = len(self.edges())
        writer = GraphWriteService(self.session)

        writer.update_edge_type(edge_id, "contrasts_with")
        self.rebuild()
        self.assertEqual(
            self.session.get(GraphEdgeRecord, edge_id).type, "contrasts_with"
        )
        self.assertEqual(len(self.edges()), before)

        writer.update_edge_type(edge_id, "related")
        self.rebuild()
        self.assertEqual(self.session.get(GraphEdgeRecord, edge_id).type, "related")
        self.assertEqual(len(self.edges()), before)

    def test_concept_pair_cites_every_note_that_mentions_both(self):
        notes = [self.write(name) for name in ("alpha", "beta", "gamma")]
        self.rebuild()
        pair = self.pair()
        self.assertEqual(
            json.loads(pair.source_note_ids), sorted(note.id for note in notes)
        )
        kept = [notes[0].id, notes[1].id]

        (self.vault / "inbox/gamma.md").unlink()
        remove_note_record(
            self.session, "inbox/gamma.md", self.vault, enqueue_jobs=False
        )
        self.rebuild()
        pair = self.pair()
        self.assertEqual(json.loads(pair.source_note_ids), kept)
        self.assertNotIn("gamma", f"{pair.reason}{pair.evidence}")

    def test_backlink_ends_when_the_link_is_removed_and_returns_with_it(self):
        self.write("beta")
        self.write("alpha", "See [[Archive beta]].")
        self.rebuild()
        (edge,) = self.edges(GraphEdgeRecord.created_by == "backlink")
        edge_id = edge.id

        self.write("alpha", "The link was removed.")
        self.rebuild()
        edge = self.session.get(GraphEdgeRecord, edge_id)
        connection = self.session.scalar(
            select(ConnectionRecord).where(
                ConnectionRecord.connection_type == "backlink"
            )
        )
        self.assertEqual((edge.status, edge.semantic_status), ("stale", "quarantined"))
        self.assertEqual(connection.status, "stale")

        self.write("alpha", "See [[Archive beta]] again.")
        self.rebuild()
        edge = self.session.get(GraphEdgeRecord, edge_id)
        self.assertEqual((edge.status, edge.semantic_status), ("confirmed", "active"))

    def test_rejected_concept_pair_survives_a_new_note(self):
        for name in ("alpha", "beta"):
            self.write(name)
        self.rebuild()
        edge_id = self.pair().id
        GraphWriteService(self.session).set_edge_status(
            edge_id, "ignored", user_decision=True
        )
        self.write("gamma")
        self.rebuild()
        self.assertEqual(self.session.get(GraphEdgeRecord, edge_id).status, "ignored")

    def test_rebuild_without_changes_updates_no_edge(self):
        for name in ("alpha", "beta", "gamma"):
            self.write(name, BODY + " See [[Archive alpha]].")
        self.rebuild()
        self.rebuild()
        before = {edge.id: edge.updated_at for edge in self.edges()}
        logged = self.session.scalar(
            select(func.count(AutomationLogRecord.id)).where(
                AutomationLogRecord.action_type.startswith("GRAPH_EDGE")
            )
        )
        self.rebuild()
        self.assertEqual({edge.id: edge.updated_at for edge in self.edges()}, before)
        self.assertEqual(
            self.session.scalar(
                select(func.count(AutomationLogRecord.id)).where(
                    AutomationLogRecord.action_type.startswith("GRAPH_EDGE")
                )
            ),
            logged,
        )

    def test_decisions_are_read_once_per_rebuild(self):
        for index in range(8):
            self.write(f"n{index}")
        self.rebuild()
        reads = []

        def count(_connection, _cursor, statement, *_):
            if "FROM graph_feedback" in statement:
                reads.append(statement)

        event.listen(self.engine, "before_cursor_execute", count)
        self.rebuild()
        event.remove(self.engine, "before_cursor_execute", count)
        self.assertLessEqual(len(reads), 4)

    def signature(self, session):
        nodes = {row.id: row for row in session.scalars(select(GraphNodeRecord))}
        titles = {note.id: note.title for note in session.scalars(select(NoteRecord))}

        def sources(row):
            return sorted(titles[value] for value in json.loads(row.source_note_ids))

        edges = []
        for row in session.scalars(
            select(GraphEdgeRecord).where(GraphEdgeRecord.status != "stale")
        ):
            ends = [nodes[row.source_node_id].label, nodes[row.target_node_id].label]
            if row.type == "related":
                ends.sort()
            edges.append(
                (
                    row.type,
                    *ends,
                    row.status,
                    sorted(map(str, json.loads(row.evidence))),
                    sources(row),
                )
            )
        return {
            "nodes": sorted(
                (row.type, row.label, row.status, sources(row))
                for row in nodes.values()
            ),
            "edges": sorted(edges),
        }

    def test_edits_lead_to_the_same_graph_as_a_clean_build(self):
        self.maxDiff = None
        for name in ("alpha", "beta", "gamma", "delta"):
            self.write(name, BODY + " See [[Archive beta]].")
        self.rebuild()
        self.write("gamma", "Nothing relevant remains in this passage.")
        (self.vault / "inbox/alpha.md").unlink()
        remove_note_record(
            self.session, "inbox/alpha.md", self.vault, enqueue_jobs=False
        )
        self.rebuild()
        self.write("epsilon")
        self.rebuild()
        edited = self.signature(self.session)

        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        with Session(engine) as clean:
            for path in sorted((self.vault / "inbox").glob("*.md")):
                sync_note_record(clean, self.vault, f"inbox/{path.name}")
            self.rebuild(clean)
            self.assertEqual(edited, self.signature(clean))


if __name__ == "__main__":
    unittest.main()
