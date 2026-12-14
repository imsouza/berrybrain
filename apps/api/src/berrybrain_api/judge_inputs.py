"""Identify what a Judge evaluation looked at, to avoid judging it again.

``review`` is a final machine verdict: it waits for a person, not for another
identical model call. An artifact returns to the Judge only when its content,
its evidence, its source notes or the Judge policy changed.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Sequence
from datetime import timedelta
from typing import Any

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session, aliased

from berrybrain_api.ai_configuration import load_configuration
from berrybrain_api.artifact_state import (
    ACCEPTED_QUALITY_STATUSES,
    FAILED_QUALITY_STATUSES,
)
from berrybrain_api.jobs import normalize_utc
from berrybrain_api.judge_committee import JUDGE_PROMPT_VERSION, load_judge_config
from berrybrain_api.models import (
    ArtifactEvaluationRecord,
    GraphNodeRecord,
    JobRecord,
    NoteRecord,
)

_CONTENT_FIELDS = {
    "node": ("type", "label", "title", "summary", "source_evidence"),
    "edge": ("type", "label", "reason", "evidence"),
    "connection": ("connection_type", "reason", "evidence"),
    "insight": (
        "type",
        "title",
        "description",
        "why_it_matters",
        "suggested_action",
        "graph_impact",
        "evidence",
    ),
}
_SCAN_LIMIT = 200
# Any other status is pending. Older versions stored whatever text the model
# returned as its verdict, and nothing evaluated those artifacts again.
_EVALUATED_STATUSES = (
    ACCEPTED_QUALITY_STATUSES | FAILED_QUALITY_STATUSES | {"review", "error"}
)
# Evaluations stored before fingerprints existed: the verdict itself touched
# the artifact a moment after the evaluation row was created.
_LEGACY_GRACE = timedelta(seconds=5)


def judge_policy_key(session: Session) -> str:
    configuration = load_configuration(session)
    judge = load_judge_config(session)
    return _digest(
        {
            "configuration": configuration.configuration_fingerprint
            if configuration
            else "",
            "mode": judge.mode.value,
            "committee": judge.committee,
            "prompt": JUDGE_PROMPT_VERSION,
        }
    )[:16]


def judged_artifact(artifact_type: str, artifact: Any) -> dict[str, str]:
    """The fields under evaluation, without the empty ones.

    Identifiers, timestamps, confidence factors and the previous verdict are not
    evidence. The evidence itself is a separate part of the request.
    """
    return {
        "artifactType": artifact_type,
        **{
            name: text
            for name in (*_CONTENT_FIELDS[artifact_type], "ontology_property")
            if name not in {"evidence", "source_evidence"}
            and (text := str(getattr(artifact, name, "") or "").strip())
        },
    }


def evaluation_fingerprints(
    session: Session, artifact_type: str, artifacts: Sequence[Any]
) -> dict[int, str]:
    """Map artifact id to ``policy:content`` for a batch of one artifact type."""
    source_ids = {
        artifact.id: _source_note_ids(artifact_type, artifact) for artifact in artifacts
    }
    note_hashes = _column_by_id(
        session, NoteRecord, NoteRecord.content_hash, set().union(*source_ids.values())
    )
    endpoints: dict[int, str] = {}
    if artifact_type == "edge":
        endpoints = _column_by_id(
            session,
            GraphNodeRecord,
            GraphNodeRecord.type + ":" + GraphNodeRecord.label,
            {
                node_id
                for artifact in artifacts
                for node_id in (artifact.source_node_id, artifact.target_node_id)
            },
        )
    policy = judge_policy_key(session)
    fingerprints: dict[int, str] = {}
    for artifact in artifacts:
        content: dict[str, Any] = {
            name: str(getattr(artifact, name, "") or "")
            for name in _CONTENT_FIELDS[artifact_type]
        }
        content["notes"] = [
            [note_id, note_hashes.get(note_id, "")]
            for note_id in sorted(source_ids[artifact.id])
        ]
        if artifact_type == "edge":
            content["endpoints"] = [
                endpoints.get(artifact.source_node_id, ""),
                endpoints.get(artifact.target_node_id, ""),
            ]
        fingerprints[artifact.id] = f"{policy}:{_digest(content)[:47]}"
    return fingerprints


def evaluation_fingerprint(session: Session, artifact_type: str, artifact: Any) -> str:
    return evaluation_fingerprints(session, artifact_type, [artifact])[artifact.id]


def artifacts_to_judge(
    session: Session, artifact_type: str, model: Any, *conditions: Any, limit: int
) -> list[Any]:
    """Oldest artifacts that still need a first or an updated evaluation.

    An artifact that was touched without a relevant change is marked as checked,
    so it is not examined again on every heartbeat.
    """
    evaluation = aliased(ArtifactEvaluationRecord)
    judged = aliased(ArtifactEvaluationRecord)
    policy = judge_policy_key(session)
    rows = session.execute(
        select(model, evaluation)
        .outerjoin(
            evaluation,
            and_(
                evaluation.id == model.latest_evaluation_id,
                evaluation.artifact_type == artifact_type,
            ),
        )
        .where(
            *conditions,
            or_(
                model.quality_gate_status.not_in(_EVALUATED_STATUSES),
                model.id.not_in(
                    select(judged.artifact_id).where(
                        judged.artifact_type == artifact_type
                    )
                ),
                and_(
                    model.quality_gate_status.in_(("review", "error")),
                    or_(
                        evaluation.id.is_(None),
                        model.updated_at
                        > func.coalesce(
                            evaluation.input_checked_at, evaluation.created_at
                        ),
                        and_(
                            evaluation.input_fingerprint != "",
                            ~evaluation.input_fingerprint.startswith(f"{policy}:"),
                        ),
                    ),
                ),
            ),
        )
        .order_by(model.updated_at.asc(), model.id.asc())
        .limit(_SCAN_LIMIT)
    ).all()
    fingerprints = evaluation_fingerprints(
        session, artifact_type, [artifact for artifact, _ in rows]
    )
    selected: list[Any] = []
    for artifact, latest in rows:
        if len(selected) == limit:
            break
        current = fingerprints[artifact.id]
        if (
            latest is not None
            and artifact.quality_gate_status in _EVALUATED_STATUSES
            and (
                latest.input_fingerprint == current
                or (
                    not latest.input_fingerprint
                    and normalize_utc(artifact.updated_at)
                    <= normalize_utc(latest.created_at) + _LEGACY_GRACE
                )
            )
        ):
            latest.input_fingerprint = current
            latest.input_checked_at = artifact.updated_at
            continue
        selected.append(artifact)
    session.flush()
    return selected


def has_exhausted_job(session: Session, idempotency_key: str) -> bool:
    """Job recovery owns the bounded retry of a failed evaluation."""
    return (
        session.scalar(
            select(JobRecord.id)
            .where(
                JobRecord.idempotency_key == idempotency_key,
                JobRecord.status.in_(("failed", "dead_letter")),
            )
            .limit(1)
        )
        is not None
    )


def _source_note_ids(artifact_type: str, artifact: Any) -> set[int]:
    if artifact_type == "connection":
        return {int(artifact.source_note_id), int(artifact.target_note_id)}
    raw = (
        artifact.related_notes
        if artifact_type == "insight"
        else artifact.source_note_ids
    )
    try:
        values = json.loads(raw or "[]")
    except (TypeError, ValueError):
        return set()
    if not isinstance(values, list):
        return set()
    return {int(value) for value in values if str(value).isdigit()}


def _column_by_id(
    session: Session, model: Any, column: Any, ids: set[int]
) -> dict[int, str]:
    values: dict[int, str] = {}
    ordered = sorted(ids)
    for start in range(0, len(ordered), 500):
        rows = session.execute(
            select(model.id, column).where(model.id.in_(ordered[start : start + 500]))
        )
        values.update({int(row[0]): str(row[1] or "") for row in rows})
    return values


def _digest(value: Any) -> str:
    return hashlib.sha256(
        json.dumps(value, ensure_ascii=False, sort_keys=True).encode("utf-8")
    ).hexdigest()
