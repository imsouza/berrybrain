from __future__ import annotations

import json
import re
from collections import defaultdict
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from berrybrain_api.ai_gateway import (
    GraphAIUnavailable,
    generate_graph_answer,
    get_ai_config,
)
from berrybrain_api.artifact_state import accepted_edge_clause, accepted_node_clause
from berrybrain_api.concept_extraction import (  # noqa: F401
    _clean_note_text_for_concepts,
    _concepts_from_title,
    _extract_content_concepts,
    _extract_note_concepts,
    _extract_terms_from_metadata_text,
    _extract_values,
    _flatten_metadata_text,
    _is_valid_concept_name,
    _is_valid_topic_name,
    _traceable_content_evidence,
    _unique_concept_names,
    normalize_concept_name,
)
from berrybrain_api.confidence import (
    ConfidenceSignal,
    active_node_confidence,
    estimate_confidence,
    evidence_coverage_signal,
    node_confidence_applicable,
    persist_confidence,
    serialize_confidence,
    serialize_estimate,
    serialize_percentage_confidence,
)

# Facade imports for extracted modules
from berrybrain_api.connection_detection import (  # noqa: F401
    _upsert_note_connection,
    generate_inferred_graph_connections,
)
from berrybrain_api.deduplication import (  # noqa: F401
    _delete_duplicate_edges,
    _delete_graph_node_with_edges,
    _merge_duplicate_nodes,
    _prune_generated_graph_insights,
    _prune_generated_typed_nodes,
    _prune_orphan_insight_nodes,
    _prune_stale_concepts,
    _prune_stale_graph_insights,
    _prune_title_duplicate_typed_nodes,
)
from berrybrain_api.graph_contracts import canonical_edge_type, canonical_node_type
from berrybrain_api.graph_expansion import (  # noqa: F401
    _display_concept_name,
    _human_join,
    _node_key,
    _upsert_concept,
    _upsert_concept_node,
    _upsert_graph_edge,
    _upsert_note_node,
    delete_graph_node,
    set_edge_status,
    set_edge_user_notes,
    set_node_status,
    set_node_user_notes,
)
from berrybrain_api.graph_expansion import (
    expand_knowledge_graph as _expand_knowledge_graph,
)
from berrybrain_api.graph_feedback import feedback_snapshot
from berrybrain_api.graph_ontology import validate_node_name
from berrybrain_api.graph_semantic_service import quarantine_generated_candidate
from berrybrain_api.insight_lifecycle import (
    CONTENT_LIFETIME,
    CONTENT_MODEL,
    CONTENT_PROVIDER,
    DECIDED_STATUSES,
    ContentInsights,
    drop_missing_notes,
    remove_insight_nodes,
    stabilize_feedback_keys,
)
from berrybrain_api.models import (
    ChunkRecord,
    ConceptRecord,
    ConnectionRecord,
    GeneratedMetadataRecord,
    GraphEdgeRecord,
    GraphNodeRecord,
    InsightRecord,
    NoteRecord,
)
from berrybrain_api.note_links import note_lookup_key

PROMPT_VERSION = "graph-expand.deterministic.v1"
MAX_INSIGHT_TARGETS = 8
STOPWORDS = {
    "a",
    "about",
    "an",
    "and",
    "for",
    "from",
    "has",
    "have",
    "in",
    "is",
    "of",
    "on",
    "relationship",
    "relationships",
    "see",
    "the",
    "to",
    "what",
    "which",
    "with",
}


def expand_knowledge_graph(session: Session) -> dict[str, int]:
    """Rebuild the derived graph, reading the user decisions only once."""
    stabilize_feedback_keys(session)
    with feedback_snapshot(session):
        return _expand_knowledge_graph(session)


def _settle_shared_context_edges(session: Session) -> None:
    """Make each concept pair cite exactly the notes that mention both today."""
    from berrybrain_api.graph_write_service import (
        SHARED_CONTEXT_LINKER,
        GraphWriteService,
        recalculate_edge_confidence,
    )

    edges = session.scalars(
        select(GraphEdgeRecord).where(
            GraphEdgeRecord.created_by == SHARED_CONTEXT_LINKER
        )
    ).all()
    if not edges:
        return
    note_ids_by_concept = {
        concept_id: {int(value) for value in _parse_json_list(raw)}
        for concept_id, raw in session.execute(
            select(ConceptRecord.id, ConceptRecord.related_note_ids)
        )
    }
    concepts = {
        node.id: node
        for node in session.scalars(
            select(GraphNodeRecord).where(GraphNodeRecord.type == "concept")
        )
    }
    titles = {
        note_id: title
        for note_id, title in session.execute(select(NoteRecord.id, NoteRecord.title))
    }
    writer = GraphWriteService(session, autocommit=False)
    for edge in edges:
        ends = sorted(
            (
                concepts[node_id]
                for node_id in (edge.source_node_id, edge.target_node_id)
                if node_id in concepts
            ),
            key=lambda node: node.label.casefold(),
        )
        shared = (
            set.intersection(
                *(note_ids_by_concept.get(node.source_id or 0, set()) for node in ends)
            )
            & titles.keys()
            if len(ends) == 2
            else set()
        )
        if not shared:
            writer.delete_edge(edge.id, reason="Concepts no longer share a note")
            continue
        names = sorted((titles[note_id] for note_id in shared), key=str.casefold)
        left, right = (node.label for node in ends)
        listed = ", ".join(f'"{name}"' for name in names[:3])
        where = (
            f"in the note {listed}"
            if len(names) == 1
            else f"in {len(names)} notes, including {listed}"
            if len(names) > 3
            else f"in the notes {listed}"
        )
        reason = f'The concepts "{left}" and "{right}" appear together {where}.'
        evidence = _dump_json([*names[:12], left, right])
        source_note_ids = _dump_json(sorted(shared))
        if (edge.reason, edge.evidence, edge.source_note_ids) == (
            reason,
            evidence,
            source_note_ids,
        ):
            continue
        edge.reason = reason
        edge.evidence = evidence
        edge.source_note_ids = source_note_ids
        edge.updated_at = datetime.now(UTC)
        recalculate_edge_confidence(edge, session)
    session.flush()


def _retire_removed_backlinks(session: Session, notes: list[NoteRecord]) -> None:
    """A backlink is a fact of the source text: it ends when the link is removed."""
    by_title = {_note_lookup_key(note.title): note.id for note in notes}
    by_slug = {_note_lookup_key(note.slug): note.id for note in notes}
    current: set[tuple[int, int]] = set()
    for note in notes:
        for link in _parse_json_list(note.links):
            key = _note_lookup_key(str(link))
            target_id = by_title.get(key) or by_slug.get(key)
            if target_id is not None:
                current.add((note.id, target_id))
    inactive = ("ignored", "archived", "stale")
    now = datetime.now(UTC)
    for connection in session.scalars(
        select(ConnectionRecord).where(
            ConnectionRecord.connection_type == "backlink",
            ConnectionRecord.created_by == "backlink",
            ConnectionRecord.status.not_in(inactive),
        )
    ):
        if (connection.source_note_id, connection.target_note_id) not in current:
            connection.status = "stale"
            connection.updated_at = now
    note_id_by_node = {
        node_id: source_id
        for node_id, source_id in session.execute(
            select(GraphNodeRecord.id, GraphNodeRecord.source_id).where(
                GraphNodeRecord.type == "note"
            )
        )
    }
    for edge in session.scalars(
        select(GraphEdgeRecord).where(
            GraphEdgeRecord.created_by == "backlink",
            GraphEdgeRecord.status.not_in(inactive),
        )
    ):
        ends = (
            note_id_by_node.get(edge.source_node_id),
            note_id_by_node.get(edge.target_node_id),
        )
        if ends not in current:
            edge.status = "stale"
            edge.semantic_status = "quarantined"
            edge.updated_at = now
    session.flush()


