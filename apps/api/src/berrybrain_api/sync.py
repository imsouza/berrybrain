from __future__ import annotations

import json
import re
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from berrybrain_api.filesystem import serialized_vault
from berrybrain_api.insight_lifecycle import release_note
from berrybrain_api.models import AskActionPlanRecord, NoteRecord, VaultRecord
from berrybrain_api.note_links import title_from_markdown
from berrybrain_api.vault import (
    parse_markdown_note,
    planned_ask_note_in_vault_path,
    planned_ask_note_path,
    read_utf8_note,
    resolve_note_path,
)


def vault_id_for_note_path(session: Session, relative_path: str) -> str:
    """Assign only registered physical namespaces; never downgrade Ask vaults."""
    parts = relative_path.split("/")
    if len(parts) < 3 or parts[0] != "vaults":
        return "default"
    vault = session.scalar(
        select(VaultRecord).where(VaultRecord.path == "/".join(parts[:2]))
    )
    if vault is None and "--ask-" in parts[1]:
        raise ValueError(
            "Unregistered Ask vault namespace; reconcile it before indexing"
        )
    return vault.id if vault is not None else "default"


@serialized_vault
def sync_note_record(
    session: Session,
    vault_path: Path,
    note_path: str,
    *,
    evidence_status: str | None = None,
) -> NoteRecord:
    path = resolve_note_path(vault_path, note_path)
    content = read_utf8_note(path)
    metadata = parse_markdown_note(content)
    relative_path = path.relative_to(vault_path.resolve()).as_posix()
    title = title_from_markdown(content) or path.stem.replace("-", " ").title()

    record = session.execute(
        select(NoteRecord).where(NoteRecord.path == relative_path)
    ).scalar_one_or_none()
    previous_state = (
        {
            "path": record.path,
            "title": record.title,
            "contentHash": record.content_hash,
            "sourceVersion": record.source_version,
        }
        if record is not None
        else {}
    )
    previous_hash = record.content_hash if record is not None else ""
    created = record is None
    # A vault scan can race an Ask write or run after its file was edited.
    # An approved plan's exact deterministic path remains uncitable until
    # explicit review, regardless of whether its current content still matches.
    if evidence_status is None:
        match = re.search(r"--ask-([0-9a-f-]{12})\.md$", relative_path)
        if match:
            plans = session.scalars(
                select(AskActionPlanRecord).where(
                    AskActionPlanRecord.id.like(f"{match.group(1)}%")
                )
            )
            for plan in plans:
                if plan.status not in {"executing", "completed", "partial", "failed"}:
                    continue
                arguments = json.loads(plan.arguments_json)
                planned_path = (
                    planned_ask_note_in_vault_path(
                        arguments["folder"],
                        arguments["title"],
                        arguments["newVaultName"],
                        plan.id,
                    )
                    if arguments.get("newVaultName")
                    else (
                        f"{arguments['targetVaultPath']}/"
                        f"{planned_ask_note_path(arguments['folder'], arguments['title'], plan.id)}"
                        if arguments.get("targetVaultPath")
                        else planned_ask_note_path(
                            arguments["folder"], arguments["title"], plan.id
                        )
                    )
                )
                if relative_path == planned_path and (
                    record is None or plan.status in {"executing", "failed"}
                ):
                    evidence_status = "draft"
                    break
    if record is None:
        record = NoteRecord(
            path=relative_path,
            vault_id=vault_id_for_note_path(session, relative_path),
            slug=path.stem,
            title=title,
            evidence_status=evidence_status or "eligible",
        )
        session.add(record)
    elif evidence_status == "draft" and record.evidence_status != "draft":
        # A legacy scan may already have indexed an interrupted Ask file.
        # Revoke derived evidence before leaving the record as a draft.
        from berrybrain_api.vector_cleanup import queue_vector_cleanup

        queue_vector_cleanup(session, record)
        _detach_note_graph_provenance(session, record.id, delete_note_node=True)
        release_note(session, record.id, title=record.title, path=record.path)
        record.evidence_status = "draft"
    elif record.content_hash and record.content_hash != metadata.content_hash:
        from berrybrain_api.vector_cleanup import queue_vector_cleanup

        queue_vector_cleanup(session, record)
        from berrybrain_api.jobs import (
            EXPAND_KNOWLEDGE_GRAPH,
            affected_job_types_for_note_update,
        )

        affected_job_types = affected_job_types_for_note_update(
            record.content, content, relative_path
        )
        if EXPAND_KNOWLEDGE_GRAPH in affected_job_types:
            _detach_note_graph_provenance(session, record.id, delete_note_node=False)
            release_note(
                session,
                record.id,
                title=record.title,
                path=record.path,
                previous_content=record.content,
                current_content=content,
            )

    record.title = title
    record.vault_id = vault_id_for_note_path(session, relative_path)
    record.slug = path.stem
    record.content = content
    record.content_hash = metadata.content_hash
    record.frontmatter = compact_json(metadata.frontmatter)
    record.links = compact_json(metadata.links)
    record.language = string_frontmatter(metadata.frontmatter, "language", "und")
    record.note_type = string_frontmatter(metadata.frontmatter, "note_type", "note")
    record.status = "synced"
    session.flush()
    if created or previous_hash != record.content_hash:
        from berrybrain_api.learning import record_learning_event

        record_learning_event(
            session,
            event_type="note.created" if created else "note.content_edited",
            target_type="note",
            target_key=record.stable_id,
            action="created" if created else "corrected",
            source_note_ids=[record.id],
            before_state=previous_state,
            after_state={
                "path": record.path,
                "title": record.title,
                "contentHash": record.content_hash,
                "sourceVersion": record.source_version,
            },
            actor_type="user",
            origin="vault_sync",
        )

    session.flush()
    from berrybrain_api.graph_expansion import sync_note_graph_node

    if record.evidence_status != "draft":
        sync_note_graph_node(session, record)
    session.commit()
    session.refresh(record)
    return record


