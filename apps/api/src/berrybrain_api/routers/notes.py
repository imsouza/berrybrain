import base64
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import select

from berrybrain_api.api_contract import NoteDocument, NotePage, Offset
from berrybrain_api.artifact_state import accepted_node_clause
from berrybrain_api.attachment_processing import (
    process_attachment,
    serialize_extraction,
    validate_attachment_extractor,
)
from berrybrain_api.attachment_security import (
    attachment_category,
    attachment_checksum,
    detect_mime_type,
    validate_attachment_filename,
)
from berrybrain_api.config import get_settings
from berrybrain_api.database import SessionLocal
from berrybrain_api.filesystem import atomic_write_text, serialized_vault
from berrybrain_api.graph_write_service import GraphWriteService
from berrybrain_api.jobs import (
    PENDING,
    PROCESS_ATTACHMENT,
    RUNNING,
    SUPERSEDED,
    affected_job_types_for_note_update,
    create_job,
    enqueue_note_changed_jobs,
    parse_json,
)
from berrybrain_api.models import (
    AttachmentExtractionRecord,
    GeneratedMetadataRecord,
    GraphNodeRecord,
    JobRecord,
    NoteAttachmentRecord,
    NoteRecord,
    SettingRecord,
    VaultRecord,
)
from berrybrain_api.note_links import (
    NoteLinkChange,
    note_lookup_key,
    read_note_text,
    rewrite_internal_links,
)
from berrybrain_api.sync import (
    remove_note_record,
    sync_note_record,
    vault_id_for_note_path,
)
from berrybrain_api.vault import (
    create_note,
    delete_note,
    list_markdown_notes,
    read_note,
    rename_note,
    resolve_note_path,
    slugify_title,
    update_note,
)


class ClipRequest(BaseModel):
    url: str
    title: str
    content: str


router = APIRouter(prefix="/api/v1/notes", tags=["notes"])


class CreateNoteRequest(BaseModel):
    title: str | None = Field(default=None, max_length=160)
    folder: str = "inbox"
    content: str = ""
    vault_id: str = Field(default="default", max_length=36)


class UpdateNoteRequest(BaseModel):
    content: str
    base_content_hash: str = Field(
        min_length=64,
        max_length=64,
        pattern=r"^[a-f0-9]{64}$",
    )