def _ensure_graph_node_context(session: Session) -> int:
    notes_by_id = {
        note.id: note
        for note in session.execute(
            select(NoteRecord).where(NoteRecord.evidence_status != "draft")
        ).scalars()
    }
    changed = 0
    from berrybrain_api.graph_write_service import GraphWriteService

    writer = GraphWriteService(session, autocommit=False)
    for node in session.execute(select(GraphNodeRecord)).scalars():
        if node.status == "ignored":
            continue
        source_note_ids = [
            int(item)
            for item in _parse_json_list(node.source_note_ids)
            if str(item).isdigit()
        ]
        related_notes = [
            notes_by_id[note_id].title
            for note_id in source_note_ids
            if note_id in notes_by_id
        ]
        evidence = [
            str(item)
            for item in _parse_json_list(node.source_evidence)
            if str(item).strip()
        ]
        if not evidence:
            evidence = related_notes or ([node.label] if node.label else [])

        ai_summary, ai_context, learning_value = _build_node_context(
            node, related_notes, evidence
        )
        values = {
            "ai_summary": node.ai_summary or ai_summary,
            "ai_context": node.ai_context or ai_context,
            "source_evidence": node.source_evidence or _dump_json(evidence[:12]),
            "learning_value": node.learning_value or learning_value[:20],
            "source_quality": node.source_quality or "contextualized",
            "provider": node.provider or node.created_by or "deterministic",
            "model": node.model or node.created_by_model or PROMPT_VERSION,
            "prompt_version": node.prompt_version or PROMPT_VERSION,
        }
        if any(
            not current
            for current in (
                node.ai_summary,
                node.ai_context,
                node.source_evidence,
                node.learning_value,
                node.source_quality,
                node.provider,
                node.model,
                node.prompt_version,
                node.generated_at,
            )
        ):
            writer.update_node_enrichment(node.id, values)
            changed += 1
    return changed


def _build_node_context(
    node: GraphNodeRecord, related_notes: list[str], evidence: list[str]
) -> tuple[str, str, str]:
    label = node.label or node.title or "Untitled node"
    note_text = _human_join(related_notes[:4]) if related_notes else "the current vault"
    evidence_text = _human_join(evidence[:4]) if evidence else label
    node_type = (node.type or "node").lower()

    if node_type == "note":
        summary = node.summary or f'"{label}" is a source note from the vault.'
        context = (
            f"This note is a primary knowledge source. BerryBrain uses it to extract "
            f"concepts, backlinks, evidence, and graph connections. Evidence: {evidence_text}."
        )
        return summary, context, "source"

    if node_type == "concept":
        summary = (
            node.summary or f'"{label}" is a recurring concept grounded in {note_text}.'
        )
        context = (
            f"This concept helps connect notes that discuss the same idea. It should be "
            f"reviewed as a possible permanent note when it appears across multiple sources. "
            f"Evidence: {evidence_text}."
        )
        return summary, context, "concept"

    if node_type == "topic":
        summary = node.summary or f'"{label}" is a topic detected from {note_text}.'
        context = (
            f"This topic groups nearby ideas from the source material. It is useful when "
            f"it explains what area of study the related notes belong to. Evidence: {evidence_text}."
        )
        return summary, context, "topic"

    if node_type == "entity":
        summary = node.summary or f'"{label}" is an entity mentioned in {note_text}.'
        context = (
            f"This entity can anchor references to people, tools, systems, projects, or named "
            f"objects across the graph. Evidence: {evidence_text}."
        )
        return summary, context, "entity"

    if node_type == "context":
        summary = node.summary or f'"{label}" is a context inferred from {note_text}.'
        context = (
            f"This context explains the situation or domain where related concepts are being "
            f"used. It helps BerryBrain answer why notes belong together. Evidence: {evidence_text}."
        )
        return summary, context, "context"

    if node_type == "gap":
        summary = (
            node.summary or f'"{label}" is a knowledge gap detected in {note_text}.'
        )
        context = (
            f"This gap marks a missing explanation, bridge, or source that would improve the "
            f"knowledge graph. Treat it as a candidate for a new note or study path. Evidence: {evidence_text}."
        )
        return summary, context, "gap"

    if node_type == "source":
        summary = node.summary or f'"{label}" is a referenced source from {note_text}.'
        context = (
            f"This source node preserves where knowledge came from and can be validated or "
            f"revisited later. Evidence: {evidence_text}."
        )
        return summary, context, "source"

    if node_type == "attachment":
        summary = node.summary or f'"{label}" is an attachment linked to {note_text}.'
        context = (
            f"This attachment is treated as supporting material for the related note. Extracted "
            f"text or future OCR/transcription can feed the Knowledge Base and graph. Evidence: {evidence_text}."
        )
        return summary, context, "attachment"

    if node_type == "insight":
        summary = (
            node.summary or f'"{label}" is an insight generated from vault evidence.'
        )
        context = (
            f"This insight exists to explain a pattern, gap, hypothesis, or action derived "
            f"from notes and graph evidence. Evidence: {evidence_text}."
        )
        return summary, context, "insight"

    summary = node.summary or f'"{label}" is a graph node grounded in {note_text}.'
    context = (
        f"This node exists because BerryBrain found evidence in the knowledge base or graph. "
        f"Evidence: {evidence_text}."
    )
    return summary, context, "knowledge"


def _ensure_graph_edge_traceability(session: Session) -> int:
    nodes_by_id = {
        node.id: node for node in session.execute(select(GraphNodeRecord)).scalars()
    }
    notes_by_id = {
        note.id: note
        for note in session.execute(
            select(NoteRecord).where(NoteRecord.evidence_status != "draft")
        ).scalars()
    }
    changed = 0
    from berrybrain_api.graph_write_service import GraphWriteService

    writer = GraphWriteService(session, autocommit=False)
    for edge in session.execute(select(GraphEdgeRecord)).scalars():
        if edge.status == "ignored":
            continue
        # AI edges are validated or quarantined by the chunk-evidence migration below.
        if edge.created_by == "ai":
            continue
        source = nodes_by_id.get(edge.source_node_id)
        target = nodes_by_id.get(edge.target_node_id)
        if source is None or target is None:
            continue
        source_note_ids = [
            int(item)
            for item in _parse_json_list(edge.source_note_ids)
            if str(item).isdigit()
        ]
        note_titles = [
            notes_by_id[note_id].title
            for note_id in source_note_ids
            if note_id in notes_by_id
        ]
        evidence = [
            str(item) for item in _parse_json_list(edge.evidence) if str(item).strip()
        ]
        if not evidence:
            evidence = note_titles or [source.label, target.label]

        if any(
            value in (None, "", "[]")
            for value in (
                edge.label,
                edge.reason,
                edge.evidence,
                edge.status,
                edge.created_by,
                edge.provider,
                edge.model,
                edge.prompt_version,
            )
        ):
            edge_evidence: list[dict[str, Any] | str] = list(evidence[:12])
            writer.upsert_edge(
                source_node_id=edge.source_node_id,
                target_node_id=edge.target_node_id,
                edge_type=edge.type,
                label=edge.label or edge.type.replace("_", " "),
                reason=edge.reason
                or (
                    f'"{source.label}" connects to "{target.label}" through '
                    f"{edge.type.replace('_', ' ')} evidence."
                ),
                evidence=edge_evidence,
                source_note_ids=source_note_ids,
                confidence=edge.confidence
                if edge.confidence is not None
                else (1.0 if edge.status == "confirmed" else 0.7),
                status=edge.status or "suggested",
                created_by="legacy_ai"
                if edge.created_by == "ai"
                else (edge.created_by or "system"),
                provider=edge.provider or "deterministic",
                model=edge.model or edge.created_by_model or PROMPT_VERSION,
                prompt_version=edge.prompt_version or PROMPT_VERSION,
            )
            changed += 1
    if changed:
        writer.deduplicate_edges()
    return changed


def _migrate_active_ai_edge_evidence(session: Session) -> dict[str, int]:
    from berrybrain_api.graph_write_service import (
        GraphWriteService,
        has_traceable_ai_evidence,
    )

    writer = GraphWriteService(session, autocommit=False)
    nodes = {
        node.id: node for node in session.execute(select(GraphNodeRecord)).scalars()
    }
    notes = {
        note.id: note
        for note in session.execute(
            select(NoteRecord).where(NoteRecord.evidence_status != "draft")
        ).scalars()
    }
    recovered = 0
    stale = 0
    for edge in session.execute(
        select(GraphEdgeRecord).where(
            GraphEdgeRecord.created_by == "ai",
            accepted_edge_clause(include_provisional=True),
        )
    ).scalars():
        if has_traceable_ai_evidence(edge):
            continue
        note_ids = {
            int(value)
            for value in _parse_json_list(edge.source_note_ids)
            if str(value).isdigit()
        }
        for node_id in (edge.source_node_id, edge.target_node_id):
            node = nodes.get(node_id)
            if node is None:
                continue
            note_ids.update(
                int(value)
                for value in _parse_json_list(node.source_note_ids)
                if str(value).isdigit()
            )
        selected_ids = [note_id for note_id in sorted(note_ids) if note_id in notes][:2]
        chunks: list[ChunkRecord] = []
        for note_id in selected_ids:
            note = notes[note_id]
            chunk = (
                session.execute(
                    select(ChunkRecord)
                    .where(
                        ChunkRecord.note_id == note_id,
                        ChunkRecord.content_hash == note.content_hash,
                    )
                    .order_by(ChunkRecord.chunk_index)
                )
                .scalars()
                .first()
            )
            if chunk is not None:
                chunks.append(chunk)
        if len(chunks) != 2:
            writer.set_edge_status(edge.id, "stale")
            stale += 1
            continue
        source_chunk, target_chunk = chunks
        evidence = {
            "sourceNoteId": source_chunk.note_id,
            "targetNoteId": target_chunk.note_id,
            "sourceChunkId": source_chunk.id,
            "targetChunkId": target_chunk.id,
            "startLine": source_chunk.start_line,
            "endLine": source_chunk.end_line,
            "excerpt": f"{source_chunk.text[:240]} | {target_chunk.text[:240]}",
            "hash": f"{source_chunk.content_hash}:{target_chunk.content_hash}",
        }
        edge.type = canonical_edge_type(edge.type)
        writer.upsert_edge(
            source_node_id=edge.source_node_id,
            target_node_id=edge.target_node_id,
            edge_type=edge.type,
            label=edge.label,
            reason=edge.reason
            or "Legacy AI relation recovered from current note chunks.",
            evidence=[evidence],
            source_note_ids=selected_ids,
            confidence=(
                edge.confidence if getattr(edge, "confidence_sample_size", 0) else None
            ),
            status=edge.status or "suggested",
            created_by="ai",
            provider=edge.provider or "legacy-ai",
            model=edge.model or edge.created_by_model or "legacy-ai",
            prompt_version=edge.prompt_version or "graph-evidence-migration.v1",
            pipeline_run_id=f"graph-evidence-migration:{uuid4()}",
        )
        recovered += 1
    return {"recovered": recovered, "stale": stale}


