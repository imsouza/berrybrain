"""Tokens that the provider reports for the worker's own model calls."""

from __future__ import annotations

import math
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from contextvars import ContextVar
from dataclasses import dataclass

import httpx


@dataclass
class TokenUsage:
    input_tokens: int | None = None
    output_tokens: int | None = None
    cost_usd: float = 0.0


_current_usage: ContextVar[TokenUsage | None] = ContextVar("token_usage", default=None)


@contextmanager
def collect_usage() -> Iterator[TokenUsage]:
    usage = TokenUsage()
    token = _current_usage.set(usage)
    try:
        yield usage
    finally:
        _current_usage.reset(token)


def record_response_usage(payload: object) -> None:
    """Read the usage of an OpenAI-compatible or Ollama response."""
    usage = _current_usage.get()
    if usage is None or not isinstance(payload, dict):
        return
    reported = payload.get("usage")
    if isinstance(reported, dict):
        usage.input_tokens = _add(usage.input_tokens, reported.get("prompt_tokens"))
        usage.output_tokens = _add(
            usage.output_tokens, reported.get("completion_tokens")
        )
        usage.cost_usd += _number(reported.get("cost")) or 0.0
    else:
        usage.input_tokens = _add(usage.input_tokens, payload.get("prompt_eval_count"))
        usage.output_tokens = _add(usage.output_tokens, payload.get("eval_count"))


async def report_usage(
    client: httpx.AsyncClient,
    api_url: str,
    usage: TokenUsage,
    *,
    capability: str,
    provider: str,
    model: str,
    task: str,
    remote: bool,
    succeeded: bool,
    latency_ms: int,
    input_characters: int = 0,
    output_characters: int = 0,
) -> None:
    """Add the call to the ledger. Accounting never stops the work itself."""
    with suppress(Exception):
        await client.post(
            f"{api_url}/api/v1/ai/usage",
            json={
                "capability": capability,
                "provider": provider[:80],
                "model": model[:160],
                "task": task[:80],
                "remote": remote,
                "succeeded": succeeded,
                "latency_ms": latency_ms,
                "input_characters": input_characters,
                "output_characters": output_characters,
                "input_tokens": usage.input_tokens,
                "output_tokens": usage.output_tokens,
                "cost_usd": usage.cost_usd,
            },
        )


def _add(total: int | None, value: object) -> int | None:
    number = _number(value)
    return total if number is None else (total or 0) + int(number)


def _number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return float(value) if math.isfinite(value) and value >= 0 else None
