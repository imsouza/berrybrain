import unittest

from berrybrain_api import query_embedding_cache as cache


class QueryEmbeddingCacheTest(unittest.TestCase):
    def setUp(self):
        cache.clear()
        self.calls = 0

    def compute(self):
        self.calls += 1
        return [0.1, 0.2, float(self.calls)]

    def test_repeated_query_calls_the_model_once(self):
        config = {"embedding_model": "nomic"}
        first = cache.cached_query_embedding(config, "graph theory", self.compute)
        second = cache.cached_query_embedding(config, "graph theory", self.compute)
        self.assertEqual(self.calls, 1)
        self.assertEqual(first, second)

    def test_a_returned_vector_cannot_change_the_cache(self):
        config = {"embedding_model": "nomic"}
        cache.cached_query_embedding(config, "q", self.compute).append(9.0)
        self.assertEqual(
            len(cache.cached_query_embedding(config, "q", self.compute)), 3
        )

    def test_new_configuration_or_text_computes_again(self):
        cache.cached_query_embedding({"embedding_model": "a"}, "q", self.compute)
        cache.cached_query_embedding({"embedding_model": "b"}, "q", self.compute)
        cache.cached_query_embedding({"embedding_model": "b"}, "other", self.compute)
        self.assertEqual(self.calls, 3)

    def test_old_entries_expire(self):
        clock = [100.0]
        config = {"embedding_model": "nomic"}
        cache.cached_query_embedding(config, "q", self.compute, now=lambda: clock[0])
        clock[0] += cache.TTL_SECONDS + 1
        cache.cached_query_embedding(config, "q", self.compute, now=lambda: clock[0])
        self.assertEqual(self.calls, 2)

    def test_size_is_bounded_and_the_oldest_leaves_first(self):
        config = {"embedding_model": "nomic"}
        for index in range(cache.MAX_ENTRIES + 1):
            cache.cached_query_embedding(config, f"q{index}", self.compute)
        self.assertEqual(len(cache._entries), cache.MAX_ENTRIES)
        cache.cached_query_embedding(config, "q0", self.compute)
        self.assertEqual(self.calls, cache.MAX_ENTRIES + 2)

    def test_failures_are_not_kept(self):
        def broken():
            raise RuntimeError("model offline")

        with self.assertRaises(RuntimeError):
            cache.cached_query_embedding({}, "q", broken)
        cache.cached_query_embedding({}, "q", self.compute)
        self.assertEqual(self.calls, 1)


if __name__ == "__main__":
    unittest.main()
