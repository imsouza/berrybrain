"""Wikilink and title-heading rewriting for vault notes.

These helpers work on the text that is currently on disk, never on the indexed
copy: another editor may have changed a note since the last vault scan.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

_WIKILINK = re.compile(r"\[\[([^\]\n]+)\]\]")
_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
# These characters end or split a wikilink target.
_UNLINKABLE_TITLE = re.compile(r"[\[\]|#\n]")


@dataclass(frozen=True)
class NoteLinkChange:
    """One note whose path and, optionally, title changed."""

    old_path: str
    new_path: str
    old_title: str = ""
    new_title: str = ""


def read_note_text(path: Path) -> str:
    """Read a note without translating its line endings."""
    with path.open(encoding="utf-8", newline="") as stream:
        return stream.read()


def note_lookup_key(value: str) -> str:
    """Key used to resolve a link by note title or file name.

    Concept normalization is not reused here: it maps every one or two letter
    title ("AI", "ML") to the same empty key, and drops stopwords.
    """
    name = str(value).rsplit("/", 1)[-1]
    if name.casefold().endswith(".md"):
        name = name[:-3]
    return re.sub(r"[-_\s]+", " ", name).strip().casefold()


def title_heading_span(content: str) -> tuple[int, int] | None:
    """Span of the text of the first level-one heading, outside code fences."""
    offset = 0
    if content.startswith(("---\n", "---\r\n")):
        closing = content.find("\n---", 4)
        if closing != -1:
            offset = closing + 4
    fence = ""
    for line in content[offset:].splitlines(keepends=True):
        marker = _FENCE.match(line)
        if fence:
            if marker and marker.group(1).startswith(fence):
                fence = ""
        elif marker:
            fence = marker.group(1)
        else:
            text = line.strip()
            if text.startswith("# ") and text[2:].strip():
                title = text[2:].strip()
                start = offset + line.index(title, line.index("# ") + 2)
                return start, start + len(title)
        offset += len(line)
    return None


def title_from_markdown(content: str) -> str | None:
    span = title_heading_span(content)
    return content[span[0] : span[1]] if span else None


def replace_title_heading(content: str, title: str) -> str:
    """Replace the title heading; a note without one is returned unchanged."""
    clean = " ".join(title.split())
    span = title_heading_span(content)
    if not clean or span is None:
        return content
    return content[: span[0]] + clean + content[span[1] :]


def rewrite_internal_links(
    content: str,
    changes: Iterable[NoteLinkChange],
    other_note_keys: frozenset[str] | set[str] = frozenset(),
) -> str:
    """Point wikilinks at the new path or title of the changed notes.

    ``other_note_keys`` holds the lookup keys of every note that did not
    change. A title or file-name link that could also name one of them is
    ambiguous and stays as the author wrote it. Aliases and section anchors
    are preserved.
    """
    by_path: dict[str, str] = {}
    by_name: dict[str, str] = {}
    by_slug: dict[str, str] = {}
    for change in changes:
        if change.old_path != change.new_path:
            by_path[change.old_path] = change.new_path
            by_path[change.old_path.removesuffix(".md")] = change.new_path.removesuffix(
                ".md"
            )
        old_slug = PurePosixPath(change.old_path).stem
        new_slug = PurePosixPath(change.new_path).stem
        new_name = change.new_title
        if not new_name or _UNLINKABLE_TITLE.search(new_name):
            new_name = new_slug
        if old_slug != new_slug:
            by_slug[old_slug] = new_slug
            by_name.setdefault(note_lookup_key(old_slug), new_slug)
        if change.old_title and change.old_title != change.new_title:
            by_name[note_lookup_key(change.old_title)] = new_name
    by_name.pop("", None)

    def replace(match: re.Match[str]) -> str:
        inner = match.group(1)
        target = re.split(r"[|#]", inner, maxsplit=1)[0]
        clean = target.strip()
        replacement = by_path.get(clean)
        if (
            replacement is None
            and not clean.casefold().endswith(".md")
            and note_lookup_key(clean) not in other_note_keys
        ):
            replacement = by_slug.get(clean) or by_name.get(note_lookup_key(clean))
        if not replacement or replacement == clean:
            return match.group(0)
        return f"[[{target.replace(clean, replacement, 1)}{inner[len(target) :]}]]"

    return _WIKILINK.sub(replace, content)
