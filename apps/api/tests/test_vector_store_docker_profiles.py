import unittest
from pathlib import Path


class VectorStoreDockerProfilesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.compose = (
            Path(__file__).resolve().parents[3] / "docker-compose.yml"
        ).read_text(encoding="utf-8")

    def test_qdrant_profile_is_declared(self) -> None:
        self.assertIn("  qdrant:", self.compose)
        self.assertRegex(self.compose, r"qdrant/qdrant:v\d+\.\d+\.\d+\n")
        self.assertIn("vector-qdrant", self.compose)
        self.assertIn("qdrant_data:/qdrant/storage", self.compose)
        self.assertIn("${BERRYBRAIN_QDRANT_PORT:-6333}:6333", self.compose)

    def test_chroma_profile_is_declared(self) -> None:
        self.assertIn("  chroma:", self.compose)
        self.assertRegex(self.compose, r"chromadb/chroma:\d+\.\d+\.\d+\n")
        self.assertIn("vector-chroma", self.compose)
        # The image saves its data in /data (persist_path in its /config.yaml).
        self.assertIn("chroma_data:/data", self.compose)
        self.assertIn("${BERRYBRAIN_CHROMA_PORT:-8001}:8000", self.compose)

    def test_every_image_has_a_fixed_version(self):
        self.assertNotIn(":latest", self.compose)


if __name__ == "__main__":
    unittest.main()
