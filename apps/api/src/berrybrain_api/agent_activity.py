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

# The Worker says with each claim which jobs it leaves in the queue while the
# computer with Ollama is off. Only the last report matters, so memory is enough.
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
