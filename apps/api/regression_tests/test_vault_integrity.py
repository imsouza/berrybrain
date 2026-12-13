"""Vault content must survive renames, external edits and unreadable files."""

import atexit
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_sandbox = tempfile.TemporaryDirectory(prefix="berrybrain-vault-integrity-")
atexit.register(_sandbox.cleanup)
os.environ.update(
    {
        "BERRYBRAIN_PROJECT_ROOT": _sandbox.name,
        "BERRYBRAIN_DATABASE_URL": f"sqlite:///{_sandbox.name}/import-only.db",
        "BERRYBRAIN_VAULT_PATH": f"{_sandbox.name}/vault",
        "BERRYBRAIN_VAULT_WATCHER_ENABLED": "false",
        "BERRYBRAIN_ENABLE_DEFAULT_OWNER": "false",
        "BERRYBRAIN_LOG_PATH": f"{_sandbox.name}/logs",
    }
)

from sqlalchemy import create_engine, select  # noqa: E402
from sqlalchemy.orm import Session, sessionmaker  # noqa: E402

from berrybrain_api import config, note_links  # noqa: E402
from berrybrain_api.database import Base  # noqa: E402
from berrybrain_api.models import JobRecord, NoteRecord  # noqa: E402
from berrybrain_api.routers import folders, notes  # noqa: E402
from berrybrain_api.vault_scan import scan_vault  # noqa: E402


