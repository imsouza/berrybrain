"""Keep insights no longer-lived than the notes that support them.

An insight is derived state. Deleting a source note, or removing from it the
passage that the insight cites, must retire the insight whoever wrote it: the
deterministic analysis, a model, or a model answer that the user accepted.
Decisions to hide an insight are kept, so a rebuild does not bring it back.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from berrybrain_api.concept_extraction import normalize_concept_name
from berrybrain_api.models import (
    GraphFeedbackRecord,
    GraphNodeRecord,
    InsightRecord,
    NoteRecord,
)

CONTENT_PROVIDER = "content-analysis"
CONTENT_MODEL = "deterministic-knowledge-insights.v1"
CONTENT_LIFETIME = timedelta(days=30)
MIN_CROSS_NOTE_SUPPORT = 2

# These describe one note or concept. Every other type relates several notes.
SINGLE_NOTE_TYPES = frozenset(
    {
        "knowledge_gap",
        "weak_concept",
        "weak_note",
        "isolated_concept",
        "isolated_note",
        "permanent_note_candidate",
        "neglected_subject",
        "deepening_opportunity",
    }
)

# The user hid these, or they already left the active set.
HIDDEN_STATUSES = frozenset({"ignored", "dismissed", "archived"})
# The user endorsed these. They keep their status while they are supported.
ENDORSED_STATUSES = frozenset(
    {"accepted", "applied", "confirmed", "reviewed", "converted_to_note"}
)
DECIDED_STATUSES = HIDDEN_STATUSES | ENDORSED_STATUSES

# A share of the cited words that left the note, not a rewording or a typo.
_LOST_EVIDENCE = 0.2
_COUNTED_TITLE = re.compile(r'^(connection pattern: ".*" links )\d+( notes?)$', re.I)


def minimum_support(insight_type: str) -> int:
    return 1 if insight_type in SINGLE_NOTE_TYPES else MIN_CROSS_NOTE_SUPPORT


def stable_insight_label(label: str) -> str:
    """Identity of an insight label without its variable number of notes."""
    return _COUNTED_TITLE.sub(r"\1n\2", label.strip())


def content_insight_key(insight_type: str, subject: str) -> str:
    return f"content:{insight_type}:{normalize_concept_name(subject) or subject}"[:128]


def insight_subject(title: str) -> str:
    """The quoted concept or note that a deterministic title is about."""
    parts = str(title or "").split('"')
    return '"'.join(parts[1:-1]).strip() if len(parts) >= 3 else ""


class ContentInsights:
    """Deterministic insights of one rebuild, addressed by a stable identity.

    The title carries the current number of notes, so it cannot be the
    identity: every change in support used to leave the previous insight alive.
    """

    def __init__(self, session: Session) -> None:
        self.session = session
        self._rows: dict[str, list[InsightRecord]] = {}
        self._current: set[int] = set()
        for row in session.scalars(
            select(InsightRecord)
            .where(
                InsightRecord.provider == CONTENT_PROVIDER,
                InsightRecord.model == CONTENT_MODEL,
            )
            .order_by(InsightRecord.id)
        ):
            key = (
                row.fingerprint
                if row.fingerprint.startswith("content:")
                else content_insight_key(row.type, insight_subject(row.title))
            )
            self._rows.setdefault(key, []).append(row)

    def claim(self, insight_type: str, subject: str, title: str) -> InsightRecord:
        """Return the single record of this insight, collapsing duplicates."""
        key = content_insight_key(insight_type, subject)
        rows = self._rows.get(key, [])
        # The user's decision survives, wherever the duplicates left it.
        rows.sort(key=lambda row: (row.status not in DECIDED_STATUSES, row.id))
        for duplicate in rows[1:]:
            remove_insight(self.session, duplicate)
        insight = rows[0] if rows else InsightRecord(type=insight_type, title=title)
        if not rows:
            self.session.add(insight)
        insight.fingerprint = key
        insight.title = title
        self.session.flush()
        self._rows[key] = [insight]
        self._current.add(insight.id)
        return insight

    def retire_unsupported(self) -> int:
        """Retire what this rebuild no longer derives from the current notes."""
        retired = 0
        for rows in self._rows.values():
            for insight in rows:
                if insight.id not in self._current:
                    retired += int(_retire(self.session, insight))
        self.session.flush()
        return retired


def release_note(
    session: Session,
    note_id: int,
    *,
    title: str,
    path: str,
    previous_content: str = "",
    current_content: str | None = None,
) -> int:
    """Re-check the insights that cite a note that was deleted or edited.

    ``current_content`` is None for a deleted note. After an edit, an insight is
    retired only when words that it cites were in the note and no longer are.
    """
    retired = 0
    for insight in session.scalars(_active_insights()).all():
        related = _integers(insight.related_notes)
        if note_id not in related:
            continue
        evidence = _json_list(insight.evidence)
        cited = [item for item in evidence if _cites(item, note_id, title, path)]
        if current_content is not None:
            if insight.provider == CONTENT_PROVIDER:
                # The rebuild queued by the edit recomputes it from the notes.
                continue
            if any(
                _coverage(item, title, path, previous_content)
                - _coverage(item, title, path, current_content)
                > _LOST_EVIDENCE
                for item in cited or evidence
            ):
                retired += int(_retire(session, insight))
            continue
        remaining = sorted(related - {note_id})
        if len(remaining) < minimum_support(insight.type) or (
            cited and insight.provider != CONTENT_PROVIDER
        ):
            retired += int(_retire(session, insight))
            continue
        insight.related_notes = _dump(remaining)
        insight.evidence = _dump([item for item in evidence if item not in cited])
        insight.updated_at = datetime.now(UTC)
    session.flush()
    return retired


def drop_missing_notes(session: Session) -> int:
    """Repair insights that still name notes deleted by an older version."""
    existing = set(session.scalars(select(NoteRecord.id)))
    retired = 0
    for insight in session.scalars(_active_insights()).all():
        related = _integers(insight.related_notes)
        remaining = related & existing
        if remaining == related:
            continue
        if len(remaining) < minimum_support(insight.type):
            retired += int(_retire(session, insight))
        else:
            insight.related_notes = _dump(sorted(remaining))
            insight.updated_at = datetime.now(UTC)
    session.flush()
    return retired


def _active_insights():
    return select(InsightRecord).where(
        InsightRecord.status.not_in(("expired", *HIDDEN_STATUSES))
    )


def remove_insight(session: Session, insight: InsightRecord) -> None:
    remove_insight_nodes(session, insight.id)
    session.delete(insight)


def remove_insight_nodes(session: Session, insight_id: int) -> None:
    from berrybrain_api.graph_write_service import GraphWriteService

    writer = GraphWriteService(session, autocommit=False)
    for node_id in session.scalars(
        select(GraphNodeRecord.id).where(
            GraphNodeRecord.type == "insight", GraphNodeRecord.source_id == insight_id
        )
    ).all():
        writer.delete_node(node_id)


def stabilize_feedback_keys(session: Session) -> int:
    """Re-key decisions stored when an insight label still carried its count."""
    changed = 0
    for row in session.scalars(
        select(GraphFeedbackRecord).where(
            GraphFeedbackRecord.active.is_(True),
            GraphFeedbackRecord.artifact_key.contains(
                "node:insight:connection pattern"
            ),
        )
    ):
        stable = re.sub(
            r'(node:insight:connection pattern: ".*?" links )\d+( notes?)',
            r"\1n\2",
            row.artifact_key,
        )
        if stable != row.artifact_key:
            row.artifact_key = stable
            changed += 1
    if changed:
        session.flush()
    return changed


def _retire(session: Session, insight: InsightRecord) -> bool:
    """Remove an insight from active use; returns whether anything changed."""
    if insight.status in HIDDEN_STATUSES or insight.status == "expired":
        return False
    remove_insight_nodes(session, insight.id)
    if insight.provider == CONTENT_PROVIDER and insight.status not in DECIDED_STATUSES:
        # Never reviewed and cheap to derive again: nothing worth keeping.
        session.delete(insight)
        return True
    now = datetime.now(UTC)
    insight.status = "expired"
    insight.expires_at = now
    insight.updated_at = now
    return True


def _cites(item: Any, note_id: int, title: str, path: str) -> bool:
    if isinstance(item, dict):
        for name in ("note_id", "noteId", "source_note_id", "sourceNoteId"):
            if str(item.get(name) or "") == str(note_id):
                return True
        for name in ("source_note_ids", "sourceNoteIds"):
            if note_id in _numbers(item.get(name)):
                return True
    text = _evidence_text(item)
    return any(
        re.search(rf"(?<!\w){re.escape(name)}(?!\w)", text)
        for name in (title.casefold().strip(), path.casefold().strip())
        if name
    )


def _coverage(item: Any, title: str, path: str, content: str) -> float:
    """Share of the evidence words that the note contains."""
    words = _words(_evidence_text(item)) - _words(f"{title} {path}")
    return len(words & _words(content)) / len(words) if words else 1.0


def _evidence_text(item: Any) -> str:
    if isinstance(item, dict):
        return " ".join(
            str(value) for value in item.values() if isinstance(value, str)
        ).casefold()
    return str(item or "").casefold()


def _words(text: str) -> set[str]:
    return {word for word in re.findall(r"\w+", text.casefold()) if len(word) > 3}


def _json_list(raw: str | None) -> list[Any]:
    try:
        value = json.loads(raw or "[]")
    except (TypeError, ValueError):
        return []
    return value if isinstance(value, list) else []


def _numbers(values: Any) -> set[int]:
    if not isinstance(values, Iterable) or isinstance(values, str | bytes | dict):
        return set()
    return {int(value) for value in values if str(value).isdigit()}


def _integers(raw: str | None) -> set[int]:
    return _numbers(_json_list(raw))


def _dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)
