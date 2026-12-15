"""What each automatic agent does now, read from the job queue.

An agent is a name for a group of job types. Every state in the answer comes from
a real job or from the Worker heartbeat: nothing here is simulated for the screen.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from berrybrain_api.jobs import (
    CANCEL_REQUESTED,
    COMPLETED,
    DEAD_LETTER,
    FAILED,
    PENDING,
    RUNNING,
    normalize_utc,
    serialize_datetime,
    utc_now,
)
from berrybrain_api.models import (
    JobAttemptRecord,
    JobRecord,
    NoteRecord,
    WorkerStatus,
)

WORKER_OFFLINE_AFTER = timedelta(minutes=2)
_PAUSE_REPORT_SECONDS = 120.0


@dataclass(frozen=True)
class Agent:
    id: str
    name: str
    role: str
    job_types: tuple[str, ...]


AGENTS = (
    Agent(
        "reader",
        "Reader",
        "Reads, titles and files notes",
        (
            "PARSE_NOTE",
            "CLASSIFY_NOTE",
            "GENERATE_NOTE_TITLE",
            "EXTRACT_CONTEXT",
            "DETECT_TOPICS",
            "PROCESS_ATTACHMENT",
            "ORGANIZE_VAULT",
        ),
    ),
    Agent(
        "concepts",
        "Concept keeper",
        "Finds concepts and describes them",
        (
            "ASSIMILATE_NOTE",
            "EXTRACT_CONCEPTS",
            "EXTRACT_ENTITIES",
            "EXPAND_CONCEPT_TO_NOTE",
            "ENRICH_GRAPH_NODE",
            "GENERATE_NODE_SUMMARY",
        ),
    ),
    Agent(
        "memory",
        "Memory",
        "Indexes notes for search",
        (
            "GENERATE_EMBEDDING",
            "HIPP_INDEX",
            "HIPP_DELETE",
            "HIPP_RECONCILE",
            "HIPP_REBUILD",
        ),
    ),
    Agent(
        "connector",
        "Connector",
        "Links notes that belong together",
        (
            "FIND_CONNECTIONS",
            "GENERATE_INFERRED_CONNECTIONS",
            "REASON_GRAPH_CONNECTION",
        ),
    ),
    Agent(
        "cartographer",
        "Cartographer",
        "Draws the knowledge graph",
        (
            "EXPAND_KNOWLEDGE_GRAPH",
            "UPDATE_GRAPH_CLUSTERS",
            "UPDATE_GRAPH_STATS",
            "SYNC_HIPPORAG_GRAPH",
        ),
    ),
    Agent(
        "insight",
        "Insight finder",
        "Looks for patterns and gaps",
        (
            "GENERATE_INSIGHTS",
            "GENERATE_GRAPH_INSIGHTS",
            "CREATE_NOTE_FROM_INSIGHT",
        ),
    ),
    Agent(
        "judge",
        "Judge",
        "Checks the evidence of each result",
        ("JUDGE_ARTIFACT",),
    ),
    Agent(
        "researcher",
        "Researcher",
        "Compares the graph with web sources",
        ("RESEARCH_GRAPH", "VALIDATE_GRAPH_NODE_WITH_WEB"),
    ),
)

_AGENT_BY_TYPE = {
    job_type: agent.id for agent in AGENTS for job_type in agent.job_types
}

# The Worker says with each claim which jobs it leaves in the queue, while the
# Ollama server is off or AI setup is open. Only the last report matters.
_paused_types: frozenset[str] = frozenset()
_paused_reported_at = 0.0


def report_paused_types(job_types: set[str]) -> None:
    global _paused_types, _paused_reported_at
    _paused_types = frozenset(job_types)
    _paused_reported_at = time.monotonic()


def paused_types() -> frozenset[str]:
    if time.monotonic() - _paused_reported_at > _PAUSE_REPORT_SECONDS:
        return frozenset()
    return _paused_types


def live_agents(session: Session) -> dict[str, Any]:
    now = utc_now()
    worker = session.execute(
        select(WorkerStatus).order_by(WorkerStatus.id.desc()).limit(1)
    ).scalar_one_or_none()
    heartbeat = normalize_utc(worker.last_heartbeat) if worker else None
    online = heartbeat is not None and now - heartbeat <= WORKER_OFFLINE_AFTER

    queued = dict(
        session.execute(
            select(JobRecord.type, func.count())
            .where(JobRecord.status == PENDING)
            .group_by(JobRecord.type)
        ).all()
    )
    since = now - timedelta(hours=24)
    finished: dict[str, dict[str, Any]] = {}
    for job_type, status, count, last in session.execute(
        select(
            JobRecord.type,
            JobRecord.status,
            func.count(),
            func.max(JobRecord.completed_at),
        )
        .where(
            JobRecord.status.in_([COMPLETED, FAILED, DEAD_LETTER]),
            JobRecord.completed_at >= since,
        )
        .group_by(JobRecord.type, JobRecord.status)
    ):
        agent = finished.setdefault(
            _AGENT_BY_TYPE.get(job_type, "reader"),
            {"completed": 0, "failed": 0, "last": None},
        )
        agent["completed" if status == COMPLETED else "failed"] += count
        if status == COMPLETED and last is not None:
            agent["last"] = max(agent["last"] or last, last)

    running = _running_jobs(session, now)
    paused = paused_types()
    agents = []
    for agent in AGENTS:
        jobs = [job for job in running if job["type"] in agent.job_types]
        waiting = sum(queued.get(job_type, 0) for job_type in agent.job_types)
        held = sum(
            queued.get(job_type, 0)
            for job_type in agent.job_types
            if job_type in paused
        )
        done = finished.get(agent.id, {"completed": 0, "failed": 0, "last": None})
        if not online:
            state = "offline"
        elif jobs:
            state = "working"
        elif waiting and held == waiting:
            state = "paused"
        elif waiting:
            state = "waiting"
        else:
            state = "idle"
        agents.append(
            {
                "id": agent.id,
                "name": agent.name,
                "role": agent.role,
                "state": state,
                "jobs": jobs if online else [],
                "queued": waiting,
                "completedLastDay": done["completed"],
                "failedLastDay": done["failed"],
                "lastCompletedAt": serialize_datetime(done["last"]),
            }
        )
    return {
        "agents": agents,
        "worker": {
            "online": online,
            "lastHeartbeatAt": serialize_datetime(heartbeat),
        },
        "working": len(running) if online else 0,
        "queued": sum(queued.values()),
    }


def _running_jobs(session: Session, now: datetime) -> list[dict[str, Any]]:
    rows = session.execute(
        select(
            JobRecord.id,
            JobRecord.type,
            JobRecord.note_id,
            JobRecord.note_path,
            JobRecord.started_at,
        )
        .where(JobRecord.status.in_([RUNNING, CANCEL_REQUESTED]))
        .order_by(JobRecord.started_at, JobRecord.id)
        .limit(50)
    ).all()
    if not rows:
        return []
    titles = dict(
        session.execute(
            select(NoteRecord.id, NoteRecord.title).where(
                NoteRecord.id.in_({row.note_id for row in rows})
            )
        ).all()
    )
    attempts = {
        attempt.job_id: attempt
        for attempt in session.execute(
            select(
                JobAttemptRecord.job_id,
                JobAttemptRecord.stage,
                JobAttemptRecord.resolved_provider,
                JobAttemptRecord.resolved_model,
            )
            .where(JobAttemptRecord.job_id.in_([row.id for row in rows]))
            .order_by(JobAttemptRecord.id)
        )
    }
    jobs = []
    for row in rows:
        attempt = attempts.get(row.id)
        started = normalize_utc(row.started_at)
        jobs.append(
            {
                "id": row.id,
                "type": row.type,
                "noteTitle": titles.get(row.note_id) or "",
                "notePath": row.note_path,
                "stage": attempt.stage if attempt else "",
                "provider": attempt.resolved_provider if attempt else "",
                "model": attempt.resolved_model if attempt else "",
                "startedAt": serialize_datetime(row.started_at),
                "elapsedSeconds": max(0, int((now - started).total_seconds()))
                if started
                else 0,
            }
        )
    return jobs


AGENT_BY_ID = {agent.id: agent for agent in AGENTS}
_FINISHED = (COMPLETED, FAILED, DEAD_LETTER)


def _attempts_by_job(session: Session, job_ids: list[int]) -> dict[int, Any]:
    """The last attempt of each job: its stage, provider, model and error."""
    if not job_ids:
        return {}
    rows = session.execute(
        select(
            JobAttemptRecord.job_id,
            JobAttemptRecord.stage,
            JobAttemptRecord.resolved_provider,
            JobAttemptRecord.resolved_model,
            JobAttemptRecord.error_code,
        )
        .where(JobAttemptRecord.job_id.in_(job_ids))
        .order_by(JobAttemptRecord.id)
    )
    return {row.job_id: row for row in rows}


def _note_titles(session: Session, note_ids: set[int]) -> dict[int, str]:
    note_ids = {note_id for note_id in note_ids if note_id}
    if not note_ids:
        return {}
    return dict(
        session.execute(
            select(NoteRecord.id, NoteRecord.title).where(NoteRecord.id.in_(note_ids))
        ).all()
    )


def _run(job: Any, attempt: Any, titles: dict[int, str], now: datetime) -> dict:
    started = normalize_utc(job.started_at) if job.started_at else None
    finished = normalize_utc(job.completed_at) if job.completed_at else None
    duration = None
    if started is not None:
        duration = int(((finished or now) - started).total_seconds() * 1000)
    error = (job.error_message or "").strip()
    return {
        "id": job.id,
        "agent": _AGENT_BY_TYPE.get(job.type, "reader"),
        "type": job.type,
        "status": job.status,
        "noteId": job.note_id or None,
        "noteTitle": titles.get(job.note_id) or "",
        "notePath": job.note_path,
        "stage": attempt.stage if attempt else "",
        "provider": attempt.resolved_provider if attempt else "",
        "model": attempt.resolved_model if attempt else "",
        "createdAt": serialize_datetime(job.created_at),
        "startedAt": serialize_datetime(job.started_at),
        "finishedAt": serialize_datetime(job.completed_at),
        "durationMs": max(0, duration) if duration is not None else None,
        "error": error[:240] if job.status in (FAILED, DEAD_LETTER) else "",
    }


def agent_runs(
    session: Session, *, minutes: int = 60, limit: int = 120
) -> dict[str, Any]:
    """The runs of every agent that started in the last minutes, newest first.

    A run is one job. Runs of the same note follow each other from agent to agent,
    so the screen can draw the path of a note through the pipeline.
    """
    now = utc_now()
    since = now - timedelta(minutes=minutes)
    jobs = session.scalars(
        select(JobRecord)
        .where(
            (JobRecord.started_at >= since.replace(tzinfo=None))
            | JobRecord.status.in_([RUNNING, CANCEL_REQUESTED])
        )
        .where(JobRecord.started_at.is_not(None))
        .order_by(JobRecord.started_at.desc(), JobRecord.id.desc())
        .limit(limit)
    ).all()
    attempts = _attempts_by_job(session, [job.id for job in jobs])
    titles = _note_titles(session, {job.note_id for job in jobs})
    return {
        "now": serialize_datetime(now),
        "since": serialize_datetime(since),
        "agents": [
            {"id": agent.id, "name": agent.name, "role": agent.role} for agent in AGENTS
        ],
        "runs": [_run(job, attempts.get(job.id), titles, now) for job in jobs],
    }


def agent_details(session: Session, agent_id: str) -> dict[str, Any] | None:
    """Everything about one agent: what it does now, what waits, what it did."""
    agent = AGENT_BY_ID.get(agent_id)
    if agent is None:
        return None
    now = utc_now()
    live = next(
        item for item in live_agents(session)["agents"] if item["id"] == agent_id
    )
    types = list(agent.job_types)
    queue = session.scalars(
        select(JobRecord)
        .where(JobRecord.status == PENDING, JobRecord.type.in_(types))
        .order_by(JobRecord.created_at, JobRecord.id)
        .limit(8)
    ).all()
    recent = session.scalars(
        select(JobRecord)
        .where(JobRecord.status.in_(_FINISHED), JobRecord.type.in_(types))
        .order_by(JobRecord.completed_at.desc(), JobRecord.id.desc())
        .limit(25)
    ).all()
    since = (now - timedelta(hours=24)).replace(tzinfo=None)
    day = session.execute(
        select(
            JobRecord.type,
            JobRecord.status,
            JobRecord.started_at,
            JobRecord.completed_at,
        ).where(
            JobRecord.status.in_(_FINISHED),
            JobRecord.type.in_(types),
            JobRecord.completed_at >= since,
        )
    ).all()
    durations = sorted(
        (
            normalize_utc(row.completed_at) - normalize_utc(row.started_at)
        ).total_seconds()
        for row in day
        if row.started_at and row.completed_at and row.status == COMPLETED
    )
    by_type: dict[str, int] = {}
    for row in day:
        by_type[row.type] = by_type.get(row.type, 0) + 1
    models: dict[tuple[str, str], int] = {}
    for provider, model, count in session.execute(
        select(
            JobAttemptRecord.resolved_provider,
            JobAttemptRecord.resolved_model,
            func.count(),
        )
        .where(
            JobAttemptRecord.job_type.in_(types), JobAttemptRecord.started_at >= since
        )
        .group_by(JobAttemptRecord.resolved_provider, JobAttemptRecord.resolved_model)
    ):
        if model:
            models[(provider, model)] = models.get((provider, model), 0) + count
    attempts = _attempts_by_job(session, [job.id for job in recent])
    titles = _note_titles(session, {job.note_id for job in [*queue, *recent]})
    completed = sum(1 for row in day if row.status == COMPLETED)
    return {
        **live,
        "jobTypes": types,
        "queue": [
            {
                "id": job.id,
                "type": job.type,
                "noteTitle": titles.get(job.note_id) or "",
                "notePath": job.note_path,
                "createdAt": serialize_datetime(job.created_at),
            }
            for job in queue
        ],
        "recent": [_run(job, attempts.get(job.id), titles, now) for job in recent],
        "lastDay": {
            "completed": completed,
            "failed": len(day) - completed,
            "medianSeconds": durations[len(durations) // 2] if durations else None,
            "byType": dict(sorted(by_type.items(), key=lambda item: -item[1])),
            "models": [
                {"provider": provider, "model": model, "runs": count}
                for (provider, model), count in sorted(
                    models.items(), key=lambda item: -item[1]
                )
            ],
        },
    }