class VaultIntegrity(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=_sandbox.name)
        self.addCleanup(self.temp.cleanup)
        self.vault = Path(self.temp.name) / "vault"
        self.vault.mkdir()
        url = f"sqlite:///{self.temp.name}/test.db"
        self.engine = create_engine(url)
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        settings = config.Settings(
            _env_file=None, vault_path=self.vault, database_url=url
        )
        sessions = sessionmaker(self.engine, expire_on_commit=False)
        for target, value in (
            ("berrybrain_api.config.get_settings", lambda: settings),
            ("berrybrain_api.routers.notes.get_settings", lambda: settings),
            ("berrybrain_api.routers.folders.get_settings", lambda: settings),
            ("berrybrain_api.routers.notes.SessionLocal", sessions),
            ("berrybrain_api.routers.folders.SessionLocal", sessions),
        ):
            patcher = patch(target, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def write(self, path, content):
        target = self.vault / path
        target.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(content, bytes):
            target.write_bytes(content)
        else:
            target.write_text(content, encoding="utf-8")
        return target

    def scan(self):
        with Session(self.engine) as session:
            return scan_vault(session, self.vault)

    def record(self, path):
        with Session(self.engine) as session:
            return session.scalar(select(NoteRecord).where(NoteRecord.path == path))

    def rename(self, path, title, **options):
        return notes.rename_note_endpoint(
            path, notes.RenameNoteRequest(title=title, **options)
        )

    def test_rename_keeps_unsynced_external_edits_of_linking_notes(self):
        self.write("inbox/target.md", "# Target\n\nBody.")
        linking = self.write("inbox/linking.md", "# Linking\n\n[[inbox/target.md]]")
        self.scan()
        linking.write_text(
            "# Linking\n\n[[inbox/target.md]]\n\nWritten in another editor.",
            encoding="utf-8",
        )

        self.rename("inbox/target.md", "Renamed target")

        self.assertEqual(
            linking.read_text(encoding="utf-8"),
            "# Linking\n\n[[inbox/renamed-target.md]]\n\nWritten in another editor.",
        )
        self.assertIn(
            "Written in another editor.", self.record("inbox/linking.md").content
        )

    def test_move_and_folder_rename_keep_unsynced_external_edits(self):
        self.write("inbox/target.md", "# Target\n\nBody.")
        self.write("projects/old/deep.md", "# Deep\n\nBody.")
        linking = self.write(
            "inbox/linking.md",
            "# Linking\n\n[[inbox/target.md]] [[projects/old/deep.md#Part|deep]]",
        )
        self.scan()
        with linking.open("a", encoding="utf-8") as stream:
            stream.write("\nexternal")

        notes.move_note_endpoint(
            "inbox/target.md", notes.MoveNoteRequest(folder="permanent")
        )
        folders.rename_folder("projects/old", {"name": "new"})

        self.assertEqual(
            linking.read_text(encoding="utf-8"),
            "# Linking\n\n[[permanent/target.md]] [[projects/new/deep.md#Part|deep]]"
            "\nexternal",
        )

    def test_rename_updates_heading_title_and_every_link_form(self):
        self.write("inbox/fisica.md", "---\ntag: x\n---\n# Física\n\nSee [[Física]].")
        linking = self.write(
            "inbox/linking.md",
            "# Linking\n\n[[Física]] [[física|alias]] [[fisica#Parte]] "
            "[[inbox/fisica.md]] [[Outra]]",
        )
        self.scan()

        result = self.rename("inbox/fisica.md", "Física Moderna")

        renamed = (self.vault / "inbox/fisica-moderna.md").read_text(encoding="utf-8")
        self.assertEqual(
            renamed,
            "---\ntag: x\n---\n# Física Moderna\n\nSee [[Física Moderna]].",
        )
        self.assertEqual(result["content"], renamed)
        self.assertEqual(self.record("inbox/fisica-moderna.md").title, "Física Moderna")
        self.assertEqual(
            linking.read_text(encoding="utf-8"),
            "# Linking\n\n[[Física Moderna]] [[Física Moderna|alias]] "
            "[[fisica-moderna#Parte]] [[inbox/fisica-moderna.md]] [[Outra]]",
        )

    def test_ambiguous_title_links_are_left_to_the_author(self):
        self.write("inbox/plan.md", "# Plan\n\nFirst.")
        self.write("study/plan.md", "# Plan\n\nSecond.")
        linking = self.write("inbox/linking.md", "# L\n\n[[Plan]] [[inbox/plan.md]]")
        self.scan()

        self.rename("inbox/plan.md", "Roadmap")

        self.assertEqual(
            linking.read_text(encoding="utf-8"),
            "# L\n\n[[Plan]] [[inbox/roadmap.md]]",
        )

    def test_automatic_rename_never_edits_the_note_text(self):
        content = "# Untitled\n\nText."
        self.write("inbox/untitled-note.md", content)
        self.scan()

        result = self.rename(
            "inbox/untitled-note.md", "Generated name", update_heading=False
        )

        self.assertEqual(result["path"], "inbox/generated-name.md")
        self.assertEqual(result["content"], content)

    def test_rename_preserves_line_endings_and_ignores_fenced_headings(self):
        self.write(
            "inbox/script.md",
            b"```sh\r\n# install\r\n```\r\n# Script\r\n\r\nBody\r\n",
        )
        self.scan()
        self.assertEqual(self.record("inbox/script.md").title, "Script")

        self.rename("inbox/script.md", "Setup")

        self.assertEqual(
            (self.vault / "inbox/setup.md").read_bytes(),
            b"```sh\r\n# install\r\n```\r\n# Setup\r\n\r\nBody\r\n",
        )

    def test_short_titles_resolve_to_their_own_note(self):
        self.assertNotEqual(
            note_links.note_lookup_key("AI"), note_links.note_lookup_key("ML")
        )
        self.assertNotEqual(
            note_links.note_lookup_key("v1.2"), note_links.note_lookup_key("v1.3")
        )

    def test_one_unreadable_note_does_not_stop_the_scan(self):
        self.write("inbox/a.md", "# A\n\nBody.")
        self.write("inbox/legacy.md", "# Legacy\n\nBody.")
        self.scan()
        self.write("inbox/legacy.md", "# Legacy\n\nAção".encode("latin-1"))
        self.write("inbox/new-latin.md", "# Nova\n\nAção".encode("latin-1"))
        self.write("inbox/z.md", "# Z\n\nBody.")

        with self.assertLogs("berrybrain_api.vault_scan", "WARNING") as logs:
            result = self.scan()

        self.assertEqual(result["created"], 1)
        self.assertEqual(result["deleted"], 0)
        self.assertEqual(result["unreadable"], 2)
        self.assertIsNotNone(self.record("inbox/z.md"))
        self.assertIn("Body.", self.record("inbox/legacy.md").content)
        self.assertIsNone(self.record("inbox/new-latin.md"))
        self.assertIn("inbox/legacy.md", "\n".join(logs.output))

        with self.assertRaises(notes.HTTPException) as failure:
            notes.read_note_endpoint("inbox/legacy.md")
        self.assertEqual(failure.exception.status_code, 422)

    def test_a_rename_elsewhere_ignores_an_unreadable_note(self):
        self.write("inbox/a.md", "# A\n\nBody.")
        self.scan()
        raw = "# L\n\n[[inbox/a.md]] ação".encode("latin-1")
        unreadable = self.write("inbox/legacy.md", raw)

        self.rename("inbox/a.md", "B")

        self.assertEqual(unreadable.read_bytes(), raw)

    def test_link_rewrite_queues_processing_for_the_linking_note(self):
        self.write("inbox/a.md", "# Alpha\n\nBody.")
        self.write("inbox/l.md", "# L\n\n[[Alpha]]")
        self.scan()
        with Session(self.engine) as session:
            session.query(JobRecord).delete()
            session.commit()

        self.rename("inbox/a.md", "Beta")

        with Session(self.engine) as session:
            paths = set(session.scalars(select(JobRecord.note_path)))
        self.assertEqual(paths, {"inbox/beta.md", "inbox/l.md"})


if __name__ == "__main__":
    unittest.main()
