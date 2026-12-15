"""Vectors of recent search queries, kept in memory.

The same words give the same vector while the AI configuration does not change. A search that
repeats a recent query therefore does not call the embedding model again: on a small server a call
takes seconds, and on a cloud provider it costs money.
"""

from __future__ import annotations

import time
from collections import OrderedDict
from collections.abc import Callable, Mapping
from hashlib import sha256
from threading import Lock

MAX_ENTRIES = 256
TTL_SECONDS = 15 * 60

_entries: OrderedDict[str, tuple[float, list[float]]] = OrderedDict()
_lock = Lock()


def _key(config: Mapping[str, object], text: str) -> str:
    # The whole configuration is part of the key, so a new model, provider or address gives a new
    # vector. It is hashed: the key does not keep provider secrets readable in memory dumps.
    settings = repr(sorted((str(name), str(value)) for name, value in config.items()))
    return sha256(f"{settings}\0{text}".encode()).hexdigest()


def cached_query_embedding(
    config: Mapping[str, object],
    text: str,
    compute: Callable[[], list[float]],
    *,
    now: Callable[[], float] = time.monotonic,
) -> list[float]:
    """The vector of `text`, computed by `compute` only when it is not in memory."""
    key = _key(config, text)
    moment = now()
    with _lock:
        found = _entries.get(key)
        if found is not None and moment - found[0] < TTL_SECONDS:
            _entries.move_to_end(key)
            return list(found[1])
    # The model is called outside the lock: other searches do not wait for it.
    vector = compute()
    with _lock:
        _entries[key] = (moment, list(vector))
        _entries.move_to_end(key)
        while len(_entries) > MAX_ENTRIES:
            _entries.popitem(last=False)
    return vector


def clear() -> None:
    with _lock:
        _entries.clear()
