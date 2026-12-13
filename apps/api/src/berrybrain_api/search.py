from __future__ import annotations

import re
import unicodedata
from functools import lru_cache
from pathlib import Path

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from berrybrain_api.artifact_state import FAILED_QUALITY_STATUSES
from berrybrain_api.models import ChunkRecord, ConnectionRecord, NoteRecord
from berrybrain_api.services import find_similar_chunks_by_vector

SEARCH_STOPWORDS = {
    # English
    "a",
    "an",
    "and",
    "as",
    "at",
    "by",
    "for",
    "from",
    "in",
    "of",
    "the",
    "to",
    "with",
    # Portuguese, already without diacritics
    "ao",
    "aos",
    "com",
    "da",
    "das",
    "de",
    "do",
    "dos",
    "em",
    "na",
    "nas",
    "no",
    "nos",
    "os",
    "ou",
    "para",
    "pela",
    "pelo",
    "por",
    "que",
    "se",
    "um",
    "uma",
}
# The chunk scan always covers the latest chunks, plus those of the notes that
# the full-text index matches, so older notes stay reachable in a large vault.
RECENT_CHUNK_LIMIT = 500
INDEXED_NOTE_LIMIT = 200
INDEXED_CHUNK_LIMIT = 2000
CHUNKS_PER_NOTE = 3


@lru_cache(maxsize=4096)
def _fold_character(character: str) -> str:
    base = unicodedata.normalize("NFKD", character)[:1].lower()
    return base if len(base) == 1 else character


def fold_text(value: str) -> str:
    """Lowercase without diacritics, like the full-text index.

    The result has one character per character of the NFC form of ``value``, so
    a position found in the folded text is valid in that NFC text.
    """
    composed = unicodedata.normalize("NFC", value)
    if composed.isascii():
        return composed.lower()
    return "".join(map(_fold_character, composed))


def _query_words(query: str) -> list[str]:
    words = [
        word
        for word in re.findall(
            r"[\w-]+", unicodedata.normalize("NFC", query), flags=re.UNICODE
        )
        if len(word) > 1
    ]
    # A query made only of common words is still a query.
    return [word for word in words if fold_text(word) not in SEARCH_STOPWORDS] or words


def query_tokens(query: str) -> list[str]:
    return [fold_text(word) for word in _query_words(query)]


def _fts_query(query: str, *, prefix: bool = False) -> str:
    # The index applies its own folding, so it receives the words as typed.
    suffix = "*" if prefix else ""
    return " OR ".join(f'"{word}"{suffix}' for word in _query_words(query))


def init_fts(session: Session) -> None:
    session.execute(
        text("CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(title, content)")
    )
    session.execute(
        text(
            "CREATE TRIGGER IF NOT EXISTS notes_fts_insert AFTER INSERT ON notes BEGIN "
            "INSERT INTO notes_fts(rowid, title, content) VALUES (new.id, new.title, new.content); END"
        )
    )
    session.execute(
        text(
            "CREATE TRIGGER IF NOT EXISTS notes_fts_update AFTER UPDATE ON notes BEGIN "
            "UPDATE notes_fts SET title = new.title, content = new.content WHERE rowid = new.id; END"
        )
    )
    session.execute(
        text(
            "CREATE TRIGGER IF NOT EXISTS notes_fts_delete AFTER DELETE ON notes BEGIN "
            "DELETE FROM notes_fts WHERE rowid = old.id; END"
        )
    )
    session.commit()


def text_search(
    session: Session,
    query: str,
    limit: int = 20,
    vault_path: Path | None = None,
) -> list[dict]:
    """Rank notes with the full-text index.

    ``score`` is a distance from 0 (best match) to 1, as in the other search
    signals. FTS5 ``rank`` is an unbounded negative number that is lower for
    better matches, so it is expressed relative to the best match.
    """
    results: list[dict] = []
    tokens = query_tokens(query)
    if not tokens:
        return []
    try:
        rows = session.execute(
            text(
                "SELECT n.id, n.title, n.path, n.content, rank FROM notes_fts f "
                "JOIN notes n ON n.id = f.rowid "
                "WHERE notes_fts MATCH :query "
                "ORDER BY rank LIMIT :limit"
            ),
            {"query": _fts_query(query), "limit": limit},
        ).fetchall()
    except Exception:
        rows = []

    best_rank = abs(rows[0][4]) if rows else 0.0
    for note_id, title, path, content, rank in rows:
        folded_title = fold_text(title)
        results.append(
            {
                "id": int(note_id),
                "title": title,
                "path": path,
                "score": round(1 - abs(rank) / best_rank, 4) if best_rank else 0.0,
                "source": "title"
                if any(token in folded_title for token in tokens)
                else "body",
                "snippet": _snippet(content or "", tokens),
            }
        )
    return results


