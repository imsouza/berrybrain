import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from berrybrain_api import attachment_processing

DOCUMENT = (
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    "<w:body><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:body></w:document>"
)


class DocxExtractionLimitTest(unittest.TestCase):
    def write_docx(self, folder: str, text: str) -> Path:
        path = Path(folder) / "file.docx"
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("word/document.xml", DOCUMENT.format(text=text))
        return path

    def test_reads_the_text_of_a_normal_document(self):
        with tempfile.TemporaryDirectory() as folder:
            text, status, _message, _meta = attachment_processing._extract_docx_text(
                self.write_docx(folder, "Spaced repetition works.")
            )
        self.assertEqual(status, "completed")
        self.assertIn("Spaced repetition works.", text)

    def test_refuses_a_document_that_unpacks_beyond_the_limit(self):
        with tempfile.TemporaryDirectory() as folder:
            # Highly compressible text, as in a zip bomb: small on disk, large once unpacked.
            path = self.write_docx(folder, "a" * 4096)
            with mock.patch.object(attachment_processing, "MAX_DOCX_XML_BYTES", 1024):
                text, status, message, _meta = attachment_processing._extract_docx_text(
                    path
                )
        self.assertEqual(text, "")
        self.assertEqual(status, "failed")
        self.assertIn("was not extracted", message)


if __name__ == "__main__":
    unittest.main()
