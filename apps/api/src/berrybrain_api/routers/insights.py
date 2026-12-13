import json
import re
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy.orm import Session

from berrybrain_api.automation_logs import create_automation_log
from berrybrain_api.cognitive_layer import answer_cognitive_query
from berrybrain_api.confidence import parse_unit_confidence
from berrybrain_api.config import get_settings
from berrybrain_api.database import SessionLocal, get_session
from berrybrain_api.graph_inference_service import (
    create_insight_from_persisted_inference,
    persist_graph_inference,
    request_inference_owner_id,
)
from berrybrain_api.insight_lifecycle import minimum_support
from berrybrain_api.jobs import GENERATE_GRAPH_INSIGHTS, create_job
from berrybrain_api.learning import record_learning_event
from berrybrain_api.models import InsightRecord, JobRecord, NoteRecord
from berrybrain_api.second_brain import _generate_graph_insights
from berrybrain_api.services import (
    create_insight,
    dismiss_insight,
    get_active_insights,
    serialize_insight,
)

router = APIRouter(prefix="/api/v1/insights", tags=["insights"])


class SyncInsightsRequest(BaseModel):
    payload: dict


class InferenceInsightRequest(BaseModel):
    inferenceId: int | None = None
    question: str = ""
    inference: dict | None = None


VALID_INSIGHT_TYPES = {
    "knowledge_gap",
    "new_connection",
    "recurring_concept",
    "weak_concept",
    "central_concept",
    "isolated_note",
    "duplicate_content",
    "permanent_note_candidate",
    "study_path",
    "possible_contradiction",
    "emerging_context",
    "growing_cluster",
    "neglected_subject",
    "deepening_opportunity",
    "weak_note",
    "isolated_concept",
    "context",
    "conclusion",
    "hypothesis",
    "premise",
    "assertion",
}

SYSTEM_DIAGNOSTIC_TYPES = {
    "system_diagnostic",
    "pipeline_bottleneck",
    "provider_issue",
    "job_backlog",
    "worker_status",
}

INTERNAL_TECHNICAL_TERMS = (
    "explainedconnections",
    "graphnotes",
    "jobsbytype",
    "generate_note_title",
    "enrich_graph_node",
    "generate_graph_insights",
    "semanticstate",
    "raw json",
    "pipeline bottleneck",
    "jobrecord",
    "pendingjobs",
    "activejobs",
    "failedjobs",
    "provider status",
    "worker status",
    "backlog",
    "queue",
)

INSIGHT_TYPE_DISPLAY = {
    "context": "Central theme",
    "conclusion": "Confirmed relationship",
    "hypothesis": "Possible connection",
    "premise": "Recurring pattern",
    "assertion": "Strong evidence",
    "knowledge_gap": "Gap to explore",
    "new_connection": "New connection",
    "study_path": "Study path",
    "possible_contradiction": "Possible conflict",
    "deepening_opportunity": "Deepening opportunity",
    "recurring_concept": "Recurring concept",
    "permanent_note_candidate": "Suggested note",
    "emerging_context": "Emerging context",
}

GENERIC_INSIGHT_TITLES = {
    "insight",
    "new insight",
    "knowledge gap",
    "gap to explore",
    "new connection",
    "central theme",
    "suggested review",
}

GENERIC_PHRASES = (
    "central node in the graph",
    "continue writing",
    "keep writing",
    "not enough information",
)


def _as_list(value: object) -> list:
    return value if isinstance(value, list) else []


def _optional_confidence(value: object) -> float | None:
    return parse_unit_confidence(value)


def _as_int(value: object, default: int = 5) -> int:
    try:
        return int(value or default)
    except (TypeError, ValueError):
        return default


def _normalize_text(value: str) -> str:
    return re.sub(r"\s+", " ", value.strip().lower())


def _resolve_related_note_ids(
    session: Session, values: list, evidence: list
) -> list[int]:
    notes = list(
        session.query(NoteRecord).filter(NoteRecord.evidence_status != "draft").all()
    )
    eligible_ids = {note.id for note in notes}
    note_by_path: dict[str, set[int]] = {}
    note_by_label: dict[str, set[int]] = {}
    for note in notes:
        path = _normalize_text(note.path or "")
        if path:
            note_by_path.setdefault(path, set()).add(note.id)
        for reference in (note.title, note.slug):
            normalized = _normalize_text(reference or "")
            if normalized:
                note_by_label.setdefault(normalized, set()).add(note.id)

    resolved: set[int] = set()
    for value in values:
        candidates = (
            (
                value.get("id"),
                value.get("note_id"),
                value.get("path"),
                value.get("title"),
            )
            if isinstance(value, dict)
            else (value,)
        )
        for candidate in candidates:
            if str(candidate or "").isdigit():
                note_id = int(candidate)
                if note_id in eligible_ids:
                    resolved.add(note_id)
                continue
            normalized = _normalize_text(str(candidate or ""))
            by_path = note_by_path.get(normalized)
            if by_path is not None:
                if len(by_path) == 1:
                    resolved.update(by_path)
                continue
            matching_ids = note_by_label.get(normalized, set())
            if len(matching_ids) == 1:
                resolved.update(matching_ids)

    evidence_text = _normalize_text(" ".join(_evidence_text(item) for item in evidence))
    if evidence_text:
        for note in notes:
            path = _normalize_text(note.path or "")
            title = _normalize_text(note.title or "")
            if (
                path and path in evidence_text and len(note_by_path.get(path, ())) == 1
            ) or (
                title
                and title in evidence_text
                and len(note_by_label.get(title, ())) == 1
            ):
                resolved.add(note.id)
    return sorted(resolved)


