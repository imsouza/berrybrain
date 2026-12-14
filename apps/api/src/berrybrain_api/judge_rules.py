"""Reject without a model the edges that only repeat the Vault's own template.

Notes often share section titles ("Next steps") and stock words. Two notes that
have only those in common are not related by them, and a model asked about it
gives a different answer each time. Anything less obvious goes to the Judge.
"""

from __future__ import annotations

import json
import re
import threading
import unicodedata
from collections import Counter
from collections.abc import Iterable
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from berrybrain_api.artifact_state import USER_CONFIRMED_STATUSES
from berrybrain_api.models import GraphNodeRecord, NoteRecord

TEMPLATE_RULE = "template-only.v1"
SHARED_CONCEPT_LABEL = "shared concept"
# Below this, "most notes" says nothing about a term.
MINIMUM_NOTES = 10
# Shared by half of the notes: it cannot tell why these two are related.
RELATED_SHARE = 0.5
# A section title is structure in far fewer notes, when a template is in use.
HEADING_SHARE = 0.1
MINIMUM_HEADING_NOTES = 5

_HEADING = re.compile(r"^#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$", re.MULTILINE)


class _VaultTerms:
    """In how many notes each term appears, kept until a note changes."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._version: tuple[Any, ...] = ()
        self._notes = 0
        self._headings: Counter[str] = Counter()
        self._frequency: dict[str, int] = {}

    def lookup(
        self, session: Session, terms: Iterable[str]
    ) -> tuple[int, dict[str, int], dict[str, int]]:
        wanted = set(terms)
        version = (
            str(session.get_bind().engine.url),
            *session.execute(
                select(
                    func.count(NoteRecord.id),
                    # An edited note gets a new version, not a new date.
                    func.sum(NoteRecord.source_version),
                    func.sum(NoteRecord.id),
                ).where(NoteRecord.evidence_status != "draft")
            ).one(),
        )
        with self._lock:
            if version != self._version:
                self._version = version
                self._frequency = {}
                self._count(session, wanted, headings=True)
            elif missing := wanted - self._frequency.keys():
                self._count(session, missing, headings=False)
            return (
                self._notes,
                {term: self._frequency[term] for term in wanted},
                {term: self._headings[term] for term in wanted},
            )

    def _count(self, session: Session, terms: set[str], *, headings: bool) -> None:
        found: Counter[str] = Counter()
        titles: Counter[str] = Counter()
        notes = 0
        for content in session.scalars(
            select(NoteRecord.content)
            .where(NoteRecord.evidence_status != "draft")
            .execution_options(yield_per=200)
        ):
            notes += 1
            text = f" {_normalize(content)} "
            found.update(term for term in terms if f" {term} " in text)
            if headings:
                titles.update(
                    {_normalize(title) for title in _HEADING.findall(content or "")}
                )
        self._notes = notes
        self._frequency.update({term: found[term] for term in terms})
        if headings:
            self._headings = titles


_vault_terms = _VaultTerms()


def template_only_reason(
    session: Session, artifact_type: str, artifact: Any
) -> str | None:
    """Why this edge needs no model, or ``None`` when the Judge must decide."""
    if (
        artifact_type != "edge"
        or artifact.created_by != "system"
        or artifact.label != SHARED_CONCEPT_LABEL
        or artifact.type not in {"related", "mentions"}
        or artifact.status in USER_CONFIRMED_STATUSES
    ):
        return None
    endpoints = {
        _normalize(label)
        for label in session.scalars(
            select(GraphNodeRecord.label).where(
                GraphNodeRecord.id.in_(
                    (artifact.source_node_id, artifact.target_node_id)
                ),
                GraphNodeRecord.type == "note",
            )
        )
    }
    shown = {
        normalized: term
        for term in _evidence_terms(artifact.evidence)
        if (normalized := _normalize(term)) and normalized not in endpoints
    }
    if not shown:
        return None
    notes, frequency, headings = _vault_terms.lookup(session, shown)
    if notes < MINIMUM_NOTES:
        return None
    # In a Vault about one subject, every note may well mention that subject: for
    # a mention, only a section title is certain to be structure.
    common = RELATED_SHARE * notes if artifact.type == "related" else notes + 1
    heading_minimum = max(MINIMUM_HEADING_NOTES, HEADING_SHARE * notes)
    if any(
        frequency[term] < common and headings[term] < heading_minimum for term in shown
    ):
        return None
    listed = ", ".join(f'"{term}"' for term in sorted(shown.values())[:6])
    return (
        f"The only support is text that the notes have in common as a template "
        f"or stock words ({listed}), so it does not establish this relation."
    )


def _evidence_terms(raw: str) -> list[str]:
    try:
        values = json.loads(raw or "[]")
    except json.JSONDecodeError:
        return []
    if not isinstance(values, list) or any(
        not isinstance(value, str) for value in values
    ):
        return []
    return values


def _normalize(value: str | None) -> str:
    decomposed = unicodedata.normalize("NFKD", (value or "").casefold())
    plain = "".join(char for char in decomposed if not unicodedata.combining(char))
    return " ".join(re.sub(r"[\W_]+", " ", plain).split())