@serialized_vault
def remove_note_record(
    session: Session,
    note_path: str,
    vault_path: Path | None = None,
    *,
    enqueue_jobs: bool = True,
) -> int:
    from berrybrain_api.attachment_cleanup import (
        drain_attachment_cleanup,
        queue_attachment_cleanup,
    )
    from berrybrain_api.config import get_settings
    from berrybrain_api.models import (
        ConnectionRecord,
        EmbeddingRecord,
        GeneratedMetadataRecord,
        NoteAttachmentRecord,
    )

    record = session.execute(
        select(NoteRecord).where(NoteRecord.path == note_path)
    ).scalar_one_or_none()
    if record is None:
        return 0

    note_id = record.id
    from berrybrain_api.vector_cleanup import queue_vector_cleanup

    queue_vector_cleanup(session, record)
    from berrybrain_api.learning import record_learning_event

    record_learning_event(
        session,
        event_type="note.deleted",
        target_type="note",
        target_key=record.stable_id,
        action="deleted",
        source_note_ids=[record.id],
        before_state={
            "path": record.path,
            "title": record.title,
            "contentHash": record.content_hash,
            "sourceVersion": record.source_version,
        },
        actor_type="user",
        origin="vault_sync",
    )

    for conn in session.execute(
        select(ConnectionRecord).where(
            (ConnectionRecord.source_note_id == note_id)
            | (ConnectionRecord.target_note_id == note_id)
        )
    ).scalars():
        session.delete(conn)

    for gm in session.execute(
        select(GeneratedMetadataRecord).where(
            GeneratedMetadataRecord.note_id == note_id
        )
    ).scalars():
        session.delete(gm)

    for emb in session.execute(
        select(EmbeddingRecord).where(EmbeddingRecord.note_id == note_id)
    ).scalars():
        session.delete(emb)

    _detach_note_graph_provenance(session, note_id, delete_note_node=True)
    release_note(session, note_id, title=record.title, path=record.path)

    attachments = list(
        session.scalars(
            select(NoteAttachmentRecord).where(NoteAttachmentRecord.note_id == note_id)
        )
    )
    queue_attachment_cleanup(session, attachments)
    session.delete(record)
    session.commit()
    drain_attachment_cleanup(session, vault_path or get_settings().vault_path)
    if not enqueue_jobs:
        return 0
    from berrybrain_api.jobs import enqueue_note_deleted_jobs

    return len(enqueue_note_deleted_jobs(session, note_path, note_id))


def _detach_note_graph_provenance(
    session: Session, note_id: int, *, delete_note_node: bool
) -> None:
    from berrybrain_api.graph_write_service import (
        recalculate_edge_confidence,
        recalculate_node_confidence,
    )
    from berrybrain_api.models import GraphEdgeRecord, GraphNodeRecord

    nodes = list(session.execute(select(GraphNodeRecord)).scalars())
    node_ids_to_delete = {
        node.id
        for node in nodes
        if delete_note_node and node.type == "note" and node.source_id == note_id
    }

    for node in nodes:
        if node.id in node_ids_to_delete or node.type == "note":
            continue
        source_ids = _integer_list(node.source_note_ids)
        if note_id not in source_ids:
            continue
        remaining = sorted(source_ids - {note_id})
        if not remaining:
            node_ids_to_delete.add(node.id)
            continue
        node.source_note_ids = compact_json(remaining)
        recalculate_node_confidence(node, session)

    for edge in list(session.execute(select(GraphEdgeRecord)).scalars()):
        if (
            edge.source_node_id in node_ids_to_delete
            or edge.target_node_id in node_ids_to_delete
        ):
            session.delete(edge)
            continue
        source_ids = _integer_list(edge.source_note_ids)
        if note_id not in source_ids:
            continue
        remaining = sorted(source_ids - {note_id})
        if not remaining:
            session.delete(edge)
            continue
        edge.source_note_ids = compact_json(remaining)
        recalculate_edge_confidence(edge, session)

    for node in nodes:
        if node.id in node_ids_to_delete:
            session.delete(node)


def _integer_list(raw: str | None) -> set[int]:
    try:
        values = json.loads(raw or "[]")
    except (TypeError, json.JSONDecodeError):
        return set()
    if not isinstance(values, list):
        return set()
    result: set[int] = set()
    for value in values:
        try:
            result.add(int(value))
        except (TypeError, ValueError):
            continue
    return result


def string_frontmatter(
    frontmatter: dict[str, str | list[str]], key: str, default: str
) -> str:
    value = frontmatter.get(key)
    return value if isinstance(value, str) and value else default


def compact_json(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
