from __future__ import annotations

import hashlib
import json
from collections.abc import Iterable
from contextlib import suppress
from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from berrybrain_api.confidence import (
    ConfidenceSignal,
    estimate_confidence,
    node_confidence_applicable,
    persist_confidence,
)
from berrybrain_api.graph_contracts import (
    CONCEPTUAL_NODE_TYPES,
    SYMMETRIC_EDGE_TYPES,
    VALID_STATUSES,
    canonical_edge_type,
    canonical_node_type,
    normalize_graph_label,
    stored_node_types,
)
from berrybrain_api.graph_feedback import (
    FeedbackDecision,
    edge_artifact_key,
    edge_source_note_ids,
    node_artifact_key,
    node_source_note_ids,
    record_feedback,
    resolve_feedback,
)
from berrybrain_api.graph_ontology import (
    canonical_label,
    ontology_class,
    ontology_property,
    validate_edge_types,
    validate_node_name,
)
from berrybrain_api.models import (
    AutomationLogRecord,
    GraphEdgeRecord,
    GraphNodeRecord,
    SemanticClusterAssignmentRecord,
    SemanticProfileRecord,
)

# Writes one edge per note for each pair of concepts found together.
SHARED_CONTEXT_LINKER = "subagent:concept-linker"
_EDGE_CONTENT_FIELDS = (
    "label",
    "reason",
    "evidence",
    "source_note_ids",
    "confidence",
    "ontology_property",
    "semantic_status",
    "quality_gate_status",
    "status",
    "created_by",
    "created_by_model",
    "provider",
    "model",
    "prompt_version",
    "ai_notes",
)

AI_EVIDENCE_FIELDS = {
    "sourceNoteId",
    "targetNoteId",
    "sourceChunkId",
    "targetChunkId",
    "startLine",
    "endLine",
    "excerpt",
    "hash",
}


def _stored_node_types(canonical_types: set[str]) -> set[str]:
    return stored_node_types(canonical_types)


def has_traceable_ai_evidence(edge: GraphEdgeRecord) -> bool:
    if edge.created_by != "ai" or edge.status in {"ignored", "archived", "stale"}:
        return True
    evidence = _json_list(edge.evidence)
    metadata = {}
    with suppress(json.JSONDecodeError, TypeError):
        metadata = json.loads(edge.ai_notes or "{}")
    return bool(
        edge.provider
        and edge.model
        and edge.prompt_version
        and isinstance(metadata, dict)
        and metadata.get("pipeline_run_id")
        and any(
            isinstance(item, dict) and set(item) >= AI_EVIDENCE_FIELDS
            for item in evidence
        )
    )


def _json_list(raw: str | None) -> list[Any]:
    if not raw:
        return []
    try:
        value = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return []
    return value if isinstance(value, list) else []


def _json_dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def _unique_json_values(*raw_values: str) -> list[Any]:
    unique: dict[str, Any] = {}
    for raw in raw_values:
        for item in _json_list(raw):
            key = _json_dump(item) if isinstance(item, dict | list) else str(item)
            unique[key] = item
    return list(unique.values())


def _recalculate_node_confidence(
    node: GraphNodeRecord,
    session: Session | None = None,
    extra_signals: Iterable[ConfidenceSignal] = (),
) -> None:
    if not node_confidence_applicable(node.type):
        return
    signals = [
        ConfidenceSignal(1.0, f"source-note:{note_id}")
        for note_id in _json_list(node.source_note_ids)
    ]
    signals.extend(
        ConfidenceSignal(1.0, f"source-attachment:{attachment_id}")
        for attachment_id in _json_list(node.source_attachment_ids)
    )
    signals.extend(
        ConfidenceSignal(
            1.0,
            "node-evidence:"
            + hashlib.sha256(_json_dump(item).encode()).hexdigest()[:16],
        )
        for item in _json_list(node.source_evidence)
    )
    if session is not None:
        decision = resolve_feedback(
            session,
            artifact_kind="node",
            artifact_key=node_artifact_key(node.type, node.label),
            source_note_ids=node_source_note_ids(node),
        )
        if decision and decision.action in {"confirmed", "corrected"}:
            signals.append(
                ConfidenceSignal(1.0, f"human-feedback:{decision.record_id}")
            )
    signals.extend(extra_signals)
    persist_confidence(node, estimate_confidence(signals))


def _recalculate_edge_confidence(
    edge: GraphEdgeRecord,
    session: Session | None = None,
    extra_signals: Iterable[ConfidenceSignal] = (),
) -> None:
    signals = [
        ConfidenceSignal(
            1.0,
            "edge-evidence:"
            + hashlib.sha256(_json_dump(item).encode()).hexdigest()[:16],
        )
        for item in _json_list(edge.evidence)
    ]
    if session is not None:
        source = session.get(GraphNodeRecord, edge.source_node_id)
        target = session.get(GraphNodeRecord, edge.target_node_id)
        if source is not None and target is not None:
            decision = resolve_feedback(
                session,
                artifact_kind="edge",
                artifact_key=edge_artifact_key(source, target, edge.type),
                source_note_ids=edge_source_note_ids(edge),
            )
            if decision and decision.action in {"confirmed", "corrected"}:
                signals.append(
                    ConfidenceSignal(1.0, f"human-feedback:{decision.record_id}")
                )
    signals.extend(extra_signals)
    persist_confidence(edge, estimate_confidence(signals))


def recalculate_node_confidence(
    node: GraphNodeRecord,
    session: Session | None = None,
    *,
    preserve_observations: bool = False,
) -> None:
    """Refresh persisted confidence after graph provenance changes."""
    extra = []
    if preserve_observations:
        from berrybrain_api.confidence import stored_confidence_signals

        extra = stored_confidence_signals(node)
        if session is not None and node.semantic_state == "completed":
            from berrybrain_api.models import NodeEnrichmentVersionRecord
            from berrybrain_api.semantic_enrichment import source_fingerprint

            history = session.scalar(
                select(NodeEnrichmentVersionRecord).where(
                    NodeEnrichmentVersionRecord.node_id == node.id,
                    NodeEnrichmentVersionRecord.version
                    == node.semantic_profile_version,
                    NodeEnrichmentVersionRecord.source_fingerprint
                    == source_fingerprint(session, node),
                )
            )
            if history is not None:
                try:
                    profile = json.loads(history.analysis_json)
                    scores = profile.get("confidence", {})
                except (TypeError, ValueError, AttributeError):
                    scores = {}
                if isinstance(scores, dict):
                    extra.extend(
                        ConfidenceSignal(scores[key], source)
                        for key, source in (
                            ("concept_detection", "semantic:concept-detection"),
                            ("semantic_interpretation", "semantic:interpretation"),
                            ("evidence_coverage", "semantic:evidence-coverage"),
                        )
                        if key in scores
                    )
    _recalculate_node_confidence(node, session, extra)