def _evidence_text(item: object) -> str:
    if isinstance(item, dict):
        visible = [
            item.get("source"),
            item.get("title"),
            item.get("text"),
            item.get("reference"),
            item.get("quoteOrSummary"),
            item.get("whyRelevant"),
            item.get("path"),
            item.get("type"),
        ]
        return _normalize_text(" ".join(str(v) for v in visible if v))
    return _normalize_text(str(item))


def _has_internal_technical_terms(*values: object) -> bool:
    combined = _normalize_text(" ".join(str(value or "") for value in values))
    return any(term in combined for term in INTERNAL_TECHNICAL_TERMS)


def _has_knowledge_evidence(evidence: list) -> bool:
    for item in evidence:
        if isinstance(item, dict):
            source = _normalize_text(str(item.get("source", "")))
            keys = {str(key).lower() for key in item}
            if source in {"knowledge_base", "knowledge_graph"}:
                return True
            if keys & {
                "note_id",
                "noteid",
                "source_note_id",
                "sourcenoteid",
                "source_note_ids",
                "sourcenoteids",
                "node_id",
                "nodeid",
                "edge_id",
                "edgeid",
                "concept",
                "path",
                "reference",
            }:
                return True
        text = _evidence_text(item)
        if any(
            marker in text
            for marker in (
                ".md",
                "note:",
                "concept",
                "connection",
                "vertex",
                "node:",
                "edge:",
                "↔",
            )
        ):
            return True
        if "/" in text and not _has_internal_technical_terms(text):
            return True
    return False


def _is_system_diagnostic_item(
    itype: str,
    title: str,
    description: str,
    why_it_matters: str,
    suggested_action: str,
    graph_impact: str,
    evidence: list,
) -> bool:
    if itype in SYSTEM_DIAGNOSTIC_TYPES:
        return True
    if not _has_internal_technical_terms(
        title, description, why_it_matters, suggested_action, graph_impact, evidence
    ):
        return False
    return not _has_knowledge_evidence(evidence)


def _is_valid_generated_insight(
    title: str,
    description: str,
    why_it_matters: str,
    suggested_action: str,
    graph_impact: str,
    evidence: list,
    confidence: float | None,
) -> tuple[bool, str]:
    normalized_title = _normalize_text(title)
    combined = _normalize_text(
        " ".join([title, description, why_it_matters, suggested_action, graph_impact])
    )
    if normalized_title in GENERIC_INSIGHT_TITLES:
        return False, "generic_title"
    if _has_internal_technical_terms(
        title, description, why_it_matters, suggested_action, graph_impact, evidence
    ):
        return False, "technical_or_system_diagnostic"
    if any(phrase in combined for phrase in GENERIC_PHRASES):
        return False, "generic_phrase"
    if len(title.strip()) < 12 or len(description.strip()) < 50:
        return False, "too_short"
    if (
        not why_it_matters.strip()
        or not suggested_action.strip()
        or not graph_impact.strip()
    ):
        return False, "missing_cognitive_fields"
    if len(evidence) < 2:
        return False, "not_enough_evidence"
    useful_evidence = [item for item in evidence if len(str(item).strip()) >= 8]
    if len(useful_evidence) < 2:
        return False, "weak_evidence"
    if not _has_knowledge_evidence(evidence):
        return False, "missing_knowledge_evidence"
    if confidence is not None and confidence < 0.3:
        return False, "low_confidence"
    return True, ""


def _record_insight_learning(
    session: Session, insight: InsightRecord, action: str
) -> None:
    try:
        parsed_note_ids = json.loads(insight.related_notes or "[]")
    except (TypeError, json.JSONDecodeError):
        parsed_note_ids = []
    source_note_ids = [
        int(value)
        for value in parsed_note_ids
        if str(value).isdigit() and int(value) > 0
    ]
    record_learning_event(
        session,
        event_type=f"insight.{action}",
        target_type="insight",
        target_key=f"insight:{insight.id}:{insight.title.casefold()}",
        action=action,
        source_note_ids=source_note_ids,
        before_state={"qualityStatus": insight.quality_gate_status},
        after_state={"status": insight.status, "feedbackScore": insight.feedback_score},
        actor_type="user",
        origin="insights_api",
    )


