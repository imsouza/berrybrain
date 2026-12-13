from __future__ import annotations

from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from berrybrain_api.ai_configuration import load_configuration
from berrybrain_api.artifact_state import (
    processable_edge_clause,
    processable_node_clause,
)
from berrybrain_api.job_contracts import artifact_version, judge_artifact_payload
from berrybrain_api.jobs import (
    GENERATE_GRAPH_INSIGHTS,
    PENDING,
    RUNNING,
    UPDATE_GRAPH_CLUSTERS,
    UPDATE_GRAPH_STATS,
    create_job,
    enqueue_job,
)
from berrybrain_api.judge_inputs import artifacts_to_judge, has_exhausted_job
from berrybrain_api.models import (
    GraphEdgeRecord,
    GraphNodeRecord,
    JobRecord,
    SettingRecord,
)
from berrybrain_api.semantic_enrichment import queue_node_enrichment


def ensure_agent_monitoring(session: Session) -> dict:
    """Schedule due cognitive maintenance from the worker heartbeat."""
    now = datetime.now(UTC)
    graph_exists = session.scalar(
        select(GraphNodeRecord.id)
        .where(
            processable_node_clause(),
        )
        .limit(1)
    )
    if graph_exists is None:
        return {"status": "idle", "jobs": []}

    queued: list[dict] = []
    cluster_job = _ensure_due_job(
        session,
        UPDATE_GRAPH_CLUSTERS,
        now=now,
        interval=timedelta(hours=6),
        trigger="agent_monitor",
    )
    if cluster_job is not None:
        queued.append({"type": cluster_job.type, "id": cluster_job.id})

    stats_job = _ensure_due_job(
        session,
        UPDATE_GRAPH_STATS,
        now=now,
        interval=timedelta(hours=1),
        trigger="agent_monitor",
    )
    if stats_job is not None:
        queued.append({"type": stats_job.type, "id": stats_job.id})

    configuration = load_configuration(session)
    if configuration is None or not configuration.validated_at:
        return {"status": "monitoring", "jobs": queued, "ai": "not_configured"}

    insight_hours = _bounded_int(
        _setting_value(session, "insights_auto_interval_hours", "24"),
        minimum=1,
        maximum=168,
        fallback=24,
    )
    insight_job = _ensure_due_job(
        session,
        GENERATE_GRAPH_INSIGHTS,
        now=now,
        interval=timedelta(hours=insight_hours),
        trigger="agent_monitor",
    )
    if insight_job is not None:
        queued.append({"type": insight_job.type, "id": insight_job.id})

    for artifact_type, model, limit, conditions in (
        (
            "node",
            GraphNodeRecord,
            3,
            (GraphNodeRecord.created_by == "ai", processable_node_clause()),
        ),
        (
            "edge",
            GraphEdgeRecord,
            5,
            (
                GraphEdgeRecord.created_by.in_(("ai", "system")),
                processable_edge_clause(),
            ),
        ),
    ):
        for artifact in artifacts_to_judge(
            session, artifact_type, model, *conditions, limit=limit
        ):
            payload = judge_artifact_payload(
                session,
                artifact_type,
                artifact.id,
                artifact_version(artifact.updated_at or now),
            )
            if has_exhausted_job(session, payload["idempotency_key"]):
                continue
            job = enqueue_job(
                session, "JUDGE_ARTIFACT", payload, priority=20, max_attempts=2
            )
            queued.append(
                {"type": job.type, "id": job.id, f"{artifact_type}Id": artifact.id}
            )
    session.commit()

    candidates = list(
        session.execute(
            select(GraphNodeRecord)
            .where(
                GraphNodeRecord.type != "note",
                processable_node_clause(),
                (
                    GraphNodeRecord.semantic_state.in_(["pending", "stale"])
                    | (GraphNodeRecord.ai_summary == "")
                ),
            )
            .order_by(GraphNodeRecord.updated_at.asc(), GraphNodeRecord.id.asc())
            .limit(3)
        ).scalars()
    )
    for node in candidates:
        job, created = queue_node_enrichment(
            session,
            node,
            configuration=configuration,
        )
        if created:
            queued.append({"type": job.type, "id": job.id, "nodeId": node.id})

    if (
        _setting_value(session, "research_mode_enabled", "false").lower() == "true"
        and _setting_value(session, "remote_content_consent", "false").lower() == "true"
    ):
        from berrybrain_api.graph_research import create_research_run
        from berrybrain_api.models import GraphResearchRunRecord

        latest_run = session.execute(
            select(GraphResearchRunRecord)
            .order_by(GraphResearchRunRecord.created_at.desc())
            .limit(1)
        ).scalar_one_or_none()
        run_due = True
        if latest_run is not None:
            if latest_run.status in {"pending", "running"}:
                run_due = False
            elif latest_run.created_at is not None:
                latest_at = latest_run.created_at
                if latest_at.tzinfo is None:
                    latest_at = latest_at.replace(tzinfo=UTC)
                if now - latest_at < timedelta(hours=insight_hours):
                    run_due = False
        if run_due:
            needs_web_research = session.scalar(
                select(GraphNodeRecord.id)
                .where(
                    processable_node_clause(),
                    GraphNodeRecord.validation_status.in_(
                        ("unvalidated", "needs_review", "conflict_found")
                    ),
                )
                .limit(1)
            )
            if needs_web_research is not None:
                run = create_research_run(session)
                queued.append({"type": "RESEARCH_GRAPH", "researchRunId": run.id})

    return {"status": "monitoring", "jobs": queued, "ai": "active"}


def _ensure_due_job(
    session: Session,
    job_type: str,
    *,
    now: datetime,
    interval: timedelta,
    trigger: str,
) -> JobRecord | None:
    active = (
        session.execute(
            select(JobRecord).where(
                JobRecord.type == job_type,
                JobRecord.status.in_([PENDING, RUNNING]),
            )
        )
        .scalars()
        .first()
    )
    if active is not None:
        return None
    latest = session.execute(
        select(JobRecord)
        .where(JobRecord.type == job_type)
        .order_by(JobRecord.created_at.desc())
        .limit(1)
    ).scalar_one_or_none()
    if latest is not None and latest.created_at is not None:
        latest_at = latest.created_at
        if latest_at.tzinfo is None:
            latest_at = latest_at.replace(tzinfo=UTC)
        if now - latest_at < interval:
            return None
    interval_seconds = max(1, int(interval.total_seconds()))
    slot = int(now.timestamp() // interval_seconds)
    return create_job(
        session,
        job_type,
        {
            "trigger": trigger,
            "idempotency_key": f"{trigger}:{job_type.lower()}:{slot}",
        },
        max_attempts=2,
    )


def _setting_value(session: Session, key: str, default: str) -> str:
    row = session.execute(
        select(SettingRecord).where(SettingRecord.key == key)
    ).scalar_one_or_none()
    return row.value if row and row.value != "" else default


def _bounded_int(
    raw: str,
    *,
    minimum: int,
    maximum: int,
    fallback: int,
) -> int:
    try:
        return max(minimum, min(maximum, int(raw)))
    except ValueError:
        return fallback