class RenameNoteRequest(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    # Automatic renames must not edit the text the author wrote.
    update_heading: bool = True


class MoveNoteRequest(BaseModel):
    folder: str = Field(default="inbox", max_length=240)


class AttachmentUploadRequest(BaseModel):
    filename: str = Field(min_length=1, max_length=255)
    mime_type: str = ""
    size_bytes: int = Field(ge=0)
    content_base64: str = Field(min_length=1)


class AttachmentProcessRequest(BaseModel):
    extractor: str = Field(default="auto", min_length=1, max_length=80)


ATTACHMENT_DEFAULT_LIMITS_MB = {
    "image": 10,
    "video": 200,
    "audio": 50,
    "other": 25,
}


def _setting_int(session, key: str, default: int) -> int:
    value = session.execute(
        select(SettingRecord.value).where(SettingRecord.key == key)
    ).scalar_one_or_none()
    try:
        parsed = int(str(value or default))
    except (TypeError, ValueError):
        parsed = default
    return max(1, parsed)


def _setting_str(session, key: str, default: str) -> str:
    value = session.execute(
        select(SettingRecord.value).where(SettingRecord.key == key)
    ).scalar_one_or_none()
    return str(value or default).strip() or default


def _attachment_limit_mb(session, category: str) -> int:
    return _setting_int(
        session,
        f"attachment_{category}_limit_mb",
        ATTACHMENT_DEFAULT_LIMITS_MB.get(
            category, ATTACHMENT_DEFAULT_LIMITS_MB["other"]
        ),
    )


def _serialize_attachment(
    record: NoteAttachmentRecord, extraction: AttachmentExtractionRecord | None = None
) -> dict:
    return {
        "id": record.id,
        "noteId": record.note_id,
        "notePath": record.note_path,
        "filename": record.filename,
        "mimeType": record.mime_type,
        "declaredMimeType": record.declared_mime_type,
        "checksum": record.checksum,
        "validationStatus": record.validation_status,
        "category": record.category,
        "sizeBytes": record.size_bytes,
        "downloadUrl": f"/api/v1/notes/attachments/{record.id}/download",
        "extraction": serialize_extraction(extraction),
        "createdAt": record.created_at.isoformat() if record.created_at else None,
    }


@router.post("/{note_path:path}/organize")
@serialized_vault
def organize_note_endpoint(note_path: str) -> dict:
    """Move an inbox note into a stable, evidence-backed semantic folder."""
    with SessionLocal() as session:
        enabled = session.execute(
            select(SettingRecord).where(
                SettingRecord.key == "automatic_vault_organization"
            )
        ).scalar_one_or_none()
        if enabled is not None and enabled.value.strip().lower() == "false":
            return {"status": "disabled", "path": note_path}

        note = session.execute(
            select(NoteRecord).where(NoteRecord.path == note_path)
        ).scalar_one_or_none()
        if note is None:
            raise HTTPException(status_code=404, detail="Note not found")

        current_parent = Path(note_path).parent.as_posix()
        if current_parent != "inbox" and not current_parent.startswith("organized/"):
            return {"status": "preserved_manual_organization", "path": note_path}

        candidates: list[tuple[float, int, str]] = []
        nodes = session.execute(
            select(GraphNodeRecord).where(
                GraphNodeRecord.type.in_(("topic", "context")),
                GraphNodeRecord.confidence_sample_size > 0,
                GraphNodeRecord.confidence >= 0.72,
                accepted_node_clause(),
            )
        ).scalars()
        for node in nodes:
            parsed_source_ids = parse_json(node.source_note_ids)
            source_values = (
                parsed_source_ids if isinstance(parsed_source_ids, list) else []
            )
            source_ids = {int(value) for value in source_values if str(value).isdigit()}
            if note.id in source_ids and len(source_ids) >= 2 and node.label.strip():
                candidates.append((float(node.confidence), len(source_ids), node.label))

        if not candidates:
            return {"status": "insufficient_evidence", "path": note_path}

        _, _, label = max(candidates, key=lambda item: (item[0], item[1], item[2]))
        folder_slug = slugify_title(label)[:64] or "topic"
        folder = f"organized/{folder_slug}"
        if current_parent == folder:
            return {"status": "already_organized", "path": note_path, "topic": label}
    moved = _move_note(note_path, MoveNoteRequest(folder=folder), actor_type="system")
    return {
        "status": "organized",
        "path": moved["path"],
        "previousPath": note_path,
        "topic": label,
        "confidenceThreshold": 0.72,
    }


@router.get("", response_model=NotePage)
def list_notes(
    limit: Annotated[int | None, Query(ge=1, le=200)] = None,
    offset: Offset = 0,
    vault_id: Annotated[str | None, Query(max_length=36)] = None,
) -> dict:
    settings = get_settings()
    notes = list_markdown_notes(settings.vault_path)
    with SessionLocal() as session:
        registered = {
            item.path: item.id
            for item in session.scalars(select(VaultRecord))
            if item.path
        }
        if (
            vault_id is not None
            and vault_id != "default"
            and vault_id not in registered.values()
        ):
            raise HTTPException(status_code=404, detail="Vault not found")
    for note in notes:
        parts = note["path"].split("/")
        namespace = "/".join(parts[:2]) if len(parts) >= 3 else ""
        note["vaultId"] = registered.get(namespace, "default")
    if vault_id is not None:
        notes = [note for note in notes if note["vaultId"] == vault_id]
    page = notes[offset:] if limit is None else notes[offset : offset + limit]
    end = offset + len(page)
    return {
        "notes": page,
        "total": len(notes),
        "nextOffset": end if end < len(notes) else None,
    }


@router.post(
    "", status_code=201, response_model=NoteDocument, response_model_exclude_none=True
)
def create_note_endpoint(payload: CreateNoteRequest) -> dict:
    settings = get_settings()
    namespace_path = ""
    if payload.vault_id != "default":
        with SessionLocal() as session:
            vault = session.get(VaultRecord, payload.vault_id)
            if vault is None:
                raise HTTPException(status_code=404, detail="Vault not found")
            namespace_path = vault.path
    note = create_note(
        settings.vault_path,
        payload.title or "",
        payload.folder,
        payload.content,
        namespace_path=namespace_path,
    )
    with SessionLocal() as session:
        record = sync_note_record(session, settings.vault_path, str(note["path"]))
        note["id"] = record.id
        note["stableId"] = record.stable_id
        note["sourceVersion"] = record.source_version
        note["vaultId"] = record.vault_id
        enqueue_note_changed_jobs(
            session, record.path, "NOTE_CREATED", record.content_hash
        )
    return note


@router.get("/{note_path:path}/status")
def get_note_processing_status(note_path: str) -> dict:
    from berrybrain_api.jobs import (
        ASSIMILATE_NOTE,
        CLASSIFY_NOTE,
        EXPAND_KNOWLEDGE_GRAPH,
        FIND_CONNECTIONS,
        GENERATE_EMBEDDING,
        GENERATE_INSIGHTS,
        GENERATE_NOTE_TITLE,
        PARSE_NOTE,
    )

    pipeline_order = [
        PARSE_NOTE,
        CLASSIFY_NOTE,
        ASSIMILATE_NOTE,
        GENERATE_EMBEDDING,
        FIND_CONNECTIONS,
        EXPAND_KNOWLEDGE_GRAPH,
        GENERATE_INSIGHTS,
        GENERATE_NOTE_TITLE,
    ]
    pipeline_labels = {
        PARSE_NOTE: "Parse",
        CLASSIFY_NOTE: "Classify",
        ASSIMILATE_NOTE: "Assimilate",
        GENERATE_EMBEDDING: "Embedding",
        FIND_CONNECTIONS: "Connections",
        EXPAND_KNOWLEDGE_GRAPH: "Expand graph",
        GENERATE_INSIGHTS: "Insights",
        GENERATE_NOTE_TITLE: "Title",
    }

    with SessionLocal() as session:
        from sqlalchemy import select

        from berrybrain_api.models import JobRecord

        note = session.scalar(select(NoteRecord).where(NoteRecord.path == note_path))
        if note is None:
            raise HTTPException(status_code=404, detail="Note not found")
        jobs = list(
            session.execute(
                select(JobRecord)
                .where(
                    (JobRecord.note_id == note.id) | (JobRecord.note_path == note_path)
                )
                .order_by(JobRecord.created_at.desc(), JobRecord.id.desc())
            ).scalars()
        )

    latest: dict[str, dict] = {}
    for j in jobs:
        jt = j.type
        if jt not in latest:
            latest[jt] = {
                "type": jt,
                "label": pipeline_labels.get(jt, jt),
                "status": j.status,
                "error": j.error_message,
                "attempts": j.attempts,
                "id": j.id,
            }

    steps = []
    for jt in pipeline_order:
        if jt in latest:
            steps.append(latest[jt])
        else:
            steps.append(
                {
                    "type": jt,
                    "label": pipeline_labels.get(jt, jt),
                    "status": "pending",
                    "error": None,
                    "attempts": 0,
                    "id": None,
                }
            )

    completed_count = sum(1 for s in steps if s["status"] == "completed")
    running_count = sum(1 for s in steps if s["status"] == "running")
    failed_count = sum(1 for s in steps if s["status"] in {"failed", "dead_letter"})

    return {
        "steps": steps,
        "completed": completed_count,
        "total": len(steps),
        "running": running_count,
        "failed": failed_count,
    }


@router.get("/attachments/{attachment_id}/download")
def download_attachment(attachment_id: int):
    settings = get_settings()
    with SessionLocal() as session:
        record = session.get(NoteAttachmentRecord, attachment_id)
        if record is None:
            raise HTTPException(status_code=404, detail="Attachment not found")
        path = (Path(settings.vault_path) / record.stored_path).resolve()
        vault_root = Path(settings.vault_path).resolve()
        if vault_root not in path.parents and path != vault_root:
            raise HTTPException(status_code=400, detail="Invalid attachment path")
        if not path.exists():
            raise HTTPException(status_code=404, detail="Attachment file not found")
        return FileResponse(
            path,
            media_type=record.mime_type or "application/octet-stream",
            filename=record.filename,
        )


@router.get("/attachments/{attachment_id}/extraction")
def get_attachment_extraction(attachment_id: int) -> dict:
    with SessionLocal() as session:
        record = session.get(NoteAttachmentRecord, attachment_id)
        if record is None:
            raise HTTPException(status_code=404, detail="Attachment not found")
        extraction = session.execute(
            select(AttachmentExtractionRecord).where(
                AttachmentExtractionRecord.attachment_id == attachment_id
            )
        ).scalar_one_or_none()
        return {"extraction": serialize_extraction(extraction)}


@router.post("/attachments/{attachment_id}/process")
def process_attachment_endpoint(
    attachment_id: int, payload: AttachmentProcessRequest | None = None
) -> dict:
    settings = get_settings()
    try:
        extractor = validate_attachment_extractor(
            payload.extractor if payload else None
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    with SessionLocal() as session:
        try:
            result = process_attachment(
                session,
                settings.vault_path,
                attachment_id,
                extractor=extractor,
                ocr_executable=_setting_str(
                    session,
                    "attachment_ocr_executable",
                    settings.attachment_ocr_executable,
                ),
                ocr_language=_setting_str(
                    session,
                    "attachment_ocr_language",
                    settings.attachment_ocr_language,
                ),
                transcription_executable=_setting_str(
                    session,
                    "attachment_transcription_executable",
                    settings.attachment_transcription_executable,
                ),
                transcription_model=_setting_str(
                    session,
                    "attachment_transcription_model",
                    settings.attachment_transcription_model,
                ),
                timeout_seconds=settings.attachment_extractor_timeout_seconds,
            )
        except ValueError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        return {"extraction": result}


@router.post("/attachments/{attachment_id}/reprocess")
def reprocess_attachment(
    attachment_id: int, payload: AttachmentProcessRequest | None = None
) -> dict:
    try:
        extractor = validate_attachment_extractor(
            payload.extractor if payload else None
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    with SessionLocal() as session:
        record = session.get(NoteAttachmentRecord, attachment_id)
        if record is None:
            raise HTTPException(status_code=404, detail="Attachment not found")
        job = create_job(
            session,
            PROCESS_ATTACHMENT,
            {
                "attachment_id": record.id,
                "note_path": record.note_path,
                "filename": record.filename,
                "extractor": extractor,
            },
            max_attempts=2,
        )
        return {"status": "queued", "jobId": job.id, "attachmentId": record.id}


@router.delete("/attachments/{attachment_id}")
@serialized_vault
def delete_attachment(attachment_id: int) -> dict:
    from berrybrain_api.attachment_cleanup import (
        drain_attachment_cleanup,
        queue_attachment_cleanup,
    )

    settings = get_settings()
    with SessionLocal() as session:
        record = session.get(NoteAttachmentRecord, attachment_id)
        if record is None:
            raise HTTPException(status_code=404, detail="Attachment not found")
        queue_attachment_cleanup(session, [record])
        from berrybrain_api.vector_cleanup import queue_vector_cleanup

        owner = session.get(NoteRecord, record.note_id)
        if owner is not None:
            queue_vector_cleanup(session, owner, attachment_id=record.id)
        extraction = session.execute(
            select(AttachmentExtractionRecord).where(
                AttachmentExtractionRecord.attachment_id == attachment_id
            )
        ).scalar_one_or_none()
        if extraction is not None:
            session.delete(extraction)
        metadata = list(
            session.execute(
                select(GeneratedMetadataRecord).where(
                    GeneratedMetadataRecord.note_id == record.note_id,
                    GeneratedMetadataRecord.generation_type
                    == f"attachment_text_{attachment_id}",
                )
            ).scalars()
        )
        for item in metadata:
            session.delete(item)
        graph_nodes = list(
            session.execute(
                select(GraphNodeRecord).where(
                    GraphNodeRecord.type == "attachment",
                    GraphNodeRecord.source_id == attachment_id,
                )
            ).scalars()
        )
        writer = GraphWriteService(session, autocommit=False)
        for node in graph_nodes:
            writer.delete_node(node.id)
        active_jobs = list(
            session.execute(
                select(JobRecord).where(
                    JobRecord.type == PROCESS_ATTACHMENT,
                    JobRecord.status.in_((PENDING, RUNNING)),
                )
            ).scalars()
        )
        for job in active_jobs:
            if parse_json(job.payload).get("attachment_id") != attachment_id:
                continue
            job.status = SUPERSEDED
            job.error_message = "Attachment was deleted before processing completed"
            job.completed_at = datetime.now(UTC)
            job.claim_token = ""
            job.claimed_by = ""
            job.lease_expires_at = None
        session.delete(record)
        session.commit()
        cleanup = drain_attachment_cleanup(session, settings.vault_path)
    return {"status": "deleted", "id": attachment_id, "binaryCleanup": cleanup}


@router.get("/{note_path:path}/attachments")
def list_note_attachments(note_path: str) -> dict:
    settings = get_settings()
    with SessionLocal() as session:
        try:
            record = sync_note_record(session, settings.vault_path, note_path)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail="Note not found") from exc
        attachments = list(
            session.execute(
                select(NoteAttachmentRecord)
                .where(NoteAttachmentRecord.note_id == record.id)
                .order_by(NoteAttachmentRecord.created_at.desc())
            ).scalars()
        )
        extraction_by_attachment_id = {
            item.attachment_id: item
            for item in session.execute(
                select(AttachmentExtractionRecord).where(
                    AttachmentExtractionRecord.attachment_id.in_(
                        [attachment.id for attachment in attachments] or [-1]
                    )
                )
            ).scalars()
        }
        return {
            "attachments": [
                _serialize_attachment(item, extraction_by_attachment_id.get(item.id))
                for item in attachments
            ]
        }


@router.post("/{note_path:path}/attachments", status_code=201)
def upload_note_attachment(note_path: str, payload: AttachmentUploadRequest) -> dict:
    settings = get_settings()
    vault_root = Path(settings.vault_path).resolve()
    try:
        filename = validate_attachment_filename(payload.filename)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    with SessionLocal() as session:
        absolute_limit_mb = max(
            _attachment_limit_mb(session, category)
            for category in ATTACHMENT_DEFAULT_LIMITS_MB
        )
        if payload.size_bytes > absolute_limit_mb * 1024 * 1024:
            raise HTTPException(
                status_code=413,
                detail=f"Attachments are limited to {absolute_limit_mb} MB.",
            )
        try:
            content = base64.b64decode(payload.content_base64, validate=True)
        except Exception as exc:
            raise HTTPException(
                status_code=400, detail="Invalid attachment data"
            ) from exc
        if len(content) != payload.size_bytes:
            raise HTTPException(status_code=400, detail="Attachment size mismatch")
        detected_mime = detect_mime_type(content)
        category = attachment_category(detected_mime)
        limit_mb = _attachment_limit_mb(session, category)
        limit_bytes = limit_mb * 1024 * 1024
        if len(content) > limit_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"{category.capitalize()} attachments are limited to {limit_mb} MB.",
            )

        note = sync_note_record(session, settings.vault_path, note_path)
        checksum = attachment_checksum(content)
        duplicate = session.execute(
            select(NoteAttachmentRecord).where(
                NoteAttachmentRecord.note_id == note.id,
                NoteAttachmentRecord.checksum == checksum,
            )
        ).scalar_one_or_none()
        if duplicate is not None:
            extraction = session.execute(
                select(AttachmentExtractionRecord).where(
                    AttachmentExtractionRecord.attachment_id == duplicate.id
                )
            ).scalar_one_or_none()
            return {
                "attachment": _serialize_attachment(duplicate, extraction),
                "processingJobId": None,
                "deduplicated": True,
            }
        note_dir = re.sub(r"[^A-Za-z0-9._-]+", "-", note.path.replace("/", "-"))[:120]
        attachment_dir = vault_root / ".attachments" / note_dir
        attachment_dir.mkdir(parents=True, exist_ok=True)
        stored_name = f"{uuid4().hex}-{filename}"
        file_path = (attachment_dir / stored_name).resolve()
        if vault_root not in file_path.parents:
            raise HTTPException(status_code=400, detail="Invalid attachment path")
        file_path.write_bytes(content)
        attachment = NoteAttachmentRecord(
            note_id=note.id,
            note_path=note.path,
            filename=filename,
            stored_path=str(file_path.relative_to(vault_root)),
            mime_type=detected_mime,
            declared_mime_type=payload.mime_type or "application/octet-stream",
            checksum=checksum,
            validation_status="validated"
            if detected_mime != "application/octet-stream"
            else "unsupported",
            category=category,
            size_bytes=len(content),
        )
        session.add(attachment)
        session.commit()
        session.refresh(attachment)
        job = create_job(
            session,
            PROCESS_ATTACHMENT,
            {
                "attachment_id": attachment.id,
                "note_path": attachment.note_path,
                "filename": attachment.filename,
            },
            max_attempts=2,
        )
        return {
            "attachment": _serialize_attachment(attachment),
            "processingJobId": job.id,
        }


@router.get("/{note_path:path}/download")
def download_note_endpoint(note_path: str):
    settings = get_settings()
    path = resolve_note_path(settings.vault_path, note_path)
    if not path.exists():
        raise HTTPException(status_code=404, detail="Note not found")
    return FileResponse(path, filename=path.name, media_type="text/markdown")


@router.get(
    "/{note_path:path}", response_model=NoteDocument, response_model_exclude_none=True
)
def read_note_endpoint(note_path: str) -> dict:
    settings = get_settings()
    note = read_note(settings.vault_path, note_path)
    with SessionLocal() as session:
        record = session.execute(
            select(NoteRecord).where(NoteRecord.path == str(note["path"]))
        ).scalar_one_or_none()
        if record:
            note["id"] = record.id
            note["stableId"] = record.stable_id
            note["sourceVersion"] = record.source_version
            note["vaultId"] = record.vault_id
    return note


@router.put("/{note_path:path}/rename")
@serialized_vault
def rename_note_endpoint(note_path: str, payload: RenameNoteRequest) -> dict:
    from sqlalchemy import select

    from berrybrain_api.models import NoteRecord

    settings = get_settings()
    result = rename_note(
        settings.vault_path,
        note_path,
        payload.title,
        update_heading=payload.update_heading,
    )
    with SessionLocal() as session:
        record = session.execute(
            select(NoteRecord).where(NoteRecord.path == note_path)
        ).scalar_one_or_none()
        if record is not None:
            new_path = str(result["path"])
            previous_content = record.content
            previous_title = record.title
            record.path = new_path
            record.title = payload.title
            for attachment in session.scalars(
                select(NoteAttachmentRecord).where(
                    NoteAttachmentRecord.note_id == record.id
                )
            ):
                attachment.note_path = new_path
            session.flush()
            record = sync_note_record(session, settings.vault_path, new_path)
            from berrybrain_api.learning import record_learning_event

            record_learning_event(
                session,
                event_type="note.renamed",
                target_type="note",
                target_key=record.stable_id,
                action="corrected",
                source_note_ids=[record.id],
                before_state={"path": note_path, "title": previous_title},
                after_state={"path": record.path, "title": record.title},
                actor_type="user",
                origin="notes_api",
            )
            session.commit()
            _update_internal_links(
                session,
                [
                    NoteLinkChange(
                        old_path=note_path,
                        new_path=record.path,
                        old_title=previous_title,
                        new_title=record.title,
                    )
                ],
            )
            # The renamed note may link to itself.
            session.refresh(record)
            result = read_note(settings.vault_path, record.path)
            affected = affected_job_types_for_note_update(
                previous_content, record.content, record.path
            )
            enqueue_note_changed_jobs(
                session,
                record.path,
                "NOTE_RENAMED",
                record.content_hash,
                affected_job_types=affected,
            )
        else:
            sync_note_record(session, settings.vault_path, str(result["path"]))
    return result


@router.put("/{note_path:path}/move")
def move_note_endpoint(note_path: str, payload: MoveNoteRequest) -> dict:
    return _move_note(note_path, payload, actor_type="user")


@serialized_vault
def _move_note(note_path: str, payload: MoveNoteRequest, *, actor_type: str) -> dict:
    settings = get_settings()
    old_path = resolve_note_path(settings.vault_path, note_path)
    if not old_path.exists():
        raise HTTPException(status_code=404, detail="Note not found")

    folder = payload.folder.strip().strip("/") or "inbox"
    folder_parts = Path(folder).parts
    if (
        "\\" in folder
        or Path(folder).is_absolute()
        or any(part in {"", ".", ".."} for part in folder_parts)
    ):
        raise HTTPException(status_code=400, detail="Invalid target folder")

    root = settings.vault_path.resolve()
    target_folder = root.joinpath(*folder_parts).resolve()
    try:
        target_folder.relative_to(root)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid target folder") from exc
    target_folder.mkdir(parents=True, exist_ok=True)

    target_path = target_folder / old_path.name
    if target_path.exists() and target_path != old_path:
        stem = old_path.stem
        counter = 2
        while target_path.exists():
            target_path = target_folder / f"{stem}-{counter}.md"
            counter += 1
    old_rel = old_path.relative_to(root).as_posix()
    old_path.rename(target_path)
    new_rel = target_path.relative_to(root).as_posix()

    with SessionLocal() as session:
        record = session.execute(
            select(NoteRecord).where(NoteRecord.path == old_rel)
        ).scalar_one_or_none()
        if record is not None:
            previous_title = record.title
            record.path = new_rel
            record.updated_at = datetime.now(UTC)
            for attachment in session.scalars(
                select(NoteAttachmentRecord).where(
                    NoteAttachmentRecord.note_id == record.id
                )
            ):
                attachment.note_path = new_rel
            session.flush()
            record = sync_note_record(session, settings.vault_path, new_rel)
            from berrybrain_api.learning import record_learning_event

            record_learning_event(
                session,
                event_type="note.moved",
                target_type="note",
                target_key=record.stable_id,
                action="corrected",
                source_note_ids=[record.id],
                before_state={"path": old_rel, "title": previous_title},
                after_state={"path": record.path, "title": record.title},
                actor_type=actor_type,
                origin="notes_api",
            )
            session.commit()
            _update_internal_links(
                session,
                [
                    NoteLinkChange(
                        old_path=old_rel,
                        new_path=record.path,
                        old_title=previous_title,
                        new_title=record.title,
                    )
                ],
            )
            enqueue_note_changed_jobs(
                session,
                record.path,
                "NOTE_MOVED",
                record.content_hash,
                affected_job_types={
                    "PARSE_NOTE",
                    "FIND_CONNECTIONS",
                    "EXPAND_KNOWLEDGE_GRAPH",
                    "UPDATE_GRAPH_STATS",
                },
            )
        else:
            sync_note_record(session, settings.vault_path, new_rel)
    return read_note(settings.vault_path, new_rel)


@router.put(
    "/{note_path:path}", response_model=NoteDocument, response_model_exclude_none=True
)
@serialized_vault
def update_note_endpoint(note_path: str, payload: UpdateNoteRequest) -> dict:
    settings = get_settings()
    current = read_note(settings.vault_path, note_path)
    if payload.base_content_hash != current.get("content_hash"):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "note_content_conflict",
                "message": "The note changed after it was opened.",
                "notePath": note_path,
                "currentContentHash": current.get("content_hash"),
                "currentContent": current.get("content"),
            },
        )
    affected_job_types = affected_job_types_for_note_update(
        str(current.get("content") or ""), payload.content, note_path
    )
    note = update_note(
        settings.vault_path,
        note_path,
        payload.content,
        expected_content_hash=payload.base_content_hash,
    )
    with SessionLocal() as session:
        record = sync_note_record(session, settings.vault_path, note_path)
        note["id"] = record.id
        note["stableId"] = record.stable_id
        note["sourceVersion"] = record.source_version
        if affected_job_types:
            enqueue_note_changed_jobs(
                session,
                record.path,
                "NOTE_UPDATED",
                record.content_hash,
                affected_job_types=affected_job_types,
            )
    return note