def infer_from_graph(session: Session, question: str) -> dict[str, Any]:
    tokens = _tokenize(question)
    if not tokens:
        return _insufficient(question)

    notes = list(
        session.execute(
            select(NoteRecord).where(NoteRecord.evidence_status != "draft")
        ).scalars()
    )
    note_by_id = {note.id: note for note in notes}
    connections = list(
        session.execute(
            select(ConnectionRecord)
            .where(ConnectionRecord.status != "ignored")
            .order_by(ConnectionRecord.confidence.desc())
        ).scalars()
    )

    matches: list[tuple[int, ConnectionRecord, NoteRecord, NoteRecord]] = []
    for conn in connections:
        source = note_by_id.get(conn.source_note_id)
        target = note_by_id.get(conn.target_note_id)
        if source is None or target is None:
            continue
        haystack = " ".join([source.title, target.title, conn.reason, conn.evidence])
        score = len(tokens & _tokenize(haystack))
        if score >= 2:
            matches.append((score, conn, source, target))

    edges = list(
        session.execute(
            select(GraphEdgeRecord)
            .where(
                accepted_edge_clause(),
            )
            .order_by(GraphEdgeRecord.confidence.desc())
        ).scalars()
    )
    graph_nodes = list(
        session.execute(select(GraphNodeRecord).where(accepted_node_clause())).scalars()
    )
    node_by_id = {node.id: node for node in graph_nodes}
    edge_matches: list[
        tuple[int, GraphEdgeRecord, GraphNodeRecord, GraphNodeRecord]
    ] = []
    for edge in edges:
        graph_source = node_by_id.get(edge.source_node_id)
        graph_target = node_by_id.get(edge.target_node_id)
        if graph_source is None or graph_target is None:
            continue
        haystack = " ".join(
            [
                graph_source.label,
                graph_target.label,
                edge.type,
                edge.reason or "",
                edge.evidence or "",
            ]
        )
        score = len(tokens & _tokenize(haystack))
        if score >= 2:
            edge_matches.append((score, edge, graph_source, graph_target))

    if not matches and not edge_matches:
        return _insufficient(question)

    best_conn_score = max((m[0] for m in matches), default=0)
    best_edge_score = max((m[0] for m in edge_matches), default=0)

    if best_edge_score >= best_conn_score and edge_matches:
        edge_matches.sort(
            key=lambda item: (item[0], item[1].confidence or 0), reverse=True
        )
        _, edge, graph_source, graph_target = edge_matches[0]
        evidence = _parse_json_list(edge.evidence) or [
            graph_source.label,
            graph_target.label,
        ]
        return {
            "status": "answered",
            "question": question,
            "answer": edge.reason
            or f"{graph_source.label} is connected to {graph_target.label}.",
            "confidence": edge.confidence if edge.confidence_sample_size else None,
            "confidenceInterval": serialize_confidence(edge),
            "relatedNodes": [graph_source.label, graph_target.label],
            "connections": [
                {
                    "id": edge.id,
                    "type": edge.type,
                    "reason": edge.reason,
                    "confidence": edge.confidence,
                }
            ],
            "evidence": evidence,
            "actions": [
                "Highlight in graph",
                "Create insight",
                "Create permanent note",
                "Generate review",
            ],
        }

    matches.sort(key=lambda item: (item[0], item[1].confidence), reverse=True)
    _, conn, source, target = matches[0]
    evidence = _parse_json_list(conn.evidence) or [source.title, target.title]
    return {
        "status": "answered",
        "question": question,
        "answer": conn.reason,
        "confidence": (conn.confidence or 0) / 100
        if conn.confidence_sample_size
        else None,
        "confidenceInterval": serialize_percentage_confidence(conn),
        "relatedNodes": [source.title, target.title],
        "connections": [
            {
                "id": conn.id,
                "type": conn.connection_type,
                "reason": conn.reason,
                "confidence": conn.confidence,
            }
        ],
        "evidence": evidence,
        "actions": [
            "Highlight in graph",
            "Create insight",
            "Create permanent note",
            "Generate review",
        ],
    }


def _generate_deterministic_insights(session: Session) -> int:
    """Create learner-facing insights only when note evidence is concrete."""
    notes = list(
        session.execute(
            select(NoteRecord).where(NoteRecord.evidence_status != "draft")
        ).scalars()
    )
    note_by_id = {note.id: note for note in notes}
    concepts = list(session.execute(select(ConceptRecord)).scalars())
    created_or_updated = 0
    _settle_shared_context_edges(session)
    _retire_removed_backlinks(session, notes)
    stabilize_feedback_keys(session)
    drop_missing_notes(session)
    content_insights = ContentInsights(session)

    for concept in concepts:
        visible_concept_node = session.execute(
            select(GraphNodeRecord).where(
                GraphNodeRecord.type == "concept",
                GraphNodeRecord.source_id == concept.id,
                accepted_node_clause(include_provisional=True),
            )
        ).scalar_one_or_none()
        if visible_concept_node is None:
            continue
        note_ids = [
            note_id
            for note_id in _parse_json_list(concept.related_note_ids)
            if isinstance(note_id, int) and note_id in note_by_id
        ]
        if len(note_ids) < 2:
            continue
        # Order by title, not by insertion: a rebuild after edits must read the
        # same as one made from scratch over the same notes.
        related = sorted(
            (note_by_id[note_id] for note_id in note_ids),
            key=lambda note: (note.title.casefold(), note.path),
        )[:4]
        title = f'Connection pattern: "{concept.name}" links {len(note_ids)} notes'
        description = (
            f'The concept "{concept.name}" appears across '
            + ", ".join(note.title for note in related)
            + ". This is a real overlap in the current vault, not a system diagnostic."
        )
        insight = _upsert_content_insight(
            content_insights,
            insight_type="new_connection",
            subject=concept.normalized_name or concept.name,
            title=title,
            description=description,
            related_note_ids=note_ids,
            evidence=[f"{note.title}: {concept.name}" for note in related],
            why_it_matters=(
                "Repeated concepts indicate material that can be connected into a "
                "study path or permanent note."
            ),
            suggested_action=(
                f'Open the related notes and create a bridge note around "{concept.name}".'
            ),
            graph_impact=(
                f'Keeps "{concept.name}" as a concept node and connects it to the '
                "source notes that support it."
            ),
            priority=7,
        )
        if insight:
            created_or_updated += 1

    graph_nodes = list(
        session.execute(
            select(GraphNodeRecord).where(
                GraphNodeRecord.type == "note",
                accepted_node_clause(),
            )
        ).scalars()
    )
    graph_edges = list(
        session.execute(
            select(GraphEdgeRecord).where(
                accepted_edge_clause(include_provisional=True)
            )
        ).scalars()
    )
    insight_node_ids = set(
        session.execute(
            select(GraphNodeRecord.id).where(GraphNodeRecord.type == "insight")
        ).scalars()
    )
    structural_edges = [
        edge
        for edge in graph_edges
        if edge.source_node_id not in insight_node_ids
        and edge.target_node_id not in insight_node_ids
    ]
    connected_ids = {edge.source_node_id for edge in structural_edges} | {
        edge.target_node_id for edge in structural_edges
    }
    isolated = [node for node in graph_nodes if node.id not in connected_ids]
    for node in isolated[:3]:
        title = f'Knowledge gap: "{node.label}" is still isolated'
        note_ids = [
            note_id
            for note_id in _parse_json_list(node.source_note_ids)
            if isinstance(note_id, int)
        ]
        insight = _upsert_content_insight(
            content_insights,
            insight_type="knowledge_gap",
            subject=node.label,
            title=title,
            description=(
                f'The note "{node.label}" exists in the vault but has no visible '
                "knowledge connection yet."
            ),
            related_note_ids=note_ids,
            evidence=[node.label, node.source_evidence or node.summary],
            why_it_matters=(
                "Isolated notes are harder to reuse because they do not yet explain "
                "how they relate to the rest of the vault."
            ),
            suggested_action=(
                "Add links, tags, or a short context paragraph so BerryBrain can "
                "connect this note to nearby ideas."
            ),
            graph_impact="Marks an orphan note that needs more context or connections.",
            priority=5,
        )
        if insight:
            created_or_updated += 1

    content_insights.retire_unsupported()
    return created_or_updated