def _chunk_candidates(
    session: Session, query: str
) -> list[tuple[ChunkRecord, NoteRecord]]:
    statement = (
        select(ChunkRecord, NoteRecord)
        .join(NoteRecord, NoteRecord.id == ChunkRecord.note_id)
        .where(ChunkRecord.content_hash == NoteRecord.content_hash)
        .order_by(ChunkRecord.updated_at.desc(), ChunkRecord.id.desc())
    )
    rows = {
        chunk.id: (chunk, note)
        for chunk, note in session.execute(statement.limit(RECENT_CHUNK_LIMIT))
    }
    if len(rows) < RECENT_CHUNK_LIMIT:
        return list(rows.values())
    try:
        note_ids = session.scalars(
            text(
                "SELECT rowid FROM notes_fts WHERE notes_fts MATCH :query "
                "ORDER BY rank LIMIT :limit"
            ),
            {
                "query": _fts_query(query, prefix=True),
                "limit": INDEXED_NOTE_LIMIT,
            },
        ).all()
    except Exception:
        note_ids = []
    for chunk, note in session.execute(
        statement.where(NoteRecord.id.in_(note_ids)).limit(INDEXED_CHUNK_LIMIT)
    ):
        rows.setdefault(chunk.id, (chunk, note))
    return list(rows.values())


def chunk_search(session: Session, query: str, limit: int = 20) -> list[dict]:
    tokens = query_tokens(query)
    if not tokens:
        return []

    scored: list[dict] = []
    for chunk, note in _chunk_candidates(session, query):
        haystack = fold_text(f"{note.title} {chunk.heading_path} {chunk.text}")
        hits = sum(1 for token in tokens if token in haystack)
        if hits == 0:
            continue
        score = hits / max(1, len(tokens))
        scored.append(
            {
                "id": note.id,
                "title": note.title,
                "path": note.path,
                "score": round(1 - score, 4),
                "source": "chunk",
                "snippet": _snippet(chunk.text, tokens),
                "evidence": {
                    "chunkIndex": chunk.chunk_index,
                    "contentHash": chunk.content_hash,
                    "noteVersion": chunk.note_version,
                    "headingPath": chunk.heading_path,
                    "startLine": chunk.start_line,
                    "endLine": chunk.end_line,
                    "text": _snippet(chunk.text, tokens, size=240),
                },
            }
        )

    scored.sort(key=lambda item: item["score"])
    # Keep a few chunks per note, so one long note cannot fill the candidate list.
    selected: list[dict] = []
    per_note: dict[int, int] = {}
    for item in scored:
        if per_note.get(item["id"], 0) >= CHUNKS_PER_NOTE:
            continue
        per_note[item["id"]] = per_note.get(item["id"], 0) + 1
        selected.append(item)
        if len(selected) == limit:
            break
    return selected