def recalculate_edge_confidence(
    edge: GraphEdgeRecord,
    session: Session | None = None,
    *,
    preserve_observations: bool = False,
) -> None:
    """Refresh persisted confidence after graph provenance changes."""
    from berrybrain_api.confidence import stored_confidence_signals

    extra = stored_confidence_signals(edge) if preserve_observations else ()
    _recalculate_edge_confidence(edge, session, extra)


def _node_state(node: GraphNodeRecord) -> dict[str, Any]:
    return {
        "id": node.id,
        "type": node.type,
        "ontology_class": node.ontology_class,
        "canonical_label": node.canonical_label,
        "label": node.label,
        "title": node.title,
        "summary": node.summary,
        "ai_notes": node.ai_notes,
        "status": node.status,
        "semantic_status": node.semantic_status,
        "source": node.source,
        "source_id": node.source_id,
        "source_note_ids": node.source_note_ids,
        "source_attachment_ids": node.source_attachment_ids,
        "created_by": node.created_by,
        "created_by_model": node.created_by_model,
        "user_notes": node.user_notes,
        "ai_summary": node.ai_summary,
        "ai_context": node.ai_context,
        "source_evidence": node.source_evidence,
        "learning_value": node.learning_value,
        "source_quality": node.source_quality,
        "provider": node.provider,
        "model": node.model,
        "prompt_version": node.prompt_version,
        "validation_status": node.validation_status,
        "graph_metadata": node.graph_metadata,
        "confidence": node.confidence,
        "confidence_lower": node.confidence_lower,
        "confidence_upper": node.confidence_upper,
        "confidence_sample_size": node.confidence_sample_size,
        "confidence_method": node.confidence_method,
    }


def _edge_state(edge: GraphEdgeRecord) -> dict[str, Any]:
    return {
        "id": edge.id,
        "source_node_id": edge.source_node_id,
        "target_node_id": edge.target_node_id,
        "type": edge.type,
        "status": edge.status,
        "evidence": edge.evidence,
        "user_notes": edge.user_notes,
    }


def _edge_content(edge: GraphEdgeRecord) -> tuple[Any, ...]:
    return tuple(getattr(edge, name) for name in _EDGE_CONTENT_FIELDS)


