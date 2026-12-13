import hashlib
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Any

from fastapi import HTTPException

from berrybrain_api.filesystem import atomic_write_text, serialized_vault
from berrybrain_api.note_links import read_note_text, replace_title_heading

SAFE_FOLDERS = {
    "inbox",
    "study",
    "permanent",
    "review",
    "templates",
}


@dataclass(frozen=True)
class MarkdownMetadata:
    body: str
    content_hash: str
    frontmatter: dict[str, str | list[str]]
    links: list[str]


def slugify_title(title: str) -> str:
    ascii_title = (
        unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode("ascii")
    )
    normalized = ascii_title.strip().lower()
    normalized = re.sub(r"[^a-z0-9\-_ ]+", "", normalized)
    normalized = re.sub(r"\s+", "-", normalized)
    return normalized.strip("-") or "note"


def planned_ask_note_path(folder: str, title: str, plan_id: str) -> str:
    """Stable path shared by Ask writes and vault-scan draft detection."""
    slug = slugify_title(title)[:80]
    return f"{folder}/{slug}--ask-{plan_id[:12]}.md"


def planned_ask_vault_path(name: str, plan_id: str) -> str:
    """A stable, visibly named directory for one approved Ask vault proposal."""
    slug = slugify_title(name)[:64]
    return f"vaults/{slug}--ask-{plan_id[:12]}"


def planned_ask_note_in_vault_path(
    folder: str, title: str, name: str, plan_id: str
) -> str:
    return f"{planned_ask_vault_path(name, plan_id)}/{planned_ask_note_path(folder, title, plan_id)}"


def unique_note_path(vault_path: Path, folder: str, slug: str) -> Path:
    candidate = resolve_note_path(vault_path, f"{folder}/{slug}.md")
    if not candidate.exists():
        return candidate

    suffix = 2
    while True:
        candidate = resolve_note_path(vault_path, f"{folder}/{slug}-{suffix}.md")
        if not candidate.exists():
            return candidate
        suffix += 1


def content_hash(content: str) -> str:
    return hashlib.sha256(content.encode("utf-8")).hexdigest()


def extract_internal_links(content: str) -> list[str]:
    links: list[str] = []
    seen: set[str] = set()
    for match in re.finditer(r"\[\[([^\]]+)\]\]", content):
        target = match.group(1).split("|", 1)[0].split("#", 1)[0].strip()
        if target and target not in seen:
            seen.add(target)
            links.append(target)
    return links


def parse_markdown_note(content: str) -> MarkdownMetadata:
    frontmatter: dict[str, str | list[str]] = {}
    body = content

    if content.startswith("---\n"):
        closing = content.find("\n---", 4)
        if closing != -1:
            raw_frontmatter = content[4:closing]
            body = content[closing + 4 :].lstrip("\n")
            frontmatter = parse_frontmatter(raw_frontmatter)

    return MarkdownMetadata(
        body=body,
        content_hash=content_hash(content),
        frontmatter=frontmatter,
        links=extract_internal_links(body),
    )


def parse_frontmatter(raw_frontmatter: str) -> dict[str, str | list[str]]:
    parsed: dict[str, str | list[str]] = {}
    current_list_key: str | None = None

    for raw_line in raw_frontmatter.splitlines():
        line = raw_line.rstrip()
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue

        if current_list_key and stripped.startswith("- "):
            value = stripped[2:].strip()
            current = parsed.setdefault(current_list_key, [])
            if isinstance(current, list):
                current.append(value)
            continue

        current_list_key = None
        if ":" not in line:
            continue

        key, value = line.split(":", 1)
        key = key.strip()
        value = value.strip()
        if not key:
            continue

        if not value:
            parsed[key] = []
            current_list_key = key
            continue

        if value.startswith("[") and value.endswith("]"):
            parsed[key] = [
                item.strip() for item in value[1:-1].split(",") if item.strip()
            ]
        else:
            parsed[key] = value.strip("\"'")

    return parsed


def ensure_vault(vault_path: Path) -> None:
    vault_path.mkdir(parents=True, exist_ok=True)
    for folder in SAFE_FOLDERS:
        (vault_path / folder).mkdir(parents=True, exist_ok=True)


def resolve_note_path(vault_path: Path, note_path: str) -> Path:
    ensure_vault(vault_path)
    normalized = str(note_path or "").strip()
    parsed = PurePosixPath(normalized)
    if (
        "\\" in normalized
        or parsed.is_absolute()
        or not parsed.parts
        or any(part in {"", ".", ".."} for part in parsed.parts)
    ):
        raise HTTPException(status_code=400, detail="Invalid note path")
    root = vault_path.resolve()
    candidate = root.joinpath(*parsed.parts).resolve()

    try:
        candidate.relative_to(root)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid note path") from exc

    if candidate.suffix != ".md":
        raise HTTPException(status_code=400, detail="Only Markdown notes are supported")

    return candidate