def _generate_graph_insights(
    session: Session, insight_ids: set[int] | None = None
) -> int:
    query = select(InsightRecord).order_by(InsightRecord.id)
    if insight_ids is not None:
        query = query.where(InsightRecord.id.in_(insight_ids))
    candidates = _insight_target_candidates(session)
    for insight in list(session.execute(query).scalars()):
        if not _is_graph_worthy_insight(insight):
            remove_insight_nodes(session, insight.id)
            continue
        node = _upsert_insight_node(session, insight)
        if node is not None:
            _connect_insight_to_sources(session, insight, node, candidates)

    return 0


def _upsert_insight_node(
    session: Session, insight: InsightRecord
) -> GraphNodeRecord | None:
    """Project the current state of an insight, replacing the previous one."""
    from berrybrain_api.graph_write_service import GraphWriteService

    label = insight.title[:120].strip()
    evidence = _parse_json_list(insight.evidence)
    issues = validate_node_name("insight", label)
    if issues:
        quarantine_generated_candidate(
            session,
            kind="node",
            proposed_type="insight",
            proposed_label=label,
            issues=issues,
            payload={
                "source": "insight",
                "sourceId": insight.id,
                "evidence": evidence,
            },
        )
        return None
    related_ids = sorted(
        {
            int(value)
            for value in _parse_json_list(insight.related_notes)
            if str(value).isdigit()
        }
    )
    existing = session.execute(
        select(GraphNodeRecord).where(
            GraphNodeRecord.type == "insight",
            GraphNodeRecord.source == "insight",
            GraphNodeRecord.source_id == insight.id,
        )
    ).scalar_one_or_none()
    if existing is not None:
        # An upsert merges provenance. Here the insight is the authority, so
        # notes that no longer support it must not survive in its node.
        existing.source_note_ids = json.dumps(related_ids, separators=(",", ":"))
    evidence_texts = sorted({str(item) for item in evidence if str(item)})[:12]
    endorsed = (insight.status or "") in {"accepted", "applied", "reviewed"}
    return GraphWriteService(session, autocommit=False).upsert_node(
        node_type="insight",
        label=label,
        title=insight.title,
        summary=insight.description or "",
        source="insight",
        source_id=insight.id,
        source_note_ids=related_ids,
        source_evidence=evidence_texts,
        created_by="ai"
        if insight.provider and insight.provider != "deterministic"
        else "system",
        model=insight.model or "graph-insight.v1",
        status="confirmed" if endorsed else (insight.status or "suggested"),
        source_quality="extracted",
        learning_value="insight",
        graph_metadata={"evidence": evidence_texts},
    )


def _upsert_content_insight(
    content_insights: ContentInsights,
    insight_type: str,
    subject: str,
    title: str,
    description: str,
    related_note_ids: list[int],
    evidence: list[str],
    why_it_matters: str,
    suggested_action: str,
    graph_impact: str,
    priority: int = 0,
) -> InsightRecord | None:
    if len([item for item in evidence if str(item or "").strip()]) < 2:
        return None
    insight = content_insights.claim(insight_type, subject, title)
    insight.description = description
    insight.related_notes = _dump_json(sorted(set(related_note_ids)))
    insight.priority = priority
    insight.why_it_matters = why_it_matters
    insight.evidence = _dump_json(evidence[:8])
    insight.suggested_action = suggested_action
    insight.graph_impact = graph_impact
    signals = [
        ConfidenceSignal(1.0, f"insight-evidence:{index}:{item}")
        for index, item in enumerate(evidence[:8])
    ]
    signals.extend(
        ConfidenceSignal(1.0, f"related-note:{note_id}")
        for note_id in sorted(set(related_note_ids))
    )
    coverage_signal = evidence_coverage_signal(
        [title, description, why_it_matters, suggested_action, graph_impact],
        evidence,
    )
    if coverage_signal is not None:
        signals.append(coverage_signal)
    persist_confidence(insight, estimate_confidence(signals))
    now = datetime.now(UTC)
    if insight.status not in DECIDED_STATUSES:
        # Still derived from the current notes, so its lifetime starts again.
        insight.status = "suggested"
        insight.expires_at = now + CONTENT_LIFETIME
    insight.provider = CONTENT_PROVIDER
    insight.model = CONTENT_MODEL
    insight.prompt_version = "content-insight.v1"
    insight.reasoning = "Generated from shared concepts and graph structure using vault notes as evidence."
    insight.source_context = _dump_json({"source": "knowledge_graph"})
    insight.updated_at = now
    return insight


def _is_graph_worthy_insight(insight: InsightRecord) -> bool:
    if getattr(insight, "dismissed_at", None) is not None:
        return False
    if (insight.status or "") in {
        "ignored",
        "archived",
        "expired",
        "dismissed",
    }:
        return False
    if (getattr(insight, "type", "") or "").lower() in {
        "system_diagnostic",
        "pipeline_bottleneck",
        "provider_issue",
        "job_backlog",
        "worker_status",
    }:
        return False
    evidence = _parse_json_list(insight.evidence)
    combined = " ".join(
        [
            insight.title or "",
            insight.description or "",
            getattr(insight, "why_it_matters", "") or "",
            getattr(insight, "suggested_action", "") or "",
            getattr(insight, "graph_impact", "") or "",
            " ".join(str(item) for item in evidence),
        ]
    ).lower()
    if any(
        term in combined
        for term in (
            "explainedconnections",
            "graphnotes",
            "jobsbytype",
            "generate_note_title",
            "enrich_graph_node",
            "semanticstate",
            "raw json",
            "pipeline bottleneck",
            "jobrecord",
        )
    ):
        return False
    if len(evidence) < 2:
        return False
    required_text = [
        insight.title,
        insight.description,
        getattr(insight, "why_it_matters", ""),
        getattr(insight, "suggested_action", ""),
        getattr(insight, "graph_impact", ""),
    ]
    if any(not (value or "").strip() for value in required_text):
        return False
    return (insight.title or "").strip() != (insight.description or "").strip()


def _connect_insight_to_sources(
    session: Session,
    insight: InsightRecord,
    insight_node: GraphNodeRecord,
    candidates: list[tuple[GraphNodeRecord, tuple[str, ...]]],
) -> int:
    targets = _resolve_insight_source_nodes(
        session, insight, insight_node.id, candidates
    )[:MAX_INSIGHT_TARGETS]
    _drop_outdated_insight_edges(session, insight, insight_node, targets)
    evidence = _insight_evidence_strings(insight)[:8]
    created = 0
    for target in targets:
        source_note_ids = sorted(
            {
                int(item)
                for item in _parse_json_list(target.source_note_ids)
                if str(item).isdigit()
            }
        )
        edge = _upsert_graph_edge(
            session,
            insight_node.id,
            target.id,
            "insight_suggested",
            "insight citation",
            (
                f'The insight "{insight.title}" cites "{target.label}" as part '
                "of its supporting evidence."
            ),
            evidence or [insight.title, target.label],
            source_note_ids,
            "system",
            "confirmed"
            if (
                insight_node.status == "confirmed"
                or insight.status in {"confirmed", "applied"}
            )
            else "suggested",
            provider=insight.provider or "unknown",
            model=insight.model or "insight-generate.v2",
            prompt_version=insight.prompt_version or "insight-generate.v2",
            confidence=(insight.confidence if insight.confidence_sample_size else None),
            replace_evidence=True,
        )
        if edge is not None:
            created += 1
    return created