class GraphWriteService:
    """Single mutation boundary for graph structure and user decisions."""

    def __init__(self, session: Session, autocommit: bool = True):
        self.session = session
        self.autocommit = autocommit

    def _persist(self, *records: Any) -> None:
        if self.autocommit:
            self.session.commit()
            for record in records:
                self.session.refresh(record)
        else:
            self.session.flush()

    def _record(
        self,
        action: str,
        target_type: str,
        target_id: int,
        description: str,
        before: dict[str, Any],
        after: dict[str, Any],
        reversible: bool = True,
    ) -> AutomationLogRecord:
        log = AutomationLogRecord(
            action_type=action,
            target_type=target_type,
            target_id=str(target_id),
            description=description,
            before_state=_json_dump(before),
            after_state=_json_dump(after),
            reversible=1 if reversible else 0,
        )
        self.session.add(log)
        return log

    def upsert_node(
        self,
        *,
        node_type: str,
        label: str,
        source: str = "system",
        source_id: int = 0,
        source_note_ids: list[int] | None = None,
        status: str = "suggested",
        confidence: float | None = None,
        created_by: str = "system",
        model: str = "",
        title: str = "",
        summary: str = "",
        ai_notes: str = "",
        source_attachment_ids: list[int] | None = None,
        source_evidence: list[Any] | str | None = None,
        ai_context: str = "",
        ai_summary: str = "",
        learning_value: str = "",
        source_quality: str = "",
        validation_status: str = "unvalidated",
        provider: str = "",
        prompt_version: str = "",
        graph_metadata: dict[str, Any] | str | None = None,
    ) -> GraphNodeRecord:
        canonical_type = canonical_node_type(node_type)
        feedback_source_ids = sorted(set(source_note_ids or []))
        feedback_decision = resolve_feedback(
            self.session,
            artifact_kind="node",
            artifact_key=node_artifact_key(canonical_type, label),
            source_note_ids=feedback_source_ids,
        )
        if feedback_decision and feedback_decision.action == "corrected":
            replacement_type = feedback_decision.replacement.get("type")
            replacement_label = feedback_decision.replacement.get("label")
            if replacement_type and replacement_label:
                canonical_type = canonical_node_type(str(replacement_type))
                label = str(replacement_label)
        normalized_label = normalize_graph_label(label)
        if not normalized_label:
            raise HTTPException(status_code=422, detail="Graph node label is required")
        if status not in VALID_STATUSES:
            raise HTTPException(
                status_code=422, detail=f"Unsupported graph status: {status}"
            )
        name_issues = validate_node_name(canonical_type, label)
        if name_issues:
            raise HTTPException(
                status_code=422,
                detail={"code": "invalid_graph_node_name", "issues": name_issues},
            )

        query = select(GraphNodeRecord).where(GraphNodeRecord.type == canonical_type)
        if source_id and canonical_type in {"note", "attachment", "insight"}:
            query = query.where(GraphNodeRecord.source_id == source_id)
            existing = self.session.execute(query).scalar_one_or_none()
        else:
            # The graph can contain thousands of derived nodes. Restrict the
            # candidate set in SQLite instead of materializing every node of
            # this type for every upsert. Blank keys cover legacy rows until
            # migration 22 backfills them; the original normalization remains
            # the final equality check for Unicode and historic aliases.
            canonical_key = canonical_label(label).casefold()
            candidates = self.session.execute(
                select(GraphNodeRecord)
                .where(
                    GraphNodeRecord.type.in_(_stored_node_types({canonical_type})),
                    GraphNodeRecord.canonical_label.in_((canonical_key, "")),
                )
                .order_by(GraphNodeRecord.id)
            ).scalars()
            existing = next(
                (
                    node
                    for node in candidates
                    if normalize_graph_label(node.label) == normalized_label
                ),
                None,
            )
        created = existing is None
        if created:
            existing = GraphNodeRecord(
                type=canonical_type,
                label=label.strip(),
                title=label.strip(),
                source=source,
                source_id=source_id,
                source_note_ids=_json_dump(sorted(set(source_note_ids or []))),
                status=status,
                confidence=0.0,
                created_by=created_by,
                created_by_model=model,
                semantic_status="active",
                ontology_class=ontology_class(canonical_type),
                canonical_label=canonical_label(label).casefold(),
            )
            self.session.add(existing)
            self.session.flush()
            if created_by == "ai":
                from berrybrain_api.job_contracts import (
                    artifact_version,
                    judge_artifact_payload,
                )
                from berrybrain_api.jobs import enqueue_job

                enqueue_job(
                    self.session,
                    "JUDGE_ARTIFACT",
                    judge_artifact_payload(
                        self.session,
                        "node",
                        existing.id,
                        artifact_version(existing.updated_at),
                    ),
                    priority=20,
                )
            self._record(
                "GRAPH_NODE_CREATED",
                "graph_node",
                existing.id,
                f'Graph node created: "{existing.label}"',
                {},
                _node_state(existing),
                reversible=False,
            )
        assert existing is not None
        before = {} if created else _node_state(existing)
        became_ai_generated = (
            not created and existing.created_by != "ai" and created_by == "ai"
        )
        if not created:
            combined_ids = {
                int(value)
                for value in _json_list(existing.source_note_ids)
                + (source_note_ids or [])
                if str(value).isdigit()
            }
            existing.source_note_ids = _json_dump(sorted(combined_ids))
            existing.type = canonical_type
            existing.created_by = created_by or existing.created_by
            existing.created_by_model = model or existing.created_by_model
        existing.label = label.strip()
        existing.canonical_label = canonical_label(label).casefold()
        existing.ontology_class = ontology_class(canonical_type)
        if created or existing.semantic_status != "quarantined":
            existing.semantic_status = "active"
        existing.title = title.strip() or existing.title or label.strip()
        existing.summary = summary or existing.summary
        existing.ai_notes = ai_notes or existing.ai_notes
        existing.source = source or existing.source
        if created or canonical_type in {"note", "attachment", "insight"}:
            existing.source_id = source_id or existing.source_id
        existing.source_attachment_ids = _json_dump(
            sorted(
                set(source_attachment_ids or _json_list(existing.source_attachment_ids))
            )
        )
        if source_evidence is not None:
            existing.source_evidence = (
                source_evidence
                if isinstance(source_evidence, str)
                else _json_dump(source_evidence)
            )
        existing.ai_context = ai_context or existing.ai_context
        existing.ai_summary = ai_summary or existing.ai_summary
        existing.learning_value = learning_value or existing.learning_value
        existing.source_quality = source_quality or existing.source_quality
        existing.validation_status = validation_status or existing.validation_status
        existing.provider = provider or existing.provider
        existing.model = model or existing.model
        existing.prompt_version = prompt_version or existing.prompt_version
        if feedback_decision and feedback_decision.suppresses and created_by != "user":
            existing.status = "ignored"
            existing.semantic_status = "quarantined"
            existing.quality_gate_status = "rejected"
            metadata_value = {}
            with suppress(json.JSONDecodeError, TypeError):
                metadata_value = json.loads(existing.graph_metadata or "{}")
            if not isinstance(metadata_value, dict):
                metadata_value = {}
            metadata_value["feedbackSuppressionId"] = feedback_decision.record_id
            existing.graph_metadata = _json_dump(metadata_value)
        confidence_signals = [
            ConfidenceSignal(1.0, f"source-note:{note_id}")
            for note_id in _json_list(existing.source_note_ids)
        ]
        confidence_signals.extend(
            ConfidenceSignal(1.0, f"source-attachment:{attachment_id}")
            for attachment_id in _json_list(existing.source_attachment_ids)
        )
        confidence_signals.extend(
            ConfidenceSignal(
                1.0,
                "node-evidence:"
                + hashlib.sha256(_json_dump(item).encode()).hexdigest()[:16],
            )
            for item in _json_list(existing.source_evidence)
        )
        if confidence is not None:
            source_key = (
                ":".join(
                    part
                    for part in (provider, model, prompt_version, created_by)
                    if part
                )
                or f"{source}:{source_id}"
            )
            confidence_signals.append(
                ConfidenceSignal(float(confidence), f"model:{source_key}")
            )
        if feedback_decision and feedback_decision.action in {
            "confirmed",
            "corrected",
        }:
            confidence_signals.append(
                ConfidenceSignal(1.0, f"human-feedback:{feedback_decision.record_id}")
            )
        persist_confidence(existing, estimate_confidence(confidence_signals))
        if graph_metadata is not None:
            incoming_metadata: Any = graph_metadata
            if isinstance(graph_metadata, str):
                incoming_metadata = {}
                with suppress(json.JSONDecodeError, TypeError):
                    incoming_metadata = json.loads(graph_metadata)
            current_metadata = {}
            with suppress(json.JSONDecodeError, TypeError):
                current_metadata = json.loads(existing.graph_metadata or "{}")
            if not isinstance(current_metadata, dict):
                current_metadata = {}
            if isinstance(incoming_metadata, dict):
                current_metadata.update(incoming_metadata)
            existing.graph_metadata = _json_dump(current_metadata)
        after = _node_state(existing)
        state_changed = created or before != after
        if state_changed:
            existing.updated_at = datetime.now(UTC)
        if became_ai_generated:
            from berrybrain_api.job_contracts import (
                artifact_version,
                judge_artifact_payload,
            )
            from berrybrain_api.jobs import enqueue_job

            enqueue_job(
                self.session,
                "JUDGE_ARTIFACT",
                judge_artifact_payload(
                    self.session,
                    "node",
                    existing.id,
                    artifact_version(existing.updated_at),
                ),
                priority=20,
            )
        if not created and state_changed:
            self._record(
                "GRAPH_NODE_UPSERTED",
                "graph_node",
                existing.id,
                f'Graph node updated: "{existing.label}"',
                before,
                after,
                reversible=False,
            )
        self._persist(existing)
        return existing

    def upsert_edge(
        self,
        *,
        source_node_id: int,
        target_node_id: int,
        edge_type: str,
        reason: str,
        evidence: list[dict[str, Any] | str],
        confidence: float | None = None,
        source_note_ids: list[int] | None = None,
        created_by: str = "system",
        provider: str = "",
        model: str = "",
        prompt_version: str = "",
        pipeline_run_id: str = "",
        status: str = "suggested",
        label: str = "",
        replace_evidence: bool = False,
    ) -> GraphEdgeRecord:
        canonical_type = canonical_edge_type(edge_type)
        if source_node_id == target_node_id:
            raise HTTPException(
                status_code=422, detail="Self-referential graph edges are not allowed"
            )
        if status not in VALID_STATUSES:
            raise HTTPException(
                status_code=422, detail=f"Unsupported graph status: {status}"
            )
        if not reason.strip() or not evidence:
            raise HTTPException(
                status_code=422, detail="Graph edges require reason and evidence"
            )
        source_node = self.session.get(GraphNodeRecord, source_node_id)
        target_node = self.session.get(GraphNodeRecord, target_node_id)
        if source_node is None or target_node is None:
            raise HTTPException(
                status_code=404, detail="Graph edge endpoint node not found"
            )
        ontology_issues = validate_edge_types(
            canonical_type,
            canonical_node_type(source_node.type),
            canonical_node_type(target_node.type),
        )
        if ontology_issues:
            raise HTTPException(
                status_code=422,
                detail={"code": "invalid_graph_edge", "issues": ontology_issues},
            )
        if created_by == "ai":
            self._validate_ai_evidence(
                evidence,
                source_note_ids or [],
                provider,
                model,
                prompt_version,
                pipeline_run_id,
            )
        if canonical_type in SYMMETRIC_EDGE_TYPES and source_node_id > target_node_id:
            source_node_id, target_node_id = target_node_id, source_node_id

        source_node = self.session.get(GraphNodeRecord, source_node_id)
        target_node = self.session.get(GraphNodeRecord, target_node_id)
        assert source_node is not None and target_node is not None
        supporting_ids = sorted(set(source_note_ids or []))
        canonical_type, feedback_decision = self._decided_edge_type(
            source_node, target_node, canonical_type, supporting_ids
        )

        existing_edge = self.session.execute(
            select(GraphEdgeRecord).where(
                GraphEdgeRecord.source_node_id == source_node_id,
                GraphEdgeRecord.target_node_id == target_node_id,
                GraphEdgeRecord.type == canonical_type,
            )
        ).scalar_one_or_none()
        if (
            existing_edge is not None
            and created_by == SHARED_CONTEXT_LINKER
            and existing_edge.created_by == SHARED_CONTEXT_LINKER
        ):
            # Each call brings one more note that mentions both concepts.
            known_ids = set(edge_source_note_ids(existing_edge))
            if set(supporting_ids) <= known_ids:
                reason = existing_edge.reason or reason
                evidence = _json_list(existing_edge.evidence) or evidence
                replace_evidence = True
            supporting_ids = sorted(known_ids | set(supporting_ids))
            canonical_type, feedback_decision = self._decided_edge_type(
                source_node, target_node, canonical_type, supporting_ids
            )
        if existing_edge is None:
            edge = GraphEdgeRecord(
                source_node_id=source_node_id,
                target_node_id=target_node_id,
                type=canonical_type,
            )
            self.session.add(edge)
            self.session.flush()
            created = True
        else:
            edge = existing_edge
            created = False
        before = _edge_state(edge)
        previous_content = None if created else _edge_content(edge)
        previous_confidence_at = edge.confidence_updated_at
        merged_evidence = (
            evidence if replace_evidence else _json_list(edge.evidence) + evidence
        )
        unique_evidence = {
            _json_dump(item) if isinstance(item, dict) else str(item): item
            for item in merged_evidence
        }
        edge.label = label or edge.label or canonical_type.replace("_", " ")
        edge.reason = reason.strip()
        edge.evidence = _json_dump(list(unique_evidence.values()))
        edge.source_note_ids = _json_dump(supporting_ids)
        confidence_signals = [
            ConfidenceSignal(
                1.0,
                "edge-evidence:"
                + hashlib.sha256(_json_dump(item).encode()).hexdigest()[:16],
            )
            for item in unique_evidence.values()
        ]
        if confidence is not None:
            signal_source = (
                ":".join(
                    part
                    for part in (provider, model, prompt_version, created_by)
                    if part
                )
                or "unspecified-model"
            )
            confidence_signals.append(
                ConfidenceSignal(float(confidence), f"model:{signal_source}")
            )
        if feedback_decision and feedback_decision.action in {
            "confirmed",
            "corrected",
        }:
            confidence_signals.append(
                ConfidenceSignal(1.0, f"human-feedback:{feedback_decision.record_id}")
            )
        persist_confidence(edge, estimate_confidence(confidence_signals))
        edge.ontology_property = ontology_property(canonical_type)
        suppressed = (
            bool(
                feedback_decision
                and feedback_decision.suppresses
                and created_by != "user"
            )
            or source_node.semantic_status != "active"
            or target_node.semantic_status != "active"
        )
        edge.semantic_status = "quarantined" if suppressed else "active"
        edge.created_by = created_by
        edge.created_by_model = model
        edge.provider = provider
        edge.model = model
        edge.prompt_version = prompt_version
        if (
            status == "suggested"
            and feedback_decision
            and feedback_decision.action == "confirmed"
        ):
            # Deriving the edge again must not undo what the user confirmed.
            status = "confirmed"
        edge.status = "ignored" if suppressed else status
        if suppressed:
            edge.quality_gate_status = "rejected"
        metadata = {"pipeline_run_id": pipeline_run_id} if pipeline_run_id else {}
        edge.ai_notes = _json_dump(metadata) if metadata else edge.ai_notes
        if previous_content is not None and previous_content == _edge_content(edge):
            # Same edge as before: not an update, so nothing to log or review.
            edge.confidence_updated_at = previous_confidence_at
            return edge
        edge.updated_at = datetime.now(UTC)
        if created and created_by == "ai":
            from berrybrain_api.job_contracts import (
                artifact_version,
                judge_artifact_payload,
            )
            from berrybrain_api.jobs import enqueue_job

            enqueue_job(
                self.session,
                "JUDGE_ARTIFACT",
                judge_artifact_payload(
                    self.session,
                    "edge",
                    edge.id,
                    artifact_version(edge.updated_at),
                ),
                priority=20,
            )
        self._record(
            "GRAPH_EDGE_UPSERTED",
            "graph_edge",
            edge.id,
            f"Graph edge written: {edge.label}",
            before,
            _edge_state(edge),
            reversible=False,
        )
        self._persist(edge)
        return edge

    def _decided_edge_type(
        self,
        source: GraphNodeRecord,
        target: GraphNodeRecord,
        edge_type: str,
        source_note_ids: list[int],
    ) -> tuple[str, FeedbackDecision | None]:
        """Follow the type the user gave to this edge, newest correction last."""
        decision = resolve_feedback(
            self.session,
            artifact_kind="edge",
            artifact_key=edge_artifact_key(source, target, edge_type),
            source_note_ids=source_note_ids,
        )
        while decision is not None and decision.action == "corrected":
            corrected = str(decision.replacement.get("type") or "")
            if not corrected or canonical_edge_type(corrected) == edge_type:
                break
            following = resolve_feedback(
                self.session,
                artifact_kind="edge",
                artifact_key=edge_artifact_key(source, target, corrected),
                source_note_ids=source_note_ids,
            )
            edge_type = canonical_edge_type(corrected)
            if following is None or following.record_id < decision.record_id:
                break
            decision = following
        return edge_type, decision

    def set_node_status(
        self, node_id: int, status: str, *, user_decision: bool = False
    ) -> GraphNodeRecord:
        node = self.session.get(GraphNodeRecord, node_id)
        if node is None:
            raise HTTPException(status_code=404, detail="Graph node not found")
        if status not in VALID_STATUSES:
            raise HTTPException(
                status_code=422, detail=f"Unsupported graph status: {status}"
            )
        before = _node_state(node)
        node.status = status
        feedback = None
        if user_decision:
            action = {
                "confirmed": "confirmed",
                "ignored": "ignored",
                "suggested": "restored",
            }.get(status)
            if action:
                feedback = record_feedback(
                    self.session,
                    artifact_kind="node",
                    artifact_key=node_artifact_key(node.type, node.label),
                    source_note_ids=node_source_note_ids(node),
                    action=action,
                    original_payload=before,
                    replacement_payload=_node_state(node),
                )
                node.semantic_status = (
                    "quarantined" if status == "ignored" else "active"
                )
                _recalculate_node_confidence(
                    node,
                    self.session,
                    (ConfidenceSignal(1.0, f"human-feedback:{feedback.id}"),),
                )
        node.updated_at = datetime.now(UTC)
        log = self._record(
            "GRAPH_NODE_STATUS_CHANGED",
            "graph_node",
            node.id,
            f'Graph node status changed to {status}: "{node.label}"',
            before,
            _node_state(node),
        )
        self._persist(node)
        node.mutation_log_id = log.id  # type: ignore[attr-defined]
        return node

    def set_edge_status(
        self, edge_id: int, status: str, *, user_decision: bool = False
    ) -> GraphEdgeRecord:
        edge = self.session.get(GraphEdgeRecord, edge_id)
        if edge is None:
            raise HTTPException(status_code=404, detail="Graph edge not found")
        if status not in VALID_STATUSES:
            raise HTTPException(
                status_code=422, detail=f"Unsupported graph status: {status}"
            )
        before = _edge_state(edge)
        edge.status = status
        if user_decision:
            source = self.session.get(GraphNodeRecord, edge.source_node_id)
            target = self.session.get(GraphNodeRecord, edge.target_node_id)
            if source is None or target is None:
                raise HTTPException(
                    status_code=409, detail="Graph edge endpoint node not found"
                )
            action = {
                "confirmed": "confirmed",
                "ignored": "ignored",
                "suggested": "restored",
            }.get(status)
            if action:
                record_feedback(
                    self.session,
                    artifact_kind="edge",
                    artifact_key=edge_artifact_key(source, target, edge.type),
                    source_note_ids=edge_source_note_ids(edge),
                    action=action,
                    original_payload=before,
                    replacement_payload=_edge_state(edge),
                )
                edge.semantic_status = (
                    "quarantined" if status == "ignored" else "active"
                )
                _recalculate_edge_confidence(edge, self.session)
        edge.updated_at = datetime.now(UTC)
        log = self._record(
            "GRAPH_EDGE_STATUS_CHANGED",
            "graph_edge",
            edge.id,
            f"Graph edge status changed to {status}: {edge.label or edge.type}",
            before,
            _edge_state(edge),
        )
        self._persist(edge)
        edge.mutation_log_id = log.id  # type: ignore[attr-defined]
        return edge

    def set_node_user_notes(self, node_id: int, notes: str) -> GraphNodeRecord:
        node = self.session.get(GraphNodeRecord, node_id)
        if node is None:
            raise HTTPException(status_code=404, detail="Graph node not found")
        before = _node_state(node)
        node.user_notes = notes
        node.updated_at = datetime.now(UTC)
        from berrybrain_api.learning import record_learning_event

        record_learning_event(
            self.session,
            event_type="graph.node.annotated",
            target_type="graph_node",
            target_key=node_artifact_key(node.type, node.label),
            action="annotated",
            source_note_ids=node_source_note_ids(node),
            before_state={"userNotes": before.get("user_notes", "")},
            after_state={"userNotes": notes},
            actor_type="user",
            origin="graph",
        )
        self._record(
            "GRAPH_NODE_NOTES_CHANGED",
            "graph_node",
            node.id,
            f'User notes updated for graph node "{node.label}"',
            before,
            _node_state(node),
        )
        self._persist(node)
        return node

    def update_node_fields(
        self,
        node_id: int,
        *,
        node_type: str | None = None,
        label: str | None = None,
        title: str | None = None,
        summary: str | None = None,
        source: str | None = None,
        status: str | None = None,
        user_decision: bool = False,
    ) -> GraphNodeRecord:
        node = self.session.get(GraphNodeRecord, node_id)
        if node is None:
            raise HTTPException(status_code=404, detail="Graph node not found")
        if status is not None and status not in VALID_STATUSES:
            raise HTTPException(
                status_code=422, detail=f"Unsupported graph status: {status}"
            )
        before = _node_state(node)
        previous_key = node_artifact_key(node.type, node.label)
        previous_source_note_ids = node_source_note_ids(node)
        next_type = (
            canonical_node_type(node_type)
            if node_type is not None
            else canonical_node_type(node.type)
        )
        next_label = label.strip() if label is not None else node.label
        issues = validate_node_name(next_type, next_label)
        if (
            label is not None
            and label.strip() != node.label
            and next_type in CONCEPTUAL_NODE_TYPES
        ):
            context = " ".join(
                (node.summary, node.ai_summary, node.ai_context, node.source_evidence)
            ).casefold()
            label_terms = {
                term
                for term in normalize_graph_label(next_label).split()
                if len(term) > 2
            }
            if label_terms and not any(term in context for term in label_terms):
                issues.append(
                    "Edited name is not supported by this node's current evidence or context."
                )
        if issues:
            raise HTTPException(
                status_code=422,
                detail={"code": "node_edit_context_mismatch", "issues": issues},
            )
        node.type = next_type
        node.label = next_label[:255]
        node.canonical_label = canonical_label(next_label).casefold()
        node.ontology_class = ontology_class(next_type)
        if title is not None:
            node.title = title.strip()[:255]
        if summary is not None:
            node.summary = summary.strip()
        if source is not None:
            node.source = source.strip()[:255]
        if status is not None:
            node.status = status
        node.semantic_state = "pending"
        feedback = None
        if user_decision:
            current_key = node_artifact_key(node.type, node.label)
            action = "corrected" if current_key != previous_key else "confirmed"
            feedback = record_feedback(
                self.session,
                artifact_kind="node",
                artifact_key=previous_key,
                source_note_ids=previous_source_note_ids,
                action=action,
                original_payload=before,
                replacement_payload=_node_state(node),
            )
        if feedback is None and node_confidence_applicable(node.type):
            persist_confidence(node, estimate_confidence([]))
        elif feedback is not None:
            _recalculate_node_confidence(
                node,
                self.session,
                (ConfidenceSignal(1.0, f"human-feedback:{feedback.id}"),),
            )
        node.updated_at = datetime.now(UTC)
        log = self._record(
            "GRAPH_NODE_FIELDS_CHANGED",
            "graph_node",
            node.id,
            f'Graph node edited: "{node.label}"',
            before,
            _node_state(node),
        )
        self._persist(node)
        node.mutation_log_id = log.id  # type: ignore[attr-defined]
        return node

    def set_edge_user_notes(self, edge_id: int, notes: str) -> GraphEdgeRecord:
        edge = self.session.get(GraphEdgeRecord, edge_id)
        if edge is None:
            raise HTTPException(status_code=404, detail="Graph edge not found")
        before = _edge_state(edge)
        edge.user_notes = notes
        edge.updated_at = datetime.now(UTC)
        from berrybrain_api.learning import record_learning_event

        record_learning_event(
            self.session,
            event_type="graph.edge.annotated",
            target_type="graph_edge",
            target_key=f"edge:{edge.id}",
            action="annotated",
            source_note_ids=edge_source_note_ids(edge),
            before_state={"userNotes": before.get("user_notes", "")},
            after_state={"userNotes": notes},
            actor_type="user",
            origin="graph",
        )
        self._record(
            "GRAPH_EDGE_NOTES_CHANGED",
            "graph_edge",
            edge.id,
            "User notes updated for graph edge",
            before,
            _edge_state(edge),
        )
        self._persist(edge)
        return edge

    def update_node_enrichment(
        self, node_id: int, values: dict[str, Any]
    ) -> GraphNodeRecord:
        node = self.session.get(GraphNodeRecord, node_id)
        if node is None:
            raise HTTPException(status_code=404, detail="Graph node not found")
        allowed = {
            "ai_summary",
            "ai_context",
            "source_evidence",
            "learning_value",
            "source_quality",
            "provider",
            "model",
            "prompt_version",
        }
        changes = {
            key: value
            for key, value in values.items()
            if key in allowed and value is not None and str(value).strip()
        }
        if not changes:
            raise HTTPException(
                status_code=422, detail="Enrichment has no semantic content"
            )
        before = _node_state(node)
        for key, value in changes.items():
            setattr(node, key, value)
        if before == _node_state(node):
            return node
        node.generated_at = datetime.now(UTC)
        node.updated_at = datetime.now(UTC)
        self._record(
            "GRAPH_NODE_ENRICHED",
            "graph_node",
            node.id,
            f'Graph node enriched: "{node.label}"',
            before,
            _node_state(node),
        )
        self._persist(node)
        return node

    def delete_node(
        self, node_id: int, *, user_decision: bool = False
    ) -> GraphNodeRecord:
        node = self.session.get(GraphNodeRecord, node_id)
        if node is None:
            raise HTTPException(status_code=404, detail="Graph node not found")
        if node.type == "note":
            raise HTTPException(
                status_code=409,
                detail="Vault note nodes cannot be deleted from the graph",
            )
        before = _node_state(node)
        if user_decision:
            record_feedback(
                self.session,
                artifact_kind="node",
                artifact_key=node_artifact_key(node.type, node.label),
                source_note_ids=node_source_note_ids(node),
                action="deleted",
                original_payload=before,
            )
        edges = list(
            self.session.execute(
                select(GraphEdgeRecord).where(
                    (GraphEdgeRecord.source_node_id == node.id)
                    | (GraphEdgeRecord.target_node_id == node.id)
                )
            ).scalars()
        )
        edge_states = [_edge_state(edge) for edge in edges]
        for edge in edges:
            self.session.delete(edge)
        for assignment in self.session.execute(
            select(SemanticClusterAssignmentRecord).where(
                SemanticClusterAssignmentRecord.node_id == node.id
            )
        ).scalars():
            self.session.delete(assignment)
        for profile in self.session.execute(
            select(SemanticProfileRecord).where(
                SemanticProfileRecord.node_id == node.id
            )
        ).scalars():
            self.session.delete(profile)
        self.session.delete(node)
        self._record(
            "GRAPH_NODE_DELETED",
            "graph_node",
            node.id,
            f'Graph node deleted: "{node.label}"',
            {**before, "edges": edge_states},
            {"deleted": True},
            reversible=False,
        )
        self._persist()
        return node

    def delete_edge(
        self,
        edge_id: int,
        *,
        reason: str = "Graph edge removed",
        user_decision: bool = False,
    ) -> bool:
        edge = self.session.get(GraphEdgeRecord, edge_id)
        if edge is None:
            return False
        before = _edge_state(edge)
        if user_decision:
            source = self.session.get(GraphNodeRecord, edge.source_node_id)
            target = self.session.get(GraphNodeRecord, edge.target_node_id)
            if source is not None and target is not None:
                record_feedback(
                    self.session,
                    artifact_kind="edge",
                    artifact_key=edge_artifact_key(source, target, edge.type),
                    source_note_ids=edge_source_note_ids(edge),
                    action="deleted",
                    original_payload=before,
                )
        self.session.delete(edge)
        self._record(
            "GRAPH_EDGE_DELETED",
            "graph_edge",
            edge.id,
            reason,
            before,
            {"deleted": True},
            reversible=False,
        )
        self._persist()
        return True

    def deduplicate_edges(self) -> int:
        """Canonicalize and collapse duplicate edges during graph maintenance."""
        edges = list(self.session.execute(select(GraphEdgeRecord)).scalars())
        seen: dict[tuple[int, int, str], GraphEdgeRecord] = {}
        deleted = 0
        for edge in edges:
            try:
                edge.type = canonical_edge_type(edge.type)
            except HTTPException:
                edge.type = "semantic_relation"
            if (
                edge.type in SYMMETRIC_EDGE_TYPES
                and edge.source_node_id > edge.target_node_id
            ):
                edge.source_node_id, edge.target_node_id = (
                    edge.target_node_id,
                    edge.source_node_id,
                )
            if edge.source_node_id == edge.target_node_id:
                self.session.delete(edge)
                deleted += 1
                continue
            key = (edge.source_node_id, edge.target_node_id, edge.type)
            existing = seen.get(key)
            if existing is None:
                seen[key] = edge
                continue
            before = _edge_state(existing)
            evidence = _json_list(existing.evidence) + _json_list(edge.evidence)
            unique_evidence = {
                _json_dump(item) if isinstance(item, dict) else str(item): item
                for item in evidence
            }
            existing.evidence = _json_dump(list(unique_evidence.values()))
            existing.source_note_ids = _json_dump(
                sorted(
                    {
                        int(value)
                        for value in _json_list(existing.source_note_ids)
                        + _json_list(edge.source_note_ids)
                        if str(value).isdigit()
                    }
                )
            )
            _recalculate_edge_confidence(existing)
            if not existing.reason and edge.reason:
                existing.reason = edge.reason
            if edge.status == "confirmed":
                existing.status = "confirmed"
            self.session.delete(edge)
            self._record(
                "GRAPH_EDGE_DEDUPLICATED",
                "graph_edge",
                existing.id,
                "Duplicate graph edge consolidated",
                before,
                _edge_state(existing),
                reversible=False,
            )
            deleted += 1
        if deleted:
            self._persist(*seen.values())
        return deleted

    def deduplicate_nodes(self) -> int:
        """Collapse duplicate persisted nodes and rewire their neighborhoods."""
        nodes = list(self.session.execute(select(GraphNodeRecord)).scalars())
        by_key: dict[tuple[str, str], list[GraphNodeRecord]] = {}
        for node in nodes:
            try:
                node_type = canonical_node_type(node.type)
            except HTTPException:
                node_type = node.type
            if node_type == "insight":
                continue
            identity = (
                f"source:{node.source_id}"
                if node_type == "note" and node.source_id
                else normalize_graph_label(node.label)
            )
            if identity:
                by_key.setdefault((node_type, identity), []).append(node)

        merged = 0
        for group in by_key.values():
            if len(group) < 2:
                continue
            group.sort(key=lambda item: item.confidence or 0.0, reverse=True)
            survivor = group[0]
            survivor.type = canonical_node_type(survivor.type)
            for victim in group[1:]:
                before = {
                    "survivor": _node_state(survivor),
                    "victim": _node_state(victim),
                }
                edges = list(
                    self.session.execute(
                        select(GraphEdgeRecord).where(
                            (GraphEdgeRecord.source_node_id == victim.id)
                            | (GraphEdgeRecord.target_node_id == victim.id)
                        )
                    ).scalars()
                )
                for edge in edges:
                    if edge.source_node_id == victim.id:
                        edge.source_node_id = survivor.id
                    if edge.target_node_id == victim.id:
                        edge.target_node_id = survivor.id
                survivor.source_note_ids = _json_dump(
                    sorted(
                        {
                            int(value)
                            for value in _json_list(survivor.source_note_ids)
                            + _json_list(victim.source_note_ids)
                            if str(value).isdigit()
                        }
                    )
                )
                survivor.source_attachment_ids = _json_dump(
                    _unique_json_values(
                        survivor.source_attachment_ids,
                        victim.source_attachment_ids,
                    )
                )
                survivor.source_evidence = _json_dump(
                    _unique_json_values(
                        survivor.source_evidence,
                        victim.source_evidence,
                    )
                )
                _recalculate_node_confidence(survivor)
                self.session.delete(victim)
                self._record(
                    "GRAPH_NODE_DEDUPLICATED",
                    "graph_node",
                    survivor.id,
                    f'Duplicate graph node consolidated: "{victim.label}"',
                    before,
                    _node_state(survivor),
                    reversible=False,
                )
                merged += 1
        if merged:
            self.session.flush()
            self.deduplicate_edges()
            self._persist()
        return merged

    def update_edge_type(self, edge_id: int, edge_type: str) -> GraphEdgeRecord:
        edge = self.session.get(GraphEdgeRecord, edge_id)
        if edge is None:
            raise HTTPException(status_code=404, detail="Graph edge not found")
        canonical_type = canonical_edge_type(edge_type)
        source = self.session.get(GraphNodeRecord, edge.source_node_id)
        target = self.session.get(GraphNodeRecord, edge.target_node_id)
        if source is None or target is None:
            raise HTTPException(
                status_code=404, detail="Graph edge endpoint node not found"
            )
        issues = validate_edge_types(
            canonical_type,
            canonical_node_type(source.type),
            canonical_node_type(target.type),
        )
        if issues:
            raise HTTPException(
                status_code=422,
                detail={"code": "invalid_graph_edge", "issues": issues},
            )
        duplicate = self.session.execute(
            select(GraphEdgeRecord).where(
                GraphEdgeRecord.id != edge.id,
                GraphEdgeRecord.source_node_id == edge.source_node_id,
                GraphEdgeRecord.target_node_id == edge.target_node_id,
                GraphEdgeRecord.type == canonical_type,
                GraphEdgeRecord.status != "archived",
            )
        ).scalar_one_or_none()
        if duplicate is not None:
            raise HTTPException(
                status_code=409,
                detail="Changing this type would create a duplicate graph edge",
            )
        before = _edge_state(edge)
        previous_key = edge_artifact_key(source, target, edge.type)
        edge.type = canonical_type
        edge.ontology_property = ontology_property(canonical_type)
        edge.quality_gate_status = "pending"
        edge.quality_score = 0.0
        edge.semantic_status = "active"
        edge.updated_at = datetime.now(UTC)
        record_feedback(
            self.session,
            artifact_kind="edge",
            artifact_key=previous_key,
            source_note_ids=edge_source_note_ids(edge),
            action="corrected",
            original_payload=before,
            replacement_payload=_edge_state(edge),
        )
        self._record(
            "GRAPH_EDGE_TYPE_CHANGED",
            "graph_edge",
            edge.id,
            f"Graph edge type changed to {edge.type}",
            before,
            _edge_state(edge),
        )
        self._persist(edge)
        return edge

    def merge_nodes(
        self, survivor_id: int, merged_node_id: int
    ) -> tuple[GraphNodeRecord, AutomationLogRecord]:
        if survivor_id == merged_node_id:
            raise HTTPException(
                status_code=422, detail="A graph node cannot merge into itself"
            )
        survivor = self.session.get(GraphNodeRecord, survivor_id)
        merged = self.session.get(GraphNodeRecord, merged_node_id)
        if survivor is None or merged is None:
            raise HTTPException(status_code=404, detail="Graph node not found")
        if survivor.type == "note" or merged.type == "note":
            raise HTTPException(
                status_code=409,
                detail="Vault note nodes cannot be merged; connect the notes instead",
            )
        if canonical_node_type(survivor.type) != canonical_node_type(merged.type):
            raise HTTPException(
                status_code=409, detail="Only nodes of the same type can merge"
            )

        affected_edges = list(
            self.session.execute(
                select(GraphEdgeRecord).where(
                    (GraphEdgeRecord.source_node_id == merged.id)
                    | (GraphEdgeRecord.target_node_id == merged.id)
                )
            ).scalars()
        )
        before: dict[str, Any] = {
            "survivor": _node_state(survivor),
            "merged": _node_state(merged),
            "edges": [_edge_state(edge) for edge in affected_edges],
        }
        source_ids = {
            int(value)
            for value in _json_list(survivor.source_note_ids)
            + _json_list(merged.source_note_ids)
            if str(value).isdigit()
        }
        survivor.source_note_ids = _json_dump(sorted(source_ids))
        survivor.source_attachment_ids = _json_dump(
            _unique_json_values(
                survivor.source_attachment_ids,
                merged.source_attachment_ids,
            )
        )
        survivor.source_evidence = _json_dump(
            _unique_json_values(survivor.source_evidence, merged.source_evidence)
        )
        _recalculate_node_confidence(survivor)
        survivor.updated_at = datetime.now(UTC)
        merged.status = "archived"
        merged.updated_at = datetime.now(UTC)

        for edge in affected_edges:
            if edge.source_node_id == merged.id:
                edge.source_node_id = survivor.id
            if edge.target_node_id == merged.id:
                edge.target_node_id = survivor.id
            edge.updated_at = datetime.now(UTC)
            if edge.source_node_id == edge.target_node_id:
                edge.status = "archived"
                continue
            duplicate = self.session.execute(
                select(GraphEdgeRecord).where(
                    GraphEdgeRecord.id != edge.id,
                    GraphEdgeRecord.source_node_id == edge.source_node_id,
                    GraphEdgeRecord.target_node_id == edge.target_node_id,
                    GraphEdgeRecord.type == edge.type,
                    GraphEdgeRecord.status != "archived",
                )
            ).scalar_one_or_none()
            if duplicate is not None:
                duplicate.evidence = _json_dump(
                    _unique_json_values(duplicate.evidence, edge.evidence)
                )
                duplicate.source_note_ids = _json_dump(
                    _unique_json_values(
                        duplicate.source_note_ids,
                        edge.source_note_ids,
                    )
                )
                _recalculate_edge_confidence(duplicate)
                edge.status = "archived"

        after: dict[str, Any] = {
            "survivor": _node_state(survivor),
            "merged": _node_state(merged),
            "edges": [_edge_state(edge) for edge in affected_edges],
        }
        record_feedback(
            self.session,
            artifact_kind="node",
            artifact_key=node_artifact_key(merged.type, merged.label),
            source_note_ids=sorted(source_ids),
            action="corrected",
            original_payload=before["merged"],
            replacement_payload=after["survivor"],
        )
        log = self._record(
            "GRAPH_NODES_MERGED",
            "graph_node",
            survivor.id,
            f'Graph node "{merged.label}" merged into "{survivor.label}"',
            before,
            after,
        )
        self._persist(survivor, log)
        return survivor, log

    def add_manual_evidence(
        self, edge_id: int, excerpt: str, source_note_id: int | None = None
    ) -> GraphEdgeRecord:
        edge = self.session.get(GraphEdgeRecord, edge_id)
        if edge is None:
            raise HTTPException(status_code=404, detail="Graph edge not found")
        if not excerpt.strip():
            raise HTTPException(status_code=422, detail="Evidence excerpt is required")
        before = _edge_state(edge)
        evidence = _json_list(edge.evidence)
        evidence.append(
            {
                "kind": "manual",
                "sourceNoteId": source_note_id,
                "excerpt": excerpt.strip(),
                "hash": hashlib.sha256(excerpt.strip().encode()).hexdigest(),
            }
        )
        edge.evidence = _json_dump(evidence)
        edge.updated_at = datetime.now(UTC)
        from berrybrain_api.learning import record_learning_event

        record_learning_event(
            self.session,
            event_type="graph.edge.evidence_added",
            target_type="graph_edge",
            target_key=f"edge:{edge.id}",
            action="evidence_added",
            source_note_ids=edge_source_note_ids(edge),
            before_state={"evidenceCount": len(evidence) - 1},
            after_state={
                "evidenceCount": len(evidence),
                "excerpt": excerpt.strip(),
                "sourceNoteId": source_note_id,
            },
            actor_type="user",
            origin="graph",
        )
        self._record(
            "GRAPH_EDGE_EVIDENCE_ADDED",
            "graph_edge",
            edge.id,
            "Manual evidence added to graph edge",
            before,
            _edge_state(edge),
        )
        self._persist(edge)
        return edge

    def undo(self, mutation_log_id: int) -> AutomationLogRecord:
        log = self.session.get(AutomationLogRecord, mutation_log_id)
        if log is None:
            raise HTTPException(status_code=404, detail="Graph mutation not found")
        if not log.reversible or log.reverted_at is not None:
            raise HTTPException(
                status_code=409, detail="Graph mutation cannot be undone"
            )
        before = json.loads(log.before_state or "{}")
        target: GraphNodeRecord | GraphEdgeRecord | None
        if log.action_type == "GRAPH_NODES_MERGED":
            self._undo_node_merge(before)
            target = self.session.get(GraphNodeRecord, int(log.target_id))
            restored = self.session.get(
                GraphNodeRecord, int((before.get("merged") or {}).get("id") or 0)
            )
            if restored is not None:
                record_feedback(
                    self.session,
                    artifact_kind="node",
                    artifact_key=node_artifact_key(restored.type, restored.label),
                    source_note_ids=node_source_note_ids(restored),
                    action="restored",
                    original_payload=json.loads(log.after_state or "{}"),
                    replacement_payload=_node_state(restored),
                )
        elif log.target_type == "graph_node":
            target = self.session.get(GraphNodeRecord, int(log.target_id))
        elif log.target_type == "graph_edge":
            target = self.session.get(GraphEdgeRecord, int(log.target_id))
        else:
            target = None
        if target is None:
            raise HTTPException(
                status_code=404, detail="Graph mutation target not found"
            )
        for field in (
            "type",
            "status",
            "evidence",
            "user_notes",
            "ai_summary",
            "ai_context",
            "source_evidence",
            "learning_value",
            "source_quality",
            "provider",
            "model",
            "prompt_version",
        ):
            if field in before and hasattr(target, field):
                setattr(target, field, before[field])
        target.updated_at = datetime.now(UTC)
        undo_log = self._record(
            "GRAPH_MUTATION_UNDONE",
            log.target_type,
            int(log.target_id),
            f"Graph mutation {log.id} undone",
            json.loads(log.after_state or "{}"),
            before,
            reversible=False,
        )
        self.session.flush()
        log.reverted_at = datetime.now(UTC)
        log.reverted_by_log_id = undo_log.id
        self._persist(log)
        return log

    def _undo_node_merge(self, before: dict[str, Any]) -> None:
        for key in ("survivor", "merged"):
            state = before.get(key) or {}
            node = self.session.get(GraphNodeRecord, state.get("id"))
            if node is None:
                raise HTTPException(
                    status_code=409, detail="Merged graph node no longer exists"
                )
            for field in (
                "type",
                "label",
                "status",
                "source_note_ids",
                "source_attachment_ids",
                "source_evidence",
                "user_notes",
            ):
                if field in state:
                    setattr(node, field, state[field])
            _recalculate_node_confidence(node)
            node.updated_at = datetime.now(UTC)
        for state in before.get("edges") or []:
            edge = self.session.get(GraphEdgeRecord, state.get("id"))
            if edge is None:
                raise HTTPException(
                    status_code=409, detail="Merged graph edge no longer exists"
                )
            for field in (
                "source_node_id",
                "target_node_id",
                "type",
                "status",
                "evidence",
                "user_notes",
            ):
                if field in state:
                    setattr(edge, field, state[field])
            _recalculate_edge_confidence(edge)
            edge.updated_at = datetime.now(UTC)

    @staticmethod
    def _validate_ai_evidence(
        evidence: list[dict[str, Any] | str],
        source_note_ids: list[int],
        provider: str,
        model: str,
        prompt_version: str,
        pipeline_run_id: str,
    ) -> None:
        if not source_note_ids:
            raise HTTPException(
                status_code=422, detail="AI graph edges require source note IDs"
            )
        if not provider or not model or not prompt_version or not pipeline_run_id:
            raise HTTPException(
                status_code=422,
                detail="AI graph edges require provider, model, prompt version, and pipeline run",
            )
        if not any(
            isinstance(item, dict) and set(item) >= AI_EVIDENCE_FIELDS
            for item in evidence
        ):
            raise HTTPException(
                status_code=422,
                detail="AI graph edges require structured chunk evidence",
            )