@router.post("/sync")
def sync_insights_from_ai(payload: SyncInsightsRequest) -> dict:
    data = payload.payload
    insights = data.get("insights", [])
    if not insights and isinstance(data, dict):
        items = [data] if data else []
    else:
        items = insights if isinstance(insights, list) else []

    created = 0
    created_ids: set[int] = set()
    skipped: list[dict] = []
    with SessionLocal() as session:
        for item in items:
            if not isinstance(item, dict):
                continue
            itype = item.get("type", "knowledge_gap")
            title = str(
                item.get("title", "") or item.get("description", "") or "Insight"
            )
            desc = str(item.get("description", "") or item.get("title", "") or "")
            why_it_matters = str(item.get("why_it_matters", "") or "")
            suggested_action = str(item.get("suggested_action", "") or "")
            graph_impact = str(item.get("graph_impact", "") or "")
            evidence = _as_list(item.get("evidence", []))
            if _is_system_diagnostic_item(
                str(itype),
                title,
                desc,
                why_it_matters,
                suggested_action,
                graph_impact,
                evidence,
            ):
                skipped.append({"title": title[:120], "reason": "system_diagnostic"})
                continue
            if itype not in VALID_INSIGHT_TYPES:
                itype = "knowledge_gap"
            priority = _as_int(item.get("priority", 5), 5)
            related = _as_list(item.get("related_notes", []) or [])
            related_note_ids = _resolve_related_note_ids(session, related, evidence)
            evidence_count = len(evidence)
            confidence = _optional_confidence(item.get("confidence"))
            if priority == 0 or priority == 5:
                priority = min(9, 3 + evidence_count)
            # Diversify types if model only generates knowledge_gap
            title_lower = title.lower()
            if itype == "knowledge_gap":
                if any(
                    w in title_lower
                    for w in ["conclusion", "confirmed", "interdepend", "ecosystem"]
                ):
                    itype = "conclusion"
                elif any(
                    w in title_lower
                    for w in [
                        "path",
                        "sequence",
                        "next steps",
                    ]
                ):
                    itype = "study_path"
                elif any(
                    w in title_lower
                    for w in [
                        "hypothesis",
                        "possible",
                        "maybe",
                        "speculat",
                    ]
                ):
                    itype = "hypothesis"
                elif any(
                    w in title_lower
                    for w in [
                        "connect",
                        "relation",
                        "bridge",
                    ]
                ):
                    itype = "new_connection"
                elif any(w in title_lower for w in ["foundation", "base", "premise"]):
                    itype = "premise"
                elif any(
                    w in title_lower
                    for w in [
                        "context",
                        "ecosystem",
                        "cluster",
                        "core",
                    ]
                ):
                    itype = "context"
            is_valid, reason = _is_valid_generated_insight(
                title,
                desc,
                why_it_matters,
                suggested_action,
                graph_impact,
                evidence,
                confidence,
            )
            if not is_valid:
                skipped.append({"title": title[:120], "reason": reason})
                continue
            if not related_note_ids:
                skipped.append(
                    {"title": title[:120], "reason": "missing_related_notes"}
                )
                continue
            if len(related_note_ids) < minimum_support(str(itype)):
                skipped.append(
                    {"title": title[:120], "reason": "insufficient_note_support"}
                )
                continue

            persisted = create_insight(
                session,
                itype,
                title,
                desc,
                related_note_ids,
                priority,
                why_it_matters=why_it_matters,
                evidence=evidence,
                suggested_action=suggested_action,
                graph_impact=graph_impact,
                confidence=confidence,
                status=item.get("status", "suggested"),
                provider=item.get("provider", ""),
                model=item.get("model", ""),
                prompt_version=item.get("promptVersion")
                or item.get("prompt_version")
                or "insight-generate.v2",
                reasoning=str(item.get("reasoning", "") or ""),
                source_context=json.dumps(
                    item.get("sourceContext") or item.get("source_context") or {},
                    ensure_ascii=False,
                ),
            )
            created += 1
            created_ids.add(persisted.id)
        if created:
            _generate_graph_insights(session, created_ids)
            session.commit()
    return {"status": "synced", "insights_created": created, "skipped": skipped[:20]}


@router.get("")
def list_insights(limit: int = 10) -> dict:
    with SessionLocal() as session:
        auto_job = _ensure_auto_graph_insights(session)
        insights = get_active_insights(session, limit=min(limit, 50))
        return {
            "insights": [serialize_insight(i) for i in insights],
            "autoGeneration": auto_job,
        }