def read_utf8_note(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except UnicodeDecodeError as exc:
        raise HTTPException(
            status_code=422,
            detail="This note is not encoded in UTF-8. Convert the file and retry.",
        ) from exc


@serialized_vault
def list_markdown_notes(vault_path: Path) -> list[dict[str, Any]]:
    from datetime import UTC, datetime

    ensure_vault(vault_path)

    if not vault_path.exists():
        return []

    notes: list[dict[str, Any]] = []
    for path in sorted(vault_path.rglob("*.md")):
        if (
            not path.is_file()
            or ".attachments" in path.parts
            or ".berrybrain-restore" in path.parts
        ):
            continue
        relative_path = path.relative_to(vault_path).as_posix()
        try:
            stat = path.stat()
            updated_at = datetime.fromtimestamp(stat.st_mtime, tz=UTC).isoformat()
            created_at = datetime.fromtimestamp(stat.st_ctime, tz=UTC).isoformat()
            size_bytes = int(stat.st_size)
        except OSError:
            updated_at = None
            created_at = None
            size_bytes = 0
        notes.append(
            {
                "title": path.stem,
                "path": relative_path,
                "folder": path.parent.relative_to(vault_path).as_posix(),
                "updatedAt": updated_at,
                "createdAt": created_at,
                "sizeBytes": size_bytes,
            }
        )
    return notes


@serialized_vault
def read_note(vault_path: Path, note_path: str) -> dict[str, object]:
    path = resolve_note_path(vault_path, note_path)
    if not path.exists():
        raise HTTPException(status_code=404, detail="Note not found")

    content = read_utf8_note(path)
    metadata = parse_markdown_note(content)
    return {
        "title": path.stem,
        "path": path.relative_to(vault_path.resolve()).as_posix(),
        "content": content,
        "content_hash": metadata.content_hash,
        "links": metadata.links,
        "frontmatter": metadata.frontmatter,
    }


@serialized_vault
def create_note(
    vault_path: Path,
    title: str,
    folder: str,
    content: str,
    *,
    namespace_path: str = "",
) -> dict[str, object]:
    if folder not in SAFE_FOLDERS:
        raise HTTPException(status_code=400, detail="Invalid folder")

    if namespace_path:
        root = vault_path.resolve()
        namespace = root / namespace_path
        if (
            not namespace_path.startswith("vaults/")
            or namespace.resolve() != namespace
            or not namespace.is_dir()
        ):
            raise HTTPException(
                status_code=409, detail="Vault directory is unavailable"
            )
        folder = f"{namespace_path}/{folder}"

    clean_title = title.strip() or "Untitled note"
    slug = slugify_title(clean_title)
    path = unique_note_path(vault_path, folder, slug)

    path.parent.mkdir(parents=True, exist_ok=True)
    text = content.strip()

    while True:
        try:
            atomic_write_text(path, text, overwrite=False)
            break
        except FileExistsError:
            path = unique_note_path(vault_path, folder, slug)
    return read_note(vault_path, path.relative_to(vault_path.resolve()).as_posix())


@serialized_vault
def update_note(
    vault_path: Path,
    note_path: str,
    content: str,
    *,
    expected_content_hash: str | None = None,
) -> dict[str, object]:
    path = resolve_note_path(vault_path, note_path)
    if not path.exists():
        raise HTTPException(status_code=404, detail="Note not found")

    if expected_content_hash is not None:
        current = read_note(vault_path, note_path)
        if current["content_hash"] != expected_content_hash:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "note_content_conflict",
                    "message": "The note changed after it was opened.",
                    "notePath": note_path,
                    "currentContentHash": current["content_hash"],
                    "currentContent": current["content"],
                },
            )
    atomic_write_text(path, content)
    return read_note(vault_path, note_path)


@serialized_vault
def delete_note(vault_path: Path, note_path: str) -> dict[str, str]:
    path = resolve_note_path(vault_path, note_path)
    if not path.exists():
        raise HTTPException(status_code=404, detail="Note not found")

    path.unlink()
    return {"status": "deleted", "path": note_path}


@serialized_vault
def rename_note(
    vault_path: Path, note_path: str, new_title: str, *, update_heading: bool = True
) -> dict[str, object]:
    """Rename the file and the level-one heading that defines the note title."""
    old_path = resolve_note_path(vault_path, note_path)
    if not old_path.exists():
        raise HTTPException(status_code=404, detail="Note not found")
    read_utf8_note(old_path)
    current = read_note_text(old_path)
    renamed = replace_title_heading(current, new_title) if update_heading else current

    slug = slugify_title(new_title)
    folder = old_path.parent.relative_to(vault_path.resolve()).as_posix()
    new_path = resolve_note_path(vault_path, f"{folder}/{slug}.md")
    if new_path.exists() and new_path != old_path:
        new_path = unique_note_path(vault_path, folder, slug)

    if renamed != current:
        atomic_write_text(old_path, renamed)
    old_path.rename(new_path)
    return read_note(vault_path, new_path.relative_to(vault_path.resolve()).as_posix())
