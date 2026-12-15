import unittest

from sqlalchemy import create_engine, text
from sqlalchemy.pool import StaticPool

from berrybrain_api import models  # noqa: F401  (registers the tables)
from berrybrain_api.database import Base, ensure_sqlite_columns

QUERIES = {
    "ix_connections_source_note_id": "SELECT id FROM connections WHERE source_note_id = 1",
    "ix_connections_target_note_id": "SELECT id FROM connections WHERE target_note_id = 1",
    "ix_notifications_read_at": "SELECT count(*) FROM notifications WHERE read_at IS NULL",
    "ix_insights_status": "SELECT id FROM insights WHERE status = 'suggested'",
}


class FilterIndexTest(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
        )
        Base.metadata.create_all(self.engine)

    def plans(self) -> dict[str, str]:
        with self.engine.connect() as connection:
            return {
                name: str(connection.execute(text(f"EXPLAIN QUERY PLAN {query}")).all())
                for name, query in QUERIES.items()
            }

    def test_a_new_database_reads_through_the_indexes(self):
        for name, plan in self.plans().items():
            self.assertIn(name, plan)

    def test_an_old_database_receives_the_indexes(self):
        with self.engine.begin() as connection:
            for name in QUERIES:
                connection.execute(text(f"DROP INDEX {name}"))
        ensure_sqlite_columns(self.engine)
        for name, plan in self.plans().items():
            self.assertIn(name, plan)


if __name__ == "__main__":
    unittest.main()