def _drop_outdated_insight_edges(
    session: Session,
    insight: InsightRecord,
    insight_node: GraphNodeRecord,
    targets: list[GraphNodeRecord],
) -> None:
    """Remove generated citations that the current evidence does not support."""
    from berrybrain_api.graph_write_service import GraphWriteService

    target_ids = {target.id for target in targets}
    citation_type = canonical_edge_type("insight_suggested")
    related_ids = {
        int(value)
        for value in _parse_json_list(insight.related_notes)
        if str(value).isdigit()
    }
    writer = GraphWriteService(session, autocommit=False)
    for edge in list(
        session.execute(
            select(GraphEdgeRecord).where(
                (GraphEdgeRecord.source_node_id == insight_node.id)
                | (GraphEdgeRecord.target_node_id == insight_node.id),
                GraphEdgeRecord.created_by == "system",
            )
        ).scalars()
    ):
        outgoing = edge.source_node_id == insight_node.id
        other = session.get(
            GraphNodeRecord, edge.target_node_id if outgoing else edge.source_node_id
        )
        if outgoing and edge.type == citation_type:
            outdated = edge.target_node_id not in target_ids
        else:
            outdated = bool(
                related_ids
                and other is not None
                and other.type == "note"
                and other.source_id not in related_ids
            )
        if outdated:
            writer.delete_edge(edge.id, reason="Insight no longer cites this source")


def _searchable_text(value: str) -> str:
    """Words separated and surrounded by single spaces, for whole-word lookup."""
    words = " ".join(re.findall(r"[^\W_]+", value.casefold()))
    return f" {words} "


def _insight_target_candidates(
    session: Session,
) -> list[tuple[GraphNodeRecord, tuple[str, ...]]]:
    candidates = []
    for node in session.execute(
        select(GraphNodeRecord).where(
            GraphNodeRecord.type != "insight", accepted_node_clause()
        )
    ).scalars():
        names = {_searchable_text(node.label), _searchable_text(node.title or "")}
        candidates.append(
            (node, tuple(sorted(name for name in names if len(name) > 4)))
        )
    return candidates


def _resolve_insight_source_nodes(
    session: Session,
    insight: InsightRecord,
    insight_node_id: int,
    candidates: list[tuple[GraphNodeRecord, tuple[str, ...]]],
) -> list[GraphNodeRecord]:
    """Nodes an insight cites, most relevant first and in a stable order."""
    evidence_text = "\n".join(_insight_evidence_strings(insight))
    targets: dict[int, GraphNodeRecord] = {}

    for match in re.finditer(
        r"\b(?:note|concept|topic|context|entity|gap|source)_(\d+)\b",
        evidence_text,
        re.IGNORECASE,
    ):
        node = session.get(GraphNodeRecord, int(match.group(1)))
        if node is not None and node.id != insight_node_id and node.status != "ignored":
            targets[node.id] = node

    edge_ids = {
        int(match.group(1))
        for match in re.finditer(
            r"\b(?:edge\s+id|connection\s+id|edge|connection)\s*[_#:]?\s*(\d+)\b",
            evidence_text,
            re.IGNORECASE,
        )
    }
    if edge_ids:
        edges = list(
            session.execute(
                select(GraphEdgeRecord)
                .where(GraphEdgeRecord.id.in_(edge_ids))
                .order_by(GraphEdgeRecord.id)
            ).scalars()
        )
        for edge in edges:
            for node_id in (edge.source_node_id, edge.target_node_id):
                node = session.get(GraphNodeRecord, node_id)
                if (
                    node is not None
                    and node.id != insight_node_id
                    and node.status != "ignored"
                    and node.semantic_status == "active"
                ):
                    targets[node.id] = node

    related_ids = {
        int(value)
        for value in _parse_json_list(insight.related_notes)
        if str(value).isdigit()
    }
    title_text = _searchable_text(insight.title or "")
    searchable_evidence = _searchable_text(evidence_text)
    named: list[tuple[int, str, int, GraphNodeRecord]] = []
    for node, names in candidates:
        if node.id == insight_node_id or node.id in targets:
            continue
        is_source_note = node.type == "note" and node.source_id in related_ids
        if node.type == "note" and related_ids and not is_source_note:
            # A note that merely shares words with the evidence is not a source.
            continue
        if not any(name in searchable_evidence for name in names):
            continue
        in_title = any(name in title_text for name in names)
        rank = 0 if in_title and node.type != "note" else 1 if is_source_note else 2
        named.append((rank, node.label.casefold(), node.id, node))
    for _, _, _, node in sorted(named, key=lambda item: item[:3]):
        targets[node.id] = node
    return list(targets.values())


def _insight_evidence_strings(insight: InsightRecord) -> list[str]:
    values = []
    for item in _parse_json_list(insight.evidence):
        if isinstance(item, dict):
            values.append(_dump_json(item))
        elif item:
            values.append(str(item))
    return values


async def infer_from_graph_with_ai(session: Session, question: str) -> dict[str, Any]:
    evidence_base = infer_from_graph(session, question)
    if evidence_base["status"] != "answered":
        evidence_base = _build_graph_context_for_ai(session, question)
    if evidence_base["status"] == "insufficient_evidence":
        return evidence_base

    config = get_ai_config(session)
    system = (
        "You are BerryBrain's graph inference module. "
        "Answer in English using only the provided evidence. "
        "If the evidence does not support the answer, return status insufficient_evidence. "
        "Return JSON with: status, answer, evidence, relatedNodes, suggestions."
    )
    prompt = _dump_json(
        {
            "question": question,
            "graphEvidence": evidence_base,
            "configuredProvider": config.get("provider", ""),
            "configuredModel": config.get("cloud_model")
            or config.get("ollama_model")
            or "",
            "rules": [
                "Do not invent connections without evidence.",
                "Cite the evidence used.",
                "Keep the answer short and actionable.",
                "If the question asks for search/listing, use the provided nodes and edges.",
            ],
        }
    )
    try:
        ai_result = await generate_graph_answer(config, prompt, system, session=session)
    except (GraphAIUnavailable, Exception) as exc:
        return {
            **evidence_base,
            "status": "waiting_provider",
            "answer": f"Configured AI is unavailable for graph inference: {exc}",
            "provider": config.get("provider", ""),
            "model": config.get("cloud_model") or config.get("ollama_model") or "",
        }

    status = str(ai_result.get("status") or "answered")
    evidence = ai_result.get("evidence")
    if not isinstance(evidence, list) or not evidence:
        return {
            **evidence_base,
            "status": "insufficient_evidence",
            "answer": "The AI did not return enough evidence to support this inference.",
            "provider": config.get("provider", ""),
            "model": config.get("cloud_model") or config.get("ollama_model") or "",
        }
    return {
        **evidence_base,
        "status": status,
        "answer": str(ai_result.get("answer") or evidence_base["answer"]),
        "evidence": evidence,
        "relatedNodes": ai_result.get("relatedNodes")
        if isinstance(ai_result.get("relatedNodes"), list)
        else evidence_base.get("relatedNodes", []),
        "suggestions": ai_result.get("suggestions", []),
        "provider": config.get("provider", ""),
        "model": config.get("cloud_model") or config.get("ollama_model") or "",
    }