def hybrid_search(
    session: Session,
    query: str,
    limit: int = 10,
    query_vector: list[float] | None = None,
    *,
    embedding_model: str = "",
) -> list[dict]:
    """Search notes using lexical, chunk, vector, and graph signals."""
    candidate_limit = max(limit, 50)
    text_results = text_search(session, query, limit=candidate_limit)
    chunk_results = chunk_search(session, query, limit=candidate_limit)
    vector_results = (
        find_similar_chunks_by_vector(
            session,
            query_vector,
            limit=candidate_limit,
            model=embedding_model,
        )
        if query_vector
        else []
    )

    seed_ids = {item["id"] for item in vector_results + text_results + chunk_results}
    graph_results: list[dict] = []
    if seed_ids:
        graph_rows = (
            session.query(ConnectionRecord, NoteRecord)
            .join(
                NoteRecord,
                (
                    (
                        ConnectionRecord.source_note_id.in_(seed_ids)
                        & (NoteRecord.id == ConnectionRecord.target_note_id)
                    )
                    | (
                        ConnectionRecord.target_note_id.in_(seed_ids)
                        & (NoteRecord.id == ConnectionRecord.source_note_id)
                    )
                ),
            )
            .filter(
                ConnectionRecord.status.not_in(
                    ("ignored", "archived", "stale", "dismissed")
                ),
                ConnectionRecord.quality_gate_status.not_in(FAILED_QUALITY_STATUSES),
            )
            .limit(50)
            .all()
        )
        for connection, note in graph_rows:
            if note.id in seed_ids:
                continue
            graph_results.append(
                {
                    "id": note.id,
                    "title": note.title,
                    "path": note.path,
                    "score": 0.5,
                    "source": "graph",
                    "snippet": connection.reason[:240],
                    "evidence": {
                        "connectionType": connection.connection_type,
                        "text": connection.reason,
                    },
                }
            )

    weights = {
        "vector_chunk": 0.55,
        "title": 0.25,
        "body": 0.25,
        "chunk": 0.20,
        "graph": 0.10,
    }
    merged: dict[int, dict] = {}
    # A note counts once per signal, or a long note with many matching chunks
    # would outrank a better match just for its size.
    signals: dict[int, dict[str, float]] = {}
    for item in vector_results + text_results + chunk_results + graph_results:
        note_id = item["id"]
        source = str(item.get("source") or "body")
        relevance = float(item.get("similarity") or max(0.0, 1 - item["score"]))
        weighted_relevance = relevance * weights.get(source, 0.15)
        current = merged.get(note_id)
        if current is None:
            merged[note_id] = {**item, "evidence": []}
            current = merged[note_id]
        note_signals = signals.setdefault(note_id, {})
        note_signals[source] = max(note_signals.get(source, 0.0), weighted_relevance)
        if weighted_relevance > current.get("_best_signal", -1):
            current.update(
                {
                    "title": item["title"],
                    "path": item["path"],
                    "snippet": item.get("snippet", ""),
                    "source": source,
                    "_best_signal": weighted_relevance,
                }
            )
        if item.get("evidence"):
            current["evidence"].append(item["evidence"])

    for note_id, item in merged.items():
        item["_hybrid_score"] = min(1.0, sum(signals[note_id].values()))
        item["score"] = round(1 - item["_hybrid_score"], 4)
    results = sorted(
        merged.values(), key=lambda item: item["_hybrid_score"], reverse=True
    )[:limit]

    note_ids = [result["id"] for result in results]
    backlinks: dict[int, list[dict]] = {}
    if note_ids:
        rows = (
            session.query(
                ConnectionRecord.source_note_id,
                ConnectionRecord.target_note_id,
                ConnectionRecord.connection_type,
                ConnectionRecord.reason,
                NoteRecord.path.label("source_path"),
                NoteRecord.title.label("source_title"),
            )
            .join(NoteRecord, ConnectionRecord.source_note_id == NoteRecord.id)
            .filter(ConnectionRecord.target_note_id.in_(note_ids))
            .filter(
                ConnectionRecord.status.not_in(
                    ("ignored", "archived", "stale", "dismissed")
                ),
                ConnectionRecord.quality_gate_status.not_in(FAILED_QUALITY_STATUSES),
            )
            .all()
        )
        for row in rows:
            backlinks.setdefault(row.target_note_id, []).append(
                {
                    "note_path": row.source_path,
                    "note_title": row.source_title,
                    "connection_type": row.connection_type,
                    "reason": row.reason,
                }
            )

    return [
        {
            "id": result["id"],
            "title": result["title"],
            "path": result["path"],
            "score": result["score"],
            "snippet": result.get("snippet", ""),
            "source": result.get("source", ""),
            "evidence": result.get("evidence", [])[:3],
            "backlinks": backlinks.get(result["id"], []),
        }
        for result in results
    ]


def _snippet(content: str, tokens: list[str], size: int = 180) -> str:
    content = unicodedata.normalize("NFC", content)
    folded = fold_text(content)
    positions = [folded.find(token) for token in tokens if token in folded]
    if not positions:
        return content[:size].replace("\n", " ").strip()
    start = max(0, min(positions) - 60)
    end = min(len(content), start + size)
    return content[start:end].replace("\n", " ").strip()