@router.get("/id/{insight_id}")
def get_insight(insight_id: int) -> dict:
    with SessionLocal() as session:
        insight = session.get(InsightRecord, insight_id)
        if insight is None:
            raise HTTPException(status_code=404, detail="Insight not found")
        return {"insight": serialize_insight(insight)}


@router.post("/from-inference")
async def create_insight_from_inference(
    payload: InferenceInsightRequest,
    request: Request,
    session: Session = Depends(get_session),
) -> dict:
    owner_user_id = request_inference_owner_id(session, request, get_settings())
    if payload.inferenceId is not None:
        return create_insight_from_persisted_inference(
            session, payload.inferenceId, owner_user_id=owner_user_id
        )

    # Compatibility path for older clients. The server deliberately ignores the
    # supplied inference JSON and regenerates a canonical, persisted result.
    question = payload.question.strip()
    if not question:
        raise HTTPException(status_code=422, detail="Question is required")
    result = await answer_cognitive_query(session, question)
    inference = persist_graph_inference(
        session, question, result, owner_user_id=owner_user_id
    )
    return create_insight_from_persisted_inference(
        session, inference.id, owner_user_id=owner_user_id
    )


@router.post("/{insight_id}/dismiss")
def dismiss_insight_endpoint(insight_id: int) -> dict:
    with SessionLocal() as session:
        insight = dismiss_insight(session, insight_id)
        _record_insight_learning(session, insight, "dismissed")
        session.commit()
        return {"insight": serialize_insight(insight)}


@router.post("/{insight_id}/ignore")
def ignore_insight_endpoint(insight_id: int) -> dict:
    with SessionLocal() as session:
        insight = dismiss_insight(session, insight_id)
        _record_insight_learning(session, insight, "ignored")
        session.commit()
        create_automation_log(
            session,
            "INSIGHT_IGNORED",
            "insight",
            str(insight.id),
            f'Insight ignored: "{insight.title}"',
            {"status": insight.status},
            {"dismissed": True},
            False,
        )
        return {"insight": serialize_insight(insight)}


@router.post("/{insight_id}/apply")
def apply_insight_endpoint(insight_id: int) -> dict:
    with SessionLocal() as session:
        from berrybrain_api.jobs import utc_now

        insight = session.get(InsightRecord, insight_id)
        if insight is None:
            return {"status": "insight_not_found"}
        insight.status = "accepted"
        insight.applied_at = utc_now()
        insight.feedback_score += 1
        insight.expires_at = None
        insight.updated_at = utc_now()
        session.commit()
        session.refresh(insight)
        _record_insight_learning(session, insight, "accepted")
        session.commit()
        create_automation_log(
            session,
            "INSIGHT_APPLIED",
            "insight",
            str(insight.id),
            f'Insight applied: "{insight.title}"',
            {"status": "suggested"},
            {"status": insight.status},
            False,
        )
        return {"status": "accepted", "insight": serialize_insight(insight)}


@router.post("/{insight_id}/converted-to-note")
def converted_to_note_endpoint(insight_id: int) -> dict:
    with SessionLocal() as session:
        insight = session.get(InsightRecord, insight_id)
        if insight is None:
            return {"status": "insight_not_found"}
        insight.status = "converted_to_note"
        insight.feedback_score += 1
        insight.expires_at = None
        insight.updated_at = datetime.now(UTC)
        session.commit()
        session.refresh(insight)
        _record_insight_learning(session, insight, "accepted")
        session.commit()
        return {"status": insight.status, "insight": serialize_insight(insight)}


@router.post("/{insight_id}/create-note")
def create_note_from_insight(insight_id: int) -> dict:
    with SessionLocal() as session:
        insight = session.get(InsightRecord, insight_id)
        if insight is None:
            return {"status": "insight_not_found"}

        job = JobRecord(
            type="CREATE_NOTE_FROM_INSIGHT",
            status="pending",
            payload=f'{{"insight_id": {insight_id}}}',
        )
        session.add(job)
        session.commit()
        session.refresh(job)
        return {"status": "job_created", "job_id": job.id}


@router.post("/generate")
def generate_insights() -> dict:
    with SessionLocal() as session:
        job = create_job(
            session,
            GENERATE_GRAPH_INSIGHTS,
            {"trigger": "manual", "idempotency_key": "manual-graph-insights"},
            max_attempts=2,
        )
        return {"status": "job_created", "job_id": job.id}


def _ensure_auto_graph_insights(session: Session) -> dict:
    from berrybrain_api.agent_monitor import ensure_agent_monitoring

    result = ensure_agent_monitoring(session)
    insight_job = next(
        (
            item
            for item in result.get("jobs", [])
            if item.get("type") == GENERATE_GRAPH_INSIGHTS
        ),
        None,
    )
    return {
        "status": "queued" if insight_job else result.get("status", "monitoring"),
        "jobId": insight_job.get("id") if insight_job else None,
    }