def _build_graph_context_for_ai(session: Session, question: str) -> dict[str, Any]:
    tokens = _tokenize(question)
    nodes = list(
        session.execute(
            select(GraphNodeRecord).where(
                accepted_node_clause(),
            )
        ).scalars()
    )
    edges = list(
        session.execute(
            select(GraphEdgeRecord).where(
                accepted_edge_clause(),
            )
        ).scalars()
    )
    if not nodes:
        notes = list(
            session.execute(
                select(NoteRecord).where(NoteRecord.evidence_status != "draft")
            ).scalars()
        )
        if not notes:
            return _insufficient(question)
        note_evidence = [f"Note: {note.title} ({note.path})" for note in notes[:12]]
        estimate = estimate_confidence(
            ConfidenceSignal(1.0, f"source-note:{note.id}") for note in notes[:12]
        )
        return {
            "status": "context_ready",
            "question": question,
            "answer": "",
            "confidence": estimate.score,
            "confidenceInterval": serialize_estimate(estimate),
            "relatedNodes": [note.title for note in notes[:12]],
            "connections": [],
            "evidence": note_evidence,
            "graphContext": {
                "nodes": [
                    {
                        "id": f"note_{note.id}",
                        "type": "note",
                        "label": note.title,
                        "path": note.path,
                    }
                    for note in notes[:12]
                ],
                "edges": [],
            },
            "actions": [
                "Highlight in graph",
                "Create insight",
                "Create permanent note",
            ],
        }

    node_by_id = {node.id: node for node in nodes}
    scored_nodes: list[tuple[int, GraphNodeRecord]] = []
    for node in nodes:
        haystack = " ".join(
            [
                node.label,
                getattr(node, "title", ""),
                getattr(node, "summary", ""),
                getattr(node, "ai_notes", ""),
                getattr(node, "graph_metadata", ""),
            ]
        )
        score = len(tokens & _tokenize(haystack)) if tokens else 0
        scored_nodes.append((score, node))
    scored_nodes.sort(key=lambda item: (item[0], item[1].confidence), reverse=True)

    scored_edges: list[tuple[int, GraphEdgeRecord]] = []
    for edge in edges:
        source = node_by_id.get(edge.source_node_id)
        target = node_by_id.get(edge.target_node_id)
        haystack = " ".join(
            [
                source.label if source else "",
                target.label if target else "",
                edge.type,
                edge.reason,
                edge.evidence,
                getattr(edge, "ai_notes", ""),
            ]
        )
        score = len(tokens & _tokenize(haystack)) if tokens else 0
        scored_edges.append((score, edge))
    scored_edges.sort(key=lambda item: (item[0], item[1].confidence), reverse=True)

    matched_nodes = [node for score, node in scored_nodes if score > 0][:12]
    matched_edges = [edge for score, edge in scored_edges if score > 0][:12]
    if not matched_nodes:
        matched_nodes = [node for _, node in scored_nodes[:12]]
    if not matched_edges:
        matched_edges = [edge for _, edge in scored_edges[:12]]
    if not matched_nodes and not matched_edges:
        return _insufficient(question)

    context_nodes = [
        {
            "id": node.id,
            "type": node.type,
            "label": node.label,
            "summary": node.summary,
            "status": node.status,
            "confidence": active_node_confidence(node),
            "sourceNoteIds": _parse_json_list(node.source_note_ids),
            "aiNotes": getattr(node, "ai_notes", ""),
        }
        for node in matched_nodes
    ]
    context_edges = []
    evidence: list[str] = []
    for edge in matched_edges:
        source = node_by_id.get(edge.source_node_id)
        target = node_by_id.get(edge.target_node_id)
        item = {
            "id": edge.id,
            "type": edge.type,
            "source": source.label if source else str(edge.source_node_id),
            "target": target.label if target else str(edge.target_node_id),
            "reason": edge.reason,
            "evidence": _parse_json_list(edge.evidence),
            "confidence": edge.confidence,
            "status": edge.status,
            "aiNotes": getattr(edge, "ai_notes", ""),
        }
        context_edges.append(item)
        evidence.append(f"{item['source']} -> {item['target']}: {edge.reason}")

    if not evidence:
        evidence = [f"{node.type}: {node.label}" for node in matched_nodes[:8]]

    confidence_signals = [
        ConfidenceSignal(node.confidence, f"graph-node:{node.id}")
        for node in matched_nodes
        if node_confidence_applicable(node.type) and node.confidence_sample_size
    ]
    confidence_signals.extend(
        ConfidenceSignal(edge.confidence, f"graph-edge:{edge.id}")
        for edge in matched_edges
        if edge.confidence_sample_size
    )
    estimate = estimate_confidence(confidence_signals)
    return {
        "status": "context_ready",
        "question": question,
        "answer": "",
        "confidence": estimate.score,
        "confidenceInterval": serialize_estimate(estimate),
        "relatedNodes": [node["label"] for node in context_nodes],
        "connections": context_edges,
        "evidence": evidence[:12],
        "graphContext": {"nodes": context_nodes, "edges": context_edges},
        "actions": ["Highlight in graph", "Create insight", "Create permanent note"],
    }


def summarize_graph(
    session: Session, *, include_provisional: bool = False
) -> dict[str, Any]:
    accepted_node_ids = select(GraphNodeRecord.id).where(
        accepted_node_clause(include_provisional=include_provisional),
    )
    node_ids = set(session.execute(accepted_node_ids).scalars())
    edge_rows = (
        list(
            session.execute(
                select(
                    GraphEdgeRecord.source_node_id,
                    GraphEdgeRecord.target_node_id,
                ).where(
                    accepted_edge_clause(include_provisional=include_provisional),
                    GraphEdgeRecord.source_node_id.in_(accepted_node_ids),
                    GraphEdgeRecord.target_node_id.in_(accepted_node_ids),
                )
            )
            .tuples()
            .all()
        )
        if node_ids
        else []
    )
    degrees: dict[int, int] = defaultdict(int)
    for source_node_id, target_node_id in edge_rows:
        degrees[source_node_id] += 1
        degrees[target_node_id] += 1
    return {
        "nodes": len(node_ids),
        "edges": len(edge_rows),
        "orphans": sum(1 for node_id in node_ids if degrees.get(node_id, 0) == 0),
        "clusters": _estimate_clusters_from_ids(node_ids, edge_rows),
        "centralNotes": [
            {"id": node_id, "degree": degree}
            for node_id, degree in sorted(
                degrees.items(), key=lambda item: item[1], reverse=True
            )[:5]
        ],
    }


def _estimate_clusters_from_ids(
    node_ids: set[int], edge_rows: list[tuple[int, int]]
) -> int:
    if not node_ids:
        return 0
    adjacency: dict[int, set[int]] = defaultdict(set)
    for source_node_id, target_node_id in edge_rows:
        adjacency[source_node_id].add(target_node_id)
        adjacency[target_node_id].add(source_node_id)
    visited: set[int] = set()
    clusters = 0
    for node_id in node_ids:
        if node_id in visited:
            continue
        clusters += 1
        stack = [node_id]
        while stack:
            current = stack.pop()
            if current in visited:
                continue
            visited.add(current)
            stack.extend(adjacency[current] - visited)
    return clusters


def get_node_summary(session: Session, node_id: int) -> dict[str, Any]:
    from berrybrain_api.graph_feedback import (
        node_artifact_key,
        node_source_note_ids,
        resolve_feedback,
    )
    from berrybrain_api.semantic_enrichment import source_fingerprint

    node = session.get(GraphNodeRecord, node_id)
    if node is None:
        raise HTTPException(status_code=404, detail="Graph node not found")
    note_ids = _parse_json_list(node.source_note_ids)
    notes = [
        session.get(NoteRecord, note_id)
        for note_id in note_ids
        if isinstance(note_id, int)
    ]
    note_records: list[NoteRecord] = [note for note in notes if note is not None]
    edges = list(
        session.execute(
            select(GraphEdgeRecord).where(
                (GraphEdgeRecord.source_node_id == node.id)
                | (GraphEdgeRecord.target_node_id == node.id),
                accepted_edge_clause(),
            )
        ).scalars()
    )
    edge_types: dict[str, int] = {}
    for edge in edges:
        edge_types[edge.type] = edge_types.get(edge.type, 0) + 1
    synthetic_summary = node.summary or _build_node_summary(
        node, note_records, edges, edge_types
    )
    feedback = resolve_feedback(
        session,
        artifact_kind="node",
        artifact_key=node_artifact_key(node.type, node.label),
        source_note_ids=node_source_note_ids(node),
    )

    from berrybrain_api.models import GraphResearchResultRecord

    external_research = list(
        session.execute(
            select(GraphResearchResultRecord)
            .where(
                GraphResearchResultRecord.node_id == node.id,
                GraphResearchResultRecord.status.in_(["suggested", "confirmed"]),
            )
            .order_by(GraphResearchResultRecord.id.desc())
            .limit(8)
        ).scalars()
    )

    return {
        "id": node.id,
        "stableId": node.stable_id,
        "iri": node.iri,
        "artifactVersion": node.artifact_version,
        "type": node.type,
        "label": node.label,
        "title": node.title or node.label,
        "summary": synthetic_summary,
        "source": node.source,
        "sourceNoteIds": note_ids,
        "sourceFingerprint": source_fingerprint(session, node),
        "confidence": active_node_confidence(node),
        "confidenceInterval": serialize_confidence(node),
        "createdBy": node.created_by,
        "createdByModel": node.created_by_model,
        "status": node.status,
        "aiNotes": getattr(node, "ai_notes", ""),
        "userNotes": getattr(node, "user_notes", ""),
        "aiContext": getattr(node, "ai_context", ""),
        "aiSummary": getattr(node, "ai_summary", ""),
        "sourceEvidence": getattr(node, "source_evidence", ""),
        "learningValue": getattr(node, "learning_value", ""),
        "sourceQuality": getattr(node, "source_quality", ""),
        "validationStatus": getattr(node, "validation_status", "unvalidated"),
        "provider": getattr(node, "provider", ""),
        "model": getattr(node, "model", ""),
        "promptVersion": getattr(node, "prompt_version", ""),
        "semanticState": getattr(node, "semantic_state", "pending"),
        "semanticProfileVersion": getattr(node, "semantic_profile_version", 0),
        "clusterId": getattr(node, "cluster_id", None),
        "colorId": getattr(node, "color_id", "pending"),
        "colorConfidence": getattr(node, "color_confidence", 0.0),
        "colorReason": getattr(node, "color_reason", ""),
        "semanticStatus": getattr(node, "semantic_status", "active"),
        "ontology": {
            "class": getattr(node, "ontology_class", ""),
            "canonicalLabel": getattr(node, "canonical_label", ""),
        },
        "generatedAt": node.generated_at.isoformat()
        if getattr(node, "generated_at", None)
        else None,
        "metadata": _parse_json_object(node.graph_metadata),
        "notes": [
            {
                "id": note.id,
                "stableId": note.stable_id,
                "sourceVersion": note.source_version,
                "title": note.title,
                "path": note.path,
                "snippet": (note.content or "")[:600],
            }
            for note in note_records
        ],
        "externalResearch": [
            {
                "id": item.id,
                "title": item.title,
                "sourceUrl": item.source_url,
                "evidence": item.evidence,
                "query": item.query,
                "status": item.status,
            }
            for item in external_research
        ],
        "connections": [_serialize_edge(edge) for edge in edges],
        "whyThisExists": _why_node_exists(node, note_records),
        "feedback": (
            {
                "action": feedback.action,
                "recordId": feedback.record_id,
                "suppresses": feedback.suppresses,
                "scope": "source_context",
            }
            if feedback
            else None
        ),
    }


