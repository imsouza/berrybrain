"""Tokens and cost of model calls.

Only the provider knows how many tokens it billed, so nothing is estimated here:
a call without reported usage counts as unmeasured. Prices change often, so the
owner enters them; they are applied when the report is read.
"""

from __future__ import annotations

import json
import math
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from berrybrain_api.models import ModelInvocationRecord, SettingRecord
from berrybrain_api.settings_store import set_setting

MODEL_PRICES_KEY = "ai_model_prices_v1"
MAX_PRICED_MODELS = 200


@dataclass
class TokenUsage:
    input_tokens: int | None = None
    output_tokens: int | None = None
    cost_usd: float = 0.0

    def add(
        self, input_tokens: object, output_tokens: object, cost: object = None
    ) -> None:
        """Add one response: a retried call is billed for each response."""
        if (value := _count(input_tokens)) is not None:
            self.input_tokens = (self.input_tokens or 0) + value
        if (value := _count(output_tokens)) is not None:
            self.output_tokens = (self.output_tokens or 0) + value
        if (
            isinstance(cost, int | float)
            and not isinstance(cost, bool)
            and math.isfinite(cost)
            and cost > 0
        ):
            self.cost_usd += float(cost)


_current_usage: ContextVar[TokenUsage | None] = ContextVar(
    "model_call_usage", default=None
)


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
        usage.add(
            reported.get("prompt_tokens"),
            reported.get("completion_tokens"),
            reported.get("cost"),
        )
    elif "prompt_eval_count" in payload or "eval_count" in payload:
        usage.add(payload.get("prompt_eval_count"), payload.get("eval_count"))


def load_model_prices(session: Session) -> dict[str, dict[str, float]]:
    row = session.scalar(
        select(SettingRecord).where(SettingRecord.key == MODEL_PRICES_KEY)
    )
    try:
        stored = json.loads(row.value) if row else {}
    except json.JSONDecodeError:
        return {}
    return normalize_model_prices(stored, strict=False)


def save_model_prices(
    session: Session, prices: dict[str, Any]
) -> dict[str, dict[str, float]]:
    normalized = normalize_model_prices(prices, strict=True)
    set_setting(session, MODEL_PRICES_KEY, json.dumps(normalized, sort_keys=True))
    return normalized


def normalize_model_prices(
    prices: object, *, strict: bool
) -> dict[str, dict[str, float]]:
    """``{model: {input, output}}`` in US dollars per million tokens."""
    if not isinstance(prices, dict) or len(prices) > MAX_PRICED_MODELS:
        if strict:
            raise ValueError("Prices must be an object with up to 200 models")
        return {}
    result: dict[str, dict[str, float]] = {}
    for model, price in prices.items():
        name = str(model).strip()[:160]
        values = price if isinstance(price, dict) else {}
        pair = {key: values.get(key, 0) for key in ("input", "output")}
        if not name or any(
            isinstance(value, bool)
            or not isinstance(value, int | float)
            or not math.isfinite(value)
            or not 0 <= value <= 10_000
            for value in pair.values()
        ):
            if strict:
                raise ValueError(f"Invalid price for {name or 'an unnamed model'}")
            continue
        result[name] = {key: float(value) for key, value in pair.items()}
    return result