@router.post("/{note_path:path}/reprocess")
def reprocess_note_endpoint(note_path: str) -> dict:
    settings = get_settings()
    with SessionLocal() as session:
        record = sync_note_record(session, settings.vault_path, note_path)
        queued_note_path = record.path
        jobs = enqueue_note_changed_jobs(
            session, record.path, "NOTE_UPDATED", record.content_hash
        )
    return {"status": "queued", "jobsCreated": len(jobs), "notePath": queued_note_path}


@router.delete("/{note_path:path}")
@serialized_vault
def delete_note_endpoint(note_path: str) -> dict:
    settings = get_settings()
    result = delete_note(settings.vault_path, note_path)
    with SessionLocal() as session:
        jobs_created = remove_note_record(session, note_path, settings.vault_path)
    return {**result, "graphMaintenanceJobsCreated": jobs_created}


def _update_internal_links(session, changes: list[NoteLinkChange]) -> None:
    """Rewrite links to renamed or moved notes in the files currently on disk.

    The indexed copy can be older than the file when another editor is in use,
    so it is never written back to the vault.
    """
    settings = get_settings()
    changed_paths = {change.new_path for change in changes}
    records = {row.path: row for row in session.scalars(select(NoteRecord))}
    other_note_keys = {
        key
        for path, row in records.items()
        if path not in changed_paths
        for key in (note_lookup_key(row.title), note_lookup_key(path))
    }
    for item in list_markdown_notes(settings.vault_path):
        path = str(item["path"])
        absolute = resolve_note_path(settings.vault_path, path)
        try:
            vault_id_for_note_path(session, path)
            current = read_note_text(absolute)
        except (OSError, UnicodeDecodeError, ValueError):
            # Quarantined namespaces and unreadable files belong to the vault
            # scan; a rename elsewhere must neither fail on nor change them.
            continue
        updated = rewrite_internal_links(current, changes, other_note_keys)
        if updated == current:
            continue
        atomic_write_text(absolute, updated)
        row = records.get(path)
        if row is None:
            # Not indexed yet: the next vault scan creates it and its jobs.
            continue
        previous_content = row.content
        record = sync_note_record(session, settings.vault_path, path)
        enqueue_note_changed_jobs(
            session,
            record.path,
            "NOTE_UPDATED",
            record.content_hash,
            affected_job_types=affected_job_types_for_note_update(
                previous_content, record.content, record.path
            ),
        )
    session.commit()


@router.post("/clip")
def clip_web_content(payload: ClipRequest):
    from datetime import UTC, datetime

    settings = get_settings()
    now = datetime.now(UTC).isoformat()
    markdown = (
        f"# {payload.title}\n\n"
        f"> Source: {payload.url}\n"
        f"> Clipped: {now}\n\n"
        f"{payload.content}"
    )
    result = create_note(settings.vault_path, payload.title, "inbox", markdown)
    with SessionLocal() as session:
        sync_note_record(session, settings.vault_path, str(result["path"]))
        enqueue_note_changed_jobs(
            session,
            str(result["path"]),
            "NOTE_CREATED",
            result["content_hash"],
        )
    return result