def _serialize_edge(edge: GraphEdgeRecord) -> dict[str, Any]:
    return {
        "id": edge.id,
        "stableId": edge.stable_id,
        "iri": edge.iri,
        "artifactVersion": edge.artifact_version,
        "sourceNodeId": edge.source_node_id,
        "targetNodeId": edge.target_node_id,
        "type": edge.type,
        "label": edge.label,
        "reason": edge.reason,
        "evidence": _parse_json_list(edge.evidence),
        "aiNotes": edge.ai_notes,
        "userNotes": getattr(edge, "user_notes", ""),
        "confidence": edge.confidence if edge.confidence_sample_size else None,
        "confidenceInterval": serialize_confidence(edge),
        "status": edge.status,
        "semanticStatus": getattr(edge, "semantic_status", "active"),
        "ontology": {"property": getattr(edge, "ontology_property", "")},
        "createdBy": edge.created_by,
        "provider": edge.provider,
        "model": edge.model,
    }


def _build_node_summary(
    node: GraphNodeRecord,
    notes: list[NoteRecord],
    edges: list[GraphEdgeRecord],
    edge_types: dict,
) -> str:
    parts = []
    note_titles = [n.title for n in notes[:3] if n.title]
    if note_titles:
        parts.append(f"Source notes: {', '.join(note_titles)}.")
    if edge_types:
        type_names = {
            "backlink": "backlinks",
            "explicit_link": "explicit links",
            "semantic": "semantic links",
            "semantic_relation": "semantic relations",
            "shared_concept": "shared concepts",
            "related": "relations",
            "derived_from": "derived evidence",
        }
        conn_list = [
            f"{edge_types[t]} {type_names.get(t, t)}"
            for t in sorted(edge_types.keys())[:4]
        ]
        parts.append(f"Connected through: {', '.join(conn_list)}.")
    if node.type == "note" and len(notes) == 1:
        snippet = (getattr(notes[0], "content", "") or "")[:150].strip()
        if snippet:
            parts.append(f'Content: "{snippet}..."')
    if node.type == "topic" and node.label:
        parts.append(
            "This topic was extracted from notes. Enrich it with AI, turn it into a permanent note, or connect it to other concepts."
        )
    if node.type == "concept" and node.label:
        parts.append(
            "Recurring concept. Connect it with notes to strengthen the graph."
        )
    return (
        " ".join(parts)
        if parts
        else "Knowledge graph node. Open it to inspect connections and source notes."
    )


def _why_node_exists(node: GraphNodeRecord, notes: list[NoteRecord]) -> str:
    if node.type == "note":
        path = notes[0].path if notes else ""
        folder = path.split("/")[0] if "/" in path else ""
        return f"This note exists in the vault{f' under {folder}' if folder else ''}."
    if node.type == "concept":
        titles = ", ".join(note.title for note in notes[:3])
        return (
            f"Extracted from: {titles}."
            if titles
            else "Extracted from system metadata."
        )
    if node.type == "topic":
        titles = ", ".join(note.title for note in notes[:3])
        return (
            f"Topic extracted from: {titles}."
            if titles
            else "Topic detected from note headings."
        )
    if node.type == "entity":
        return "Technical entity detected from metadata."
    return f"This node ({node.type}) was created by the knowledge pipeline."


def _estimate_clusters(
    nodes: list[GraphNodeRecord], edges: list[GraphEdgeRecord]
) -> int:
    if not nodes:
        return 0
    adjacency: dict[int, set[int]] = defaultdict(set)
    for edge in edges:
        adjacency[edge.source_node_id].add(edge.target_node_id)
        adjacency[edge.target_node_id].add(edge.source_node_id)
    visited: set[int] = set()
    clusters = 0
    for node in nodes:
        if node.id in visited:
            continue
        clusters += 1
        stack = [node.id]
        while stack:
            current = stack.pop()
            if current in visited:
                continue
            visited.add(current)
            stack.extend(adjacency[current] - visited)
    return clusters


def _insufficient(question: str) -> dict[str, Any]:
    return {
        "status": "insufficient_evidence",
        "question": question,
        "answer": "There is not enough evidence in your graph to support that relationship yet.",
        "relatedNodes": [],
        "connections": [],
        "evidence": [],
        "actions": [],
    }


def _tokenize(text: str) -> set[str]:
    words = re.findall(r"[\wÀ-ÿ]{3,}", text.lower())
    return {word for word in words if word not in STOPWORDS}


def _note_lookup_key(value: str) -> str:
    return note_lookup_key(value)


def _upsert_typed_node(
    session: Session,
    node_type: str,
    label: str,
    title: str,
    summary: str,
    source: str,
    source_id: int,
    source_note_ids: list[int],
    evidence: list[str],
    created_by: str,
    confidence: float | None = None,
    status: str = "suggested",
    model: str = "",
) -> GraphNodeRecord | None:
    normalized_label = normalize_concept_name(label)
    if not normalized_label:
        return None
    canonical_type = canonical_node_type(node_type)
    issues = validate_node_name(canonical_type, label)
    if issues:
        quarantine_generated_candidate(
            session,
            kind="node",
            proposed_type=canonical_type,
            proposed_label=label,
            issues=issues,
            payload={"source": source, "sourceId": source_id, "evidence": evidence},
        )
        return None
    candidates = list(
        session.execute(
            select(GraphNodeRecord).where(
                GraphNodeRecord.type != "note",
                GraphNodeRecord.type != "insight",
            )
        ).scalars()
    )
    existing = next(
        (
            node
            for node in candidates
            if normalize_concept_name(node.label) == normalized_label
        ),
        None,
    )
    previous_evidence = (
        _parse_json_list(existing.source_evidence) if existing is not None else []
    )
    merged_evidence = sorted(
        {str(item) for item in previous_evidence + evidence if str(item)}
    )[:12]
    from berrybrain_api.graph_write_service import GraphWriteService

    node = GraphWriteService(session, autocommit=False).upsert_node(
        node_type=node_type,
        label=label,
        title=title,
        summary=summary,
        source=source,
        source_id=source_id,
        source_note_ids=source_note_ids,
        source_evidence=merged_evidence,
        confidence=None,
        created_by=created_by,
        model=model or "deterministic",
        status=status,
        source_quality="extracted",
        learning_value=node_type[:20],
        graph_metadata={"evidence": merged_evidence},
    )
    session.info.setdefault("graph_expansion_typed_node_ids", set()).add(node.id)
    return node