def usage_report(session: Session, *, days: int = 30) -> dict[str, Any]:
    """Use per model and per task since ``days`` ago, and the cost that is known."""
    since = datetime.now(UTC) - timedelta(days=days)
    record = ModelInvocationRecord
    prices = load_model_prices(session)
    has_tokens = record.input_tokens.is_not(None) | record.output_tokens.is_not(None)
    unpriced = record.estimated_cost_usd == 0
    day = func.date(record.started_at)
    rows = session.execute(
        select(
            record.model,
            record.prompt_version,
            record.capability,
            record.remote,
            day,
            func.count(record.id),
            func.sum(case((record.status == "failed", 1), else_=0)),
            func.sum(case((has_tokens, 1), else_=0)),
            func.sum(func.coalesce(record.input_tokens, 0)),
            func.sum(func.coalesce(record.output_tokens, 0)),
            func.sum(record.estimated_cost_usd),
            func.sum(case((unpriced, func.coalesce(record.input_tokens, 0)), else_=0)),
            func.sum(case((unpriced, func.coalesce(record.output_tokens, 0)), else_=0)),
            func.sum(
                case((~has_tokens & unpriced & (record.status != "failed"), 1), else_=0)
            ),
        )
        .where(record.started_at >= since)
        .group_by(
            record.model, record.prompt_version, record.capability, record.remote, day
        )
    ).all()
    total = _bucket()
    by_model: dict[str, dict[str, Any]] = {}
    by_task: dict[str, dict[str, Any]] = {}
    by_day: dict[str, dict[str, Any]] = {}
    unpriced_models: set[str] = set()
    for row in rows:
        model, version, capability, remote, date, calls, failed, measured = row[:8]
        tokens_in, tokens_out, reported, open_in, open_out, uncounted = row[8:]
        price = prices.get(model)
        if not remote:
            cost: float | None = 0.0
        elif price is not None:
            cost = (
                reported
                + (open_in * price["input"] + open_out * price["output"]) / 1_000_000
            )
        elif open_in or open_out:
            cost = None
            unpriced_models.add(model)
        else:
            cost = float(reported)
        task = _task_name(version, capability)
        for bucket in (
            total,
            by_model.setdefault(model or "unknown", _bucket(remote=bool(remote))),
            by_task.setdefault(task, _bucket()),
            by_day.setdefault(str(date), _bucket()),
        ):
            bucket["calls"] += int(calls)
            # Where the tokens went: this computer, or a provider that bills them.
            side = "cloud" if remote else "local"
            bucket[f"{side}Calls"] += int(calls)
            bucket[f"{side}Tokens"] += int(tokens_in or 0) + int(tokens_out or 0)
            bucket["failed"] += int(failed or 0)
            bucket["measuredCalls"] += int(measured or 0)
            bucket["inputTokens"] += int(tokens_in or 0)
            bucket["outputTokens"] += int(tokens_out or 0)
            # A cloud call without a token count has a cost that nobody knows.
            if cost is None or (remote and uncounted):
                bucket["costComplete"] = False
            if cost is not None:
                bucket["costUsd"] = round(bucket["costUsd"] + cost, 6)
    return {
        "days": days,
        "since": since.isoformat(),
        "total": total,
        "models": _ranked(by_model),
        "tasks": _ranked(by_task),
        "daily": [{"name": name, **by_day[name]} for name in sorted(by_day)],
        "prices": prices,
        "unpricedModels": sorted(unpriced_models),
    }


def _bucket(**extra: Any) -> dict[str, Any]:
    return {
        "calls": 0,
        "failed": 0,
        "measuredCalls": 0,
        "inputTokens": 0,
        "outputTokens": 0,
        "costUsd": 0.0,
        "costComplete": True,
        "localCalls": 0,
        "localTokens": 0,
        "cloudCalls": 0,
        "cloudTokens": 0,
        **extra,
    }


def _ranked(buckets: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {"name": name, **bucket}
        for name, bucket in sorted(
            buckets.items(),
            key=lambda item: (
                -(item[1]["inputTokens"] + item[1]["outputTokens"]),
                -item[1]["calls"],
                item[0],
            ),
        )
    ]


def _task_name(prompt_version: str, capability: str) -> str:
    """``artifact-judge.v3.md`` and ``artifact-judge.v2.md`` are one task."""
    name = prompt_version.removesuffix(".md")
    head, separator, tail = name.rpartition(".v")
    if separator and tail.replace(".", "").isdigit():
        name = head
    return name or capability or "unknown"


def _count(value: object) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return int(value) if math.isfinite(value) and value >= 0 else None