def _extract_topics_from_metadata(
    session: Session, metadata_by_note: dict[int, list[GeneratedMetadataRecord]]
) -> int:
    count = 0
    seen: set[tuple[int, str]] = set()
    note_titles = {
        note.id: normalize_concept_name(note.title)
        for note in session.execute(
            select(NoteRecord).where(NoteRecord.evidence_status != "draft")
        ).scalars()
    }
    notes = {
        note.id: note
        for note in session.execute(
            select(NoteRecord).where(NoteRecord.evidence_status != "draft")
        ).scalars()
    }
    for note_id, records in metadata_by_note.items():
        for record in records:
            if record.generation_type != "topics":
                continue
            content = _parse_json_object(record.content)
            if not isinstance(content, dict):
                continue
            for key in ("topics",):
                values = content.get(key)
                if not values:
                    continue
                if isinstance(values, str):
                    values = [v.strip() for v in values.split(",") if v.strip()]
                if not isinstance(values, list):
                    continue
                for topic_name in values:
                    if not isinstance(topic_name, dict):
                        continue
                    name = str(topic_name.get("name") or "")
                    evidence = str(
                        topic_name.get("evidence")
                        or topic_name.get("scope")
                        or topic_name.get("description")
                        or ""
                    ).strip()
                    note = notes.get(note_id)
                    evidence = (
                        _traceable_content_evidence(note.content, name, evidence)
                        if note is not None
                        else ""
                    )
                    normalized_name = normalize_concept_name(name)
                    if not _is_valid_topic_name(name, note_titles.get(note_id, "")):
                        continue
                    seen_key = (note_id, normalized_name)
                    if not name or not evidence or seen_key in seen:
                        continue
                    seen.add(seen_key)
                    node = _upsert_typed_node(
                        session,
                        "topic",
                        name,
                        name,
                        f"Topic detected in note metadata: {name}",
                        "metadata",
                        record.id,
                        [note_id],
                        [evidence],
                        "ai",
                        status="suggested",
                        model=record.model_used or "",
                    )
                    if node:
                        count += 1
    return count


def _extract_entities_from_metadata(
    session: Session, metadata_by_note: dict[int, list[GeneratedMetadataRecord]]
) -> int:
    count = 0
    seen: set[tuple[int, str]] = set()
    note_titles = {
        note.id: normalize_concept_name(note.title)
        for note in session.execute(
            select(NoteRecord).where(NoteRecord.evidence_status != "draft")
        ).scalars()
    }
    notes = {
        note.id: note
        for note in session.execute(
            select(NoteRecord).where(NoteRecord.evidence_status != "draft")
        ).scalars()
    }
    for note_id, records in metadata_by_note.items():
        for record in records:
            if record.generation_type != "entities":
                continue
            content = _parse_json_object(record.content)
            if not isinstance(content, dict):
                continue
            for key in ("entities",):
                values = content.get(key)
                if not values:
                    continue
                if isinstance(values, str):
                    values = [v.strip() for v in values.split(",") if v.strip()]
                if not isinstance(values, list):
                    continue
                for ent in values:
                    if not isinstance(ent, dict):
                        continue
                    name = str(ent.get("name") or "")
                    evidence = str(
                        ent.get("evidence") or ent.get("description") or ""
                    ).strip()
                    note = notes.get(note_id)
                    evidence = (
                        _traceable_content_evidence(note.content, name, evidence)
                        if note is not None
                        else ""
                    )
                    normalized_name = normalize_concept_name(name)
                    if normalized_name == note_titles.get(note_id):
                        continue
                    seen_key = (note_id, normalized_name)
                    if not name or not evidence or seen_key in seen:
                        continue
                    seen.add(seen_key)
                    node = _upsert_typed_node(
                        session,
                        "entity",
                        name,
                        name,
                        f"Entity detected in metadata: {name}",
                        "metadata",
                        record.id,
                        [note_id],
                        [evidence],
                        "ai",
                        status="suggested",
                        model=record.model_used or "",
                    )
                    if node:
                        count += 1
    return count


def _extract_context_from_metadata(
    session: Session, metadata_by_note: dict[int, list[GeneratedMetadataRecord]]
) -> int:
    count = 0
    seen: set[tuple[int, str]] = set()
    notes = {
        note.id: note
        for note in session.execute(
            select(NoteRecord).where(NoteRecord.evidence_status != "draft")
        ).scalars()
    }
    for note_id, records in metadata_by_note.items():
        for record in records:
            if record.generation_type != "context":
                continue
            content = _parse_json_object(record.content)
            if not isinstance(content, dict):
                continue
            for key in ("context",):
                val = content.get(key)
                if not val:
                    continue
                if isinstance(val, dict):
                    domain = val.get("domain", "")
                    evidence = str(val.get("evidence") or domain or "")
                    if domain:
                        val = domain
                else:
                    evidence = str(val)
                ctx_name = str(val).strip()
                note = notes.get(note_id)
                evidence = (
                    _traceable_content_evidence(note.content, ctx_name, evidence)
                    if note is not None
                    else ""
                )
                seen_key = (note_id, normalize_concept_name(ctx_name))
                if (
                    not _is_valid_context_name(ctx_name)
                    or not evidence
                    or seen_key in seen
                ):
                    continue
                seen.add(seen_key)
                node = _upsert_typed_node(
                    session,
                    "context",
                    ctx_name,
                    ctx_name,
                    f"Detected context: {ctx_name}",
                    "metadata",
                    record.id,
                    [note_id],
                    [evidence],
                    "ai",
                    status="suggested",
                    model=record.model_used or "",
                )
                if node:
                    count += 1
    return count


def _is_valid_context_name(name: str) -> bool:
    normalized = normalize_concept_name(name)
    if not normalized:
        return False
    generic = {
        "study",
        "studies",
        "unknown",
        "general",
        "not specified",
        "unspecified",
    }
    return normalized not in generic


def _extract_gaps_from_metadata(
    session: Session, metadata_by_note: dict[int, list[GeneratedMetadataRecord]]
) -> int:
    count = 0
    seen = set()
    for note_id, records in metadata_by_note.items():
        for record in records:
            content = _parse_json_object(record.content)
            if not isinstance(content, dict):
                continue
            for key in ("gaps", "missing", "questions", "unanswered"):
                values = content.get(key)
                if not values:
                    continue
                if isinstance(values, str):
                    values = [
                        {"name": v.strip()} for v in values.split("\n") if v.strip()
                    ]
                if not isinstance(values, list):
                    continue
                for gap in values:
                    name = (
                        str(gap.get("name", gap.get("question", gap)))
                        if isinstance(gap, dict)
                        else str(gap)
                    )
                    if not name or name in seen:
                        continue
                    seen.add(name)
                    desc = (
                        str(gap.get("description", gap.get("what_is_missing", "")))
                        if isinstance(gap, dict)
                        else name
                    )
                    node = _upsert_typed_node(
                        session,
                        "gap",
                        name,
                        name,
                        desc or f"Knowledge gap detected: {name}",
                        "metadata",
                        record.id,
                        [note_id],
                        [name],
                        "system",
                        status="suggested",
                        model=record.model_used or "",
                    )
                    if node:
                        count += 1
    return count


def _extract_sources_from_notes(session: Session, notes: list[NoteRecord]) -> int:
    count = 0
    seen = set()
    for note in notes:
        fm = _parse_json_object(note.frontmatter)
        if not isinstance(fm, dict):
            continue
        for key in ("source", "source_url", "references", "origin"):
            val = fm.get(key)
            if not val:
                continue
            if isinstance(val, list):
                for item in val:
                    name = (
                        str(item.get("name", item.get("title", item)))
                        if isinstance(item, dict)
                        else str(item)
                    )
                    if not name or name in seen:
                        continue
                    seen.add(name)
                    node = _upsert_typed_node(
                        session,
                        "source",
                        name,
                        name,
                        f"Source mentioned in frontmatter: {name}",
                        "frontmatter",
                        note.id,
                        [note.id],
                        [name],
                        "system",
                        status="suggested",
                    )
                    if node:
                        count += 1
            elif isinstance(val, str) and val.strip():
                if val.strip() in seen:
                    continue
                seen.add(val.strip())
                node = _upsert_typed_node(
                    session,
                    "source",
                    val.strip(),
                    val.strip(),
                    f"Source mentioned in frontmatter: {val.strip()}",
                    "frontmatter",
                    note.id,
                    [note.id],
                    [val.strip()],
                    "system",
                    status="suggested",
                )
                if node:
                    count += 1
    return count


def _extract_graph_node_type(node_type: str) -> str:
    mapping = {
        "PARSE_NOTE": "parse",
        "CLASSIFY_NOTE": "classify",
        "ASSIMILATE_NOTE": "assimilate",
        "EXTRACT_CONCEPTS": "concepts",
        "EXTRACT_CONTEXT": "context",
        "EXTRACT_ENTITIES": "entities",
        "DETECT_TOPICS": "topics",
        "GENERATE_NODE_SUMMARY": "summary",
        "GENERATE_INFERRED_CONNECTIONS": "connections",
        "GENERATE_GRAPH_INSIGHTS": "insights",
        "UPDATE_GRAPH_CLUSTERS": "clusters",
        "UPDATE_GRAPH_STATS": "stats",
        "EXPAND_KNOWLEDGE_GRAPH": "graph",
    }
    return mapping.get(node_type, node_type)


def _dump_json(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _parse_json_list(value: str) -> list[Any]:
    try:
        parsed = json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return []
    return parsed if isinstance(parsed, list) else []


def _parse_json_object(value: str) -> dict[str, Any]:
    try:
        parsed = json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return {}
    return parsed if isinstance(parsed, dict) else {}
