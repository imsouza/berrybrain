from __future__ import annotations

import ipaddress
import json
import re
import socket
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Literal
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select

from berrybrain_api import __version__
from berrybrain_api.agent_skills import (
    list_agent_skills,
    resolve_skills_dir,
    select_skills_for_context,
)
from berrybrain_api.ai_configuration import (
    PREFERRED_CHAT_MODELS,
    PREFERRED_EMBEDDING_MODELS,
    PROVIDERS,
    AIConfiguration,
    HippoRagSlot,
    JudgeSlot,
    ModelSlot,
    configuration_gate,
    default_ollama_url,
    detect_provider_from_key_or_url,
    is_gemini_endpoint_url,
    load_configuration,
    load_provider_credentials,
    normalize_provider_endpoint,
    provider_api_key,
    provider_catalog,
    provider_endpoint,
    save_configuration,
    save_provider_credentials,
)
from berrybrain_api.ai_gateway import ollama_request_options
from berrybrain_api.ai_usage import (
    TokenUsage,
    save_model_prices,
    usage_report,
)
from berrybrain_api.cloud_compat import cloud_chat_options
from berrybrain_api.config import get_settings as get_app_settings
from berrybrain_api.database import SessionLocal
from berrybrain_api.model_invocation_service import (
    finish_model_invocation,
    start_model_invocation,
)
from berrybrain_api.models import EmbeddingRecord, NoteRecord, SettingRecord
from berrybrain_api.security import (
    assert_csrf,
    is_service_request,
    normalize_email,
    require_session_user,
)
from berrybrain_api.settings_store import decode_setting_value

router = APIRouter(prefix="/api/v1/ai", tags=["ai-configuration"])


class ConfigurationPayload(BaseModel):
    configuration: AIConfiguration
    api_key: str = ""
    api_keys: dict[str, str] = Field(default_factory=dict)
    auto_resolve: bool = False


class AutoConfigurationPayload(BaseModel):
    api_key: str = ""
    provider_id: str = ""
    endpoint_url: str = ""
    mode: Literal["cloud", "local"] = "cloud"
    save: bool = True


class ProviderModelsPayload(BaseModel):
    endpoint_url: str = ""
    api_key: str = ""
    capability: Literal["chat", "embeddings"] | None = None


def _require_admin_csrf(request: Request) -> None:
    app_settings = get_app_settings()
    with SessionLocal() as session:
        user, session_record = require_session_user(session, app_settings, request)
        if normalize_email(user.email) != normalize_email(app_settings.admin_email):
            raise HTTPException(status_code=403, detail="Owner access required")
        assert_csrf(app_settings, request, session_record)


@router.get("/providers")
def list_providers() -> dict[str, object]:
    return {"providers": provider_catalog()}


@router.get("/skills")
def get_agent_skills(
    query: str = "",
    task_type: str = "ask",
) -> dict[str, object]:
    skills = list_agent_skills()
    matched = (
        [
            skill.to_summary()
            for skill in select_skills_for_context(query, task_type=task_type)
        ]
        if query.strip()
        else []
    )
    return {
        "skillsDir": str(resolve_skills_dir()),
        "total": len(skills),
        "skills": skills,
        "matchedSkills": matched,
    }


@router.get("/providers/{provider_id}/models")
def list_provider_models(provider_id: str) -> dict[str, object]:
    provider = PROVIDERS.get(provider_id)
    if provider is None:
        raise HTTPException(status_code=404, detail="Provider not found")
    with SessionLocal() as session:
        endpoint = _provider_endpoint(session, provider_id)
        api_key = provider_api_key(session, provider_id)
    try:
        models = _fetch_models(provider_id, endpoint, api_key)
    except (OSError, ValueError, urllib.error.URLError) as exc:
        raise HTTPException(status_code=502, detail=_model_catalog_error(exc)) from exc
    return {"providerId": provider_id, "models": [{"id": item} for item in models]}


@router.post(
    "/providers/{provider_id}/models",
    dependencies=[Depends(_require_admin_csrf)],
)
def discover_provider_models(
    provider_id: str, payload: ProviderModelsPayload
) -> dict[str, object]:
    provider = PROVIDERS.get(provider_id)
    if provider is None:
        raise HTTPException(status_code=404, detail="Provider not found")
    endpoint = payload.endpoint_url.strip() or (
        default_ollama_url() if provider_id == "ollama" else str(provider["url"])
    )
    _validate_provider_endpoint(provider_id, endpoint)
    with SessionLocal() as session:
        api_key = payload.api_key.strip() or provider_api_key(session, provider_id)
    try:
        models = _fetch_models(provider_id, endpoint, api_key)
        model_results = _filter_models_by_capability(
            provider_id,
            endpoint,
            api_key,
            models,
            payload.capability,
        )
    except (OSError, ValueError, urllib.error.URLError) as exc:
        raise HTTPException(status_code=422, detail=_model_catalog_error(exc)) from exc
    return {
        "providerId": provider_id,
        "capability": payload.capability,
        "models": model_results,
    }


class ModelPricesPayload(BaseModel):
    prices: dict[str, Any]


class WorkerInvocationPayload(BaseModel):
    """A model call that the worker made, reported after it ended."""

    capability: Literal["graph_inference", "embedding"]
    provider: str = Field(max_length=80)
    model: str = Field(max_length=160)
    task: str = Field(max_length=80)
    remote: bool
    succeeded: bool
    latency_ms: int = Field(ge=0)
    input_characters: int = Field(default=0, ge=0)
    output_characters: int = Field(default=0, ge=0)
    input_tokens: int | None = Field(default=None, ge=0)
    output_tokens: int | None = Field(default=None, ge=0)
    cost_usd: float = Field(default=0.0, ge=0, allow_inf_nan=False)


@router.get("/usage")
def get_ai_usage(days: int = Query(30, ge=1, le=365)) -> dict[str, object]:
    with SessionLocal() as session:
        return usage_report(session, days=days)


@router.post("/usage", status_code=201)
def record_worker_invocation(
    payload: WorkerInvocationPayload, request: Request
) -> dict[str, str]:
    with SessionLocal() as session:
        if not is_service_request(session, get_app_settings(), request):
            raise HTTPException(status_code=403, detail="Service access required")
        handle = start_model_invocation(
            session,
            capability=payload.capability,
            provider=payload.provider,
            model=payload.model,
            prompt_version=payload.task,
            remote=payload.remote,
            input_units=payload.input_characters,
        )
        finish_model_invocation(
            handle,
            status="completed" if payload.succeeded else "failed",
            latency_ms=payload.latency_ms,
            output_units=payload.output_characters,
            usage=TokenUsage(
                payload.input_tokens, payload.output_tokens, payload.cost_usd
            ),
        )
    return {"status": "recorded"}


@router.put("/prices", dependencies=[Depends(_require_admin_csrf)])
def put_model_prices(payload: ModelPricesPayload) -> dict[str, object]:
    with SessionLocal() as session:
        try:
            prices = save_model_prices(session, payload.prices)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
    return {"prices": prices}


@router.get("/configuration")
def get_configuration() -> dict[str, object]:
    with SessionLocal() as session:
        configuration = load_configuration(session)
        gate = configuration_gate(session)
        configured_providers = sorted(load_provider_credentials(session))
        if (
            configuration
            and _setting(session, "ai_api_key")
            and configuration.main.provider_id not in configured_providers
        ):
            configured_providers.append(configuration.main.provider_id)
    return {
        "configuration": (
            configuration.model_dump(mode="json") if configuration else None
        ),
        "configurationGate": gate,
        "credentialProviders": sorted(configured_providers),
    }


@router.post("/configuration/validate", dependencies=[Depends(_require_admin_csrf)])
def validate_configuration(payload: ConfigurationPayload) -> dict[str, object]:
    configuration = payload.configuration
    with SessionLocal() as session:
        contexts = _provider_contexts(session, configuration, payload)
    auto_resolved: dict[str, str] = {}
    if payload.auto_resolve:
        configuration, slot_capabilities, auto_resolved = _auto_resolve_configuration(
            configuration, contexts
        )
        requested = {model for _, _, model, _ in _slot_specs(configuration)}
    else:
        requested = _validate_requested_models(configuration, contexts)
        slot_capabilities = _probe_requested_capabilities(configuration, contexts)
    capabilities = {
        "chat": True,
        "embeddings": True,
        "structuredOutput": True,
        "health": True,
        "models": sorted(requested),
        "slots": slot_capabilities,
    }
    from berrybrain_api.judge_committee import (
        DEFAULT_COMMITTEE_SIZE,
        MIN_COMMITTEE_SIZE,
        recommend_committee,
    )

    committee = recommend_committee(
        provider=configuration.judge.provider_id,
        available_models=contexts[configuration.judge.provider_id]["models"],
        generator_model=configuration.main.model_id,
        primary_judge_model=configuration.judge.model_id,
        committee_size=DEFAULT_COMMITTEE_SIZE,
    )
    return {
        "valid": True,
        "configuration": configuration.model_dump(mode="json"),
        "autoResolvedSlots": auto_resolved,
        "capabilitySnapshot": capabilities,
        "judgeDefaults": {
            "mode": (
                "committee" if len(committee) >= MIN_COMMITTEE_SIZE else "single_model"
            ),
            "committeeSize": DEFAULT_COMMITTEE_SIZE,
            "committee": committee,
        },
    }


@router.post("/configuration/auto", dependencies=[Depends(_require_admin_csrf)])
def auto_configure(payload: AutoConfigurationPayload) -> dict[str, object]:
    steps: list[dict[str, object]] = []
    with SessionLocal() as session:
        existing = load_configuration(session)
        resolved_provider, resolved_endpoint, resolved_mode = (
            detect_provider_from_key_or_url(
                api_key=payload.api_key,
                provider_id=payload.provider_id
                or (existing.main.provider_id if existing else ""),
                endpoint_url=payload.endpoint_url
                or (existing.endpoint_url if existing else ""),
                mode=payload.mode,
            )
        )
        _validate_provider_endpoint(resolved_provider, resolved_endpoint)
        api_key = payload.api_key.strip() or provider_api_key(
            session, resolved_provider
        )
        if resolved_mode == "cloud" and not api_key:
            raise HTTPException(
                status_code=422,
                detail={"code": "provider_key_required", "provider": resolved_provider},
            )
        steps.append(
            {
                "step": "detect_provider",
                "status": "ok",
                "providerId": resolved_provider,
                "endpointUrl": resolved_endpoint,
                "mode": resolved_mode,
            }
        )
        try:
            catalog_models = _fetch_models(
                resolved_provider, resolved_endpoint, api_key
            )
        except (OSError, ValueError, urllib.error.URLError) as exc:
            raise HTTPException(
                status_code=422, detail=_model_catalog_error(exc)
            ) from exc
        steps.append(
            {
                "step": "discover_catalog",
                "status": "ok",
                "modelsFound": len(catalog_models),
            }
        )
        chat_model, chat_probe = _select_working_model(
            provider_id=resolved_provider,
            endpoint=resolved_endpoint,
            api_key=api_key,
            catalog_models=catalog_models,
            capability="chat",
        )
        steps.append(
            {
                "step": "verify_chat",
                "status": "ok",
                "model": chat_model,
            }
        )
        embed_provider = resolved_provider
        embed_endpoint = resolved_endpoint
        embed_key = api_key
        embed_catalog = catalog_models
        try:
            if PROVIDERS.get(resolved_provider, {}).get("chat_only"):
                raise ValueError("Primary provider is chat-only")
            embed_model, embed_probe = _select_working_model(
                provider_id=embed_provider,
                endpoint=embed_endpoint,
                api_key=embed_key,
                catalog_models=embed_catalog,
                capability="embeddings",
            )
        except (HTTPException, ValueError) as first_err:
            if resolved_mode != "cloud":
                raise
            fallback_found = False
            saved_creds = load_provider_credentials(session)
            for candidate_provider in ("gemini", "nvidia-nim", "openai", "openrouter"):
                if candidate_provider == resolved_provider:
                    continue
                cand_key = saved_creds.get(candidate_provider) or (
                    _setting(session, "ai_api_key")
                    if existing and existing.embedding.provider_id == candidate_provider
                    else ""
                )
                if not cand_key:
                    continue
                cand_endpoint = str(PROVIDERS[candidate_provider]["url"])
                try:
                    cand_models = _fetch_models(
                        candidate_provider, cand_endpoint, cand_key
                    )
                    embed_model, embed_probe = _select_working_model(
                        provider_id=candidate_provider,
                        endpoint=cand_endpoint,
                        api_key=cand_key,
                        catalog_models=cand_models,
                        capability="embeddings",
                    )
                    embed_provider = candidate_provider
                    embed_endpoint = cand_endpoint
                    embed_key = cand_key
                    fallback_found = True
                    break
                except Exception:
                    continue
            if not fallback_found:
                if isinstance(first_err, HTTPException):
                    raise first_err
                raise HTTPException(
                    status_code=422,
                    detail="Selected provider does not offer an embeddings model and no backup embeddings provider is configured.",
                ) from first_err
        steps.append(
            {
                "step": "verify_embeddings",
                "status": "ok",
                "providerId": embed_provider,
                "model": embed_model,
                "dimensions": embed_probe.get("dimensions"),
            }
        )
        slot_capabilities = {
            "main": dict(chat_probe),
            "embedding": dict(embed_probe),
            "judge": dict(chat_probe),
            "hipporag": dict(chat_probe),
        }
        capabilities = {
            "chat": True,
            "embeddings": True,
            "structuredOutput": True,
            "health": True,
            "models": sorted({chat_model, embed_model}),
            "slots": slot_capabilities,
            "validated": True,
        }
        configuration = AIConfiguration(
            mode=resolved_mode,
            endpoint_url=resolved_endpoint,
            main=ModelSlot(provider_id=resolved_provider, model_id=chat_model),
            embedding=ModelSlot(provider_id=embed_provider, model_id=embed_model),
            judge=JudgeSlot(
                provider_id=resolved_provider,
                model_id=chat_model,
                enabled=True,
                mode="single_model",
            ),
            hipporag=HippoRagSlot(
                provider_id=resolved_provider,
                model_id=chat_model,
                enabled=True,
            ),
            # The owner chose and tested this one: a new cloud key does not undo it.
            background=existing.background
            if existing and existing.mode == resolved_mode
            else None,
            capability_snapshot=capabilities,
        )
        if not payload.save:
            return {
                "valid": True,
                "saved": False,
                "configuration": configuration.model_dump(mode="json"),
                "capabilitySnapshot": capabilities,
                "catalogModels": catalog_models,
                "steps": steps,
            }
        from berrybrain_api.settings_store import set_setting

        if resolved_mode == "cloud":
            supplied_keys = {resolved_provider: api_key}
            if embed_provider != resolved_provider and embed_key:
                supplied_keys[embed_provider] = embed_key
            save_provider_credentials(session, supplied_keys)
            set_setting(session, "ai_api_key", api_key)
        set_setting(session, "onboarding_completed", "true")
        from berrybrain_api.judge_committee import configure_provider_committee

        configure_provider_committee(
            session,
            provider=resolved_provider,
            available_models=[chat_model],
            generator_model=chat_model,
            primary_judge_model=chat_model,
        )
        saved = save_configuration(session, configuration, validated=True)
        embedding_reindex = _queue_embedding_reindex(session, existing, saved)
        session.commit()
        gate = configuration_gate(session)
        steps.append({"step": "save_configuration", "status": "ok"})
    return {
        "valid": True,
        "saved": True,
        "configuration": saved.model_dump(mode="json"),
        "configurationGate": gate,
        "capabilitySnapshot": capabilities,
        "embeddingReindex": embedding_reindex,
        "catalogModels": catalog_models,
        "steps": steps,
    }


@router.put("/configuration", dependencies=[Depends(_require_admin_csrf)])
def put_configuration(payload: ConfigurationPayload) -> dict[str, object]:
    configuration = payload.configuration.model_copy(
        update={
            "capability_snapshot": payload.configuration.capability_snapshot
            or {"validated": True}
        }
    )
    with SessionLocal() as session:
        previous_configuration = load_configuration(session)
        contexts = _provider_contexts(session, configuration, payload)
        if payload.auto_resolve:
            configuration, slot_capabilities, _ = _auto_resolve_configuration(
                configuration, contexts
            )
        else:
            _validate_requested_models(configuration, contexts)
            slot_capabilities = _probe_requested_capabilities(configuration, contexts)
        configuration = configuration.model_copy(
            update={
                "capability_snapshot": {
                    **configuration.capability_snapshot,
                    "validated": True,
                    "slots": slot_capabilities,
                }
            }
        )
        from berrybrain_api.settings_store import set_setting

        supplied_keys = _supplied_api_keys(payload, configuration)
        if configuration.mode == "cloud":
            saved_keys = save_provider_credentials(session, supplied_keys)
            main_key = (
                saved_keys.get(configuration.main.provider_id)
                or contexts[configuration.main.provider_id]["api_key"]
            )
            if main_key:
                set_setting(session, "ai_api_key", str(main_key))
        set_setting(session, "onboarding_completed", "true")
        from berrybrain_api.judge_committee import (
            DEFAULT_COMMITTEE_SIZE,
            configure_provider_committee,
            judge_model_candidates,
            load_judge_config,
        )

        current_judge = load_judge_config(session)
        if configuration.judge.mode == "single_model":
            validated_judge_models = [configuration.judge.model_id]
        else:
            candidates = judge_model_candidates(
                available_models=contexts[configuration.judge.provider_id]["models"],
                generator_model=configuration.main.model_id,
                primary_judge_model=configuration.judge.model_id,
                preferred_models=[
                    str(item.get("model") or "") for item in current_judge.committee
                ],
            )
            validated_judge_models = _probe_judge_models(
                configuration.judge.provider_id,
                str(contexts[configuration.judge.provider_id]["endpoint"]),
                str(contexts[configuration.judge.provider_id]["api_key"]),
                candidates,
                required=max(
                    DEFAULT_COMMITTEE_SIZE,
                    current_judge.committee_size,
                ),
            )

        judge_config = configure_provider_committee(
            session,
            provider=configuration.judge.provider_id,
            available_models=validated_judge_models,
            generator_model=configuration.main.model_id,
            primary_judge_model=configuration.judge.model_id,
        )
        configuration = configuration.model_copy(
            update={
                "judge": configuration.judge.model_copy(
                    update={"mode": judge_config.mode.value}
                )
            }
        )
        saved = save_configuration(session, configuration, validated=True)
        embedding_reindex = _queue_embedding_reindex(
            session, previous_configuration, saved
        )
        session.commit()
        gate = configuration_gate(session)
    return {
        "configuration": saved.model_dump(mode="json"),
        "configurationGate": gate,
        "embeddingReindex": embedding_reindex,
    }


def _queue_embedding_reindex(
    session,
    previous: AIConfiguration | None,
    current: AIConfiguration,
) -> dict[str, object]:
    previous_identity = (
        (previous.embedding.provider_id, previous.embedding.model_id)
        if previous is not None
        else None
    )
    current_identity = (
        current.embedding.provider_id,
        current.embedding.model_id,
    )
    if previous_identity is None or previous_identity == current_identity:
        return {"required": False, "jobsQueued": 0, "vectorsInvalidated": 0}

    from berrybrain_api.jobs import GENERATE_EMBEDDING, create_job

    vectors_invalidated = int(
        session.scalar(select(func.count(EmbeddingRecord.id))) or 0
    )
    session.execute(delete(EmbeddingRecord))
    jobs_queued = 0
    for note in session.execute(
        select(NoteRecord).where(NoteRecord.evidence_status != "draft")
    ).scalars():
        if not (note.content or "").strip():
            continue
        create_job(
            session,
            GENERATE_EMBEDDING,
            {
                "note_id": note.id,
                "note_path": note.path,
                "content_hash": note.content_hash,
                "event_type": "EMBEDDING_CONFIGURATION_CHANGED",
                "idempotency_key": (
                    f"embedding-config:{current.embedding.provider_id}:"
                    f"{current.embedding.model_id}:{note.id}:{note.content_hash}"
                ),
            },
            max_attempts=3,
            autocommit=False,
        )
        jobs_queued += 1
    return {
        "required": True,
        "jobsQueued": jobs_queued,
        "vectorsInvalidated": vectors_invalidated,
        "provider": current.embedding.provider_id,
        "model": current.embedding.model_id,
    }


def _rank_candidate_models(
    provider_id: str,
    endpoint: str,
    catalog_models: list[str],
    capability: Literal["chat", "embeddings"],
) -> list[str]:
    effective_provider = "gemini" if is_gemini_endpoint_url(endpoint) else provider_id
    preferred = (
        PREFERRED_EMBEDDING_MODELS.get(effective_provider, ())
        if capability == "embeddings"
        else PREFERRED_CHAT_MODELS.get(effective_provider, ())
    )
    catalog_set = set(catalog_models)
    ranked: list[str] = []

    def add(candidate: str) -> None:
        cleaned = candidate.strip()
        if cleaned and cleaned not in ranked:
            ranked.append(cleaned)

    for item in preferred:
        if not catalog_models or item in catalog_set:
            add(item)
        prefixed = f"models/{item.removeprefix('models/')}"
        stripped = item.removeprefix("models/")
        if prefixed in catalog_set:
            add(prefixed)
        if stripped in catalog_set:
            add(stripped)

    non_chat_markers = (
        "embed",
        "tts",
        "whisper",
        "imagen",
        "veo",
        "aqa",
        "moderation",
        "rerank",
        "bge-",
        "nomic-embed",
    )
    if capability == "embeddings":
        for model in catalog_models:
            if "embed" in model.lower():
                add(model)
        if not ranked:
            for model in catalog_models:
                add(model)
    else:
        flash_candidates: list[str] = []
        other_candidates: list[str] = []
        for model in catalog_models:
            lower = model.lower()
            if any(marker in lower for marker in non_chat_markers):
                continue
            if "flash" in lower and "preview" not in lower and "exp" not in lower:
                flash_candidates.append(model)
            else:
                other_candidates.append(model)
        for model in flash_candidates + other_candidates:
            add(model)

    if not ranked:
        for item in preferred:
            add(item)
    return ranked


def _select_working_model(
    *,
    provider_id: str,
    endpoint: str,
    api_key: str,
    catalog_models: list[str],
    capability: Literal["chat", "embeddings"],
) -> tuple[str, dict[str, object]]:
    candidates = _rank_candidate_models(
        provider_id, endpoint, catalog_models, capability
    )
    last_reason = f"No {capability} model passed the compatibility test."
    for candidate in candidates[:10]:
        probe = _probe_model_capability(
            provider_id=provider_id,
            endpoint=endpoint,
            api_key=api_key,
            model=candidate,
            capability=capability,
        )
        if probe.get("available"):
            resolved_model = str(probe.get("model") or candidate)
            return resolved_model, probe
        if probe.get("reason"):
            last_reason = str(probe["reason"])
    raise HTTPException(
        status_code=422,
        detail={
            "code": "model_capability_mismatch",
            "failures": [
                {
                    "slot": "embedding" if capability == "embeddings" else "main",
                    "available": False,
                    "model": candidates[0] if candidates else "",
                    "capability": capability,
                    "status": None,
                    "reason": last_reason,
                }
            ],
        },
    )


def _auto_resolve_configuration(
    configuration: AIConfiguration,
    contexts: dict[str, dict[str, Any]],
) -> tuple[AIConfiguration, dict[str, dict[str, object]], dict[str, str]]:
    probe_cache: dict[tuple[str, str, str], dict[str, object]] = {}
    verified_by_provider: dict[tuple[str, str], tuple[str, dict[str, object]]] = {}
    slot_capabilities: dict[str, dict[str, object]] = {}
    auto_resolved: dict[str, str] = {}
    updated = configuration

    for slot, provider_id, model, capability in _slot_specs(configuration):
        context = contexts[provider_id]
        endpoint = str(context["endpoint"])
        api_key = str(context["api_key"])
        catalog_models = list(context.get("models") or [])
        cap_literal: Literal["chat", "embeddings"] = (
            "embeddings" if capability == "embeddings" else "chat"
        )

        if slot == "main" and context.get("catalog_unavailable"):
            slot_capabilities[slot] = {
                "available": False,
                "model": model,
                "capability": capability,
                "status": None,
                "reason": "The saved primary provider is temporarily unavailable.",
                "degraded": True,
            }
            continue

        in_catalog = not catalog_models or model in catalog_models
        probe_key = (provider_id, model, capability)
        probe_result: dict[str, object] | None = None
        if in_catalog:
            if probe_key in probe_cache:
                probe_result = dict(probe_cache[probe_key])
            elif (provider_id, capability) in verified_by_provider and (
                verified_by_provider[(provider_id, capability)][0] == model
            ):
                probe_result = dict(verified_by_provider[(provider_id, capability)][1])
            else:
                probe_result = _probe_model_capability(
                    provider_id=provider_id,
                    endpoint=endpoint,
                    api_key=api_key,
                    model=model,
                    capability=capability,
                )
                probe_cache[probe_key] = dict(probe_result)

        if probe_result and probe_result.get("available"):
            resolved_model = str(probe_result.get("model") or model)
            verified_by_provider[(provider_id, capability)] = (
                resolved_model,
                dict(probe_result),
            )
            slot_capabilities[slot] = dict(probe_result)
            continue

        if (
            provider_id,
            capability,
        ) in verified_by_provider and slot != "fallback_main":
            replacement_model, replacement_probe = verified_by_provider[
                (provider_id, capability)
            ]
        else:
            filtered_catalog = [
                item
                for item in catalog_models
                if item != model
                and (slot != "fallback_main" or item != updated.main.model_id)
            ]
            replacement_model, replacement_probe = _select_working_model(
                provider_id=provider_id,
                endpoint=endpoint,
                api_key=api_key,
                catalog_models=filtered_catalog or catalog_models,
                capability=cap_literal,
            )
            verified_by_provider[(provider_id, capability)] = (
                replacement_model,
                dict(replacement_probe),
            )

        auto_resolved[slot] = replacement_model
        slot_capabilities[slot] = dict(replacement_probe)
        if slot == "main":
            updated = updated.model_copy(
                update={
                    "main": updated.main.model_copy(
                        update={"model_id": replacement_model}
                    )
                }
            )
        elif slot == "embedding":
            updated = updated.model_copy(
                update={
                    "embedding": updated.embedding.model_copy(
                        update={"model_id": replacement_model}
                    )
                }
            )
        elif slot == "judge":
            updated = updated.model_copy(
                update={
                    "judge": updated.judge.model_copy(
                        update={"model_id": replacement_model}
                    )
                }
            )
        elif slot == "hipporag":
            updated = updated.model_copy(
                update={
                    "hipporag": updated.hipporag.model_copy(
                        update={"model_id": replacement_model}
                    )
                }
            )
        elif slot == "fallback_main" and updated.fallback_main is not None:
            updated = updated.model_copy(
                update={
                    "fallback_main": updated.fallback_main.model_copy(
                        update={"model_id": replacement_model}
                    )
                }
            )
        elif slot == "background" and updated.background is not None:
            updated = updated.model_copy(
                update={
                    "background": updated.background.model_copy(
                        update={"model_id": replacement_model}
                    )
                }
            )

    return updated, slot_capabilities, auto_resolved


def _validate_requested_models(
    configuration: AIConfiguration,
    contexts: dict[str, dict[str, Any]],
) -> set[str]:
    requested_slots = _slot_specs(configuration)
    requested = {model for _, _, model, _ in requested_slots}
    missing = [
        {"slot": slot, "provider": provider_id, "model": model}
        for slot, provider_id, model, _ in requested_slots
        if contexts[provider_id]["models"]
        and model not in contexts[provider_id]["models"]
        and not (slot == "main" and contexts[provider_id].get("allow_degraded_main"))
    ]
    if missing:
        raise HTTPException(
            status_code=422,
            detail={"code": "models_unavailable", "models": missing},
        )
    return requested


def _probe_requested_capabilities(
    configuration: AIConfiguration,
    contexts: dict[str, dict[str, Any]],
) -> dict[str, dict[str, object]]:
    slots = _slot_specs(configuration)
    probe_cache: dict[tuple[str, str, str], dict[str, object]] = {}
    results: list[tuple[str, dict[str, object]]] = []

    for slot, provider_id, model, capability in slots:
        context = contexts[provider_id]
        if slot == "main" and context.get("catalog_unavailable"):
            results.append(
                (
                    slot,
                    {
                        "available": False,
                        "model": model,
                        "capability": capability,
                        "status": None,
                        "reason": "The saved primary provider is temporarily unavailable.",
                    },
                )
            )
            continue
        cache_key = (provider_id, model, capability)
        if cache_key not in probe_cache:
            probe_cache[cache_key] = _probe_model_capability(
                provider_id=provider_id,
                endpoint=str(context["endpoint"]),
                api_key=str(context["api_key"]),
                model=model,
                capability=capability,
            )
        results.append((slot, dict(probe_cache[cache_key])))

    by_slot = dict(results)
    primary = by_slot["main"]
    primary_status = primary.get("status")
    primary_reason = str(primary.get("reason") or "")
    primary_degradable = bool(
        configuration.fallback_main
        and contexts[configuration.main.provider_id].get("allow_degraded_main")
        and by_slot.get("fallback_main", {}).get("available")
        and (
            primary_status is None
            or primary_status in {404, 410, 429}
            or (isinstance(primary_status, int) and primary_status >= 500)
            or (
                primary_status == 400
                and re.search(
                    r"\bmodel\b.{0,120}\b(?:not found|unavailable|retired|"
                    r"not supported|does not provide chat)\b",
                    primary_reason,
                    re.IGNORECASE,
                )
            )
        )
    )
    if not primary.get("available") and primary_degradable:
        primary["degraded"] = True
    failures = [
        {"slot": slot, **result}
        for slot, result in results
        if not result.get("available") and not (slot == "main" and primary_degradable)
    ]
    if failures:
        raise HTTPException(
            status_code=422,
            detail={"code": "model_capability_mismatch", "failures": failures},
        )
    return {slot: result for slot, result in results}


def _slot_specs(
    configuration: AIConfiguration,
) -> tuple[tuple[str, str, str, str], ...]:
    slots = (
        (
            "main",
            configuration.main.provider_id,
            configuration.main.model_id,
            "chat",
        ),
        (
            "embedding",
            configuration.embedding.provider_id,
            configuration.embedding.model_id,
            "embeddings",
        ),
        (
            "judge",
            configuration.judge.provider_id,
            configuration.judge.model_id,
            "chat",
        ),
        (
            "hipporag",
            configuration.hipporag.provider_id,
            configuration.hipporag.model_id,
            "chat",
        ),
    )
    if configuration.fallback_main is not None:
        slots += (
            (
                "fallback_main",
                configuration.fallback_main.provider_id,
                configuration.fallback_main.model_id,
                "chat",
            ),
        )
    if configuration.background is not None:
        slots += (
            (
                "background",
                configuration.background.provider_id,
                configuration.background.model_id,
                "chat",
            ),
        )
    return slots


def _supplied_api_keys(
    payload: ConfigurationPayload, configuration: AIConfiguration
) -> dict[str, str]:
    supplied = {
        provider_id: value.strip()
        for provider_id, value in payload.api_keys.items()
        if provider_id in PROVIDERS and value.strip()
    }
    if payload.api_key.strip():
        supplied[configuration.main.provider_id] = payload.api_key.strip()
    return supplied


def _provider_contexts(
    session,
    configuration: AIConfiguration,
    payload: ConfigurationPayload,
) -> dict[str, dict[str, Any]]:
    supplied = _supplied_api_keys(payload, configuration)
    contexts: dict[str, dict[str, Any]] = {}
    provider_ids = {provider_id for _, provider_id, _, _ in _slot_specs(configuration)}
    saved = load_configuration(session)
    saved_main_can_degrade = bool(
        configuration.fallback_main
        and saved is not None
        and configuration_gate(session)["valid"]
        and saved.main.provider_id == configuration.main.provider_id
        and saved.main.model_id == configuration.main.model_id
    )
    for provider_id in sorted(provider_ids):
        endpoint = provider_endpoint(configuration, provider_id)
        _validate_provider_endpoint(provider_id, endpoint)
        api_key = supplied.get(provider_id) or provider_api_key(session, provider_id)
        if PROVIDERS[provider_id]["mode"] == "cloud" and not api_key:
            raise HTTPException(
                status_code=422,
                detail={"code": "provider_key_required", "provider": provider_id},
            )
        try:
            models = _fetch_models(provider_id, endpoint, api_key)
        except (OSError, ValueError, urllib.error.URLError) as exc:
            primary_only = provider_id == configuration.main.provider_id and all(
                slot_provider != provider_id
                for slot_provider in (
                    configuration.embedding.provider_id,
                    configuration.judge.provider_id,
                    configuration.hipporag.provider_id,
                    configuration.fallback_main.provider_id
                    if configuration.fallback_main
                    else "",
                )
            )
            temporary = not isinstance(exc, urllib.error.HTTPError) or (
                exc.code == 429 or exc.code >= 500
            )
            if not (saved_main_can_degrade and primary_only and temporary):
                raise HTTPException(
                    status_code=422,
                    detail={
                        "code": "provider_compatibility_failed",
                        "provider": provider_id,
                    },
                ) from exc
            contexts[provider_id] = {
                "endpoint": endpoint,
                "api_key": api_key,
                "models": [],
                "allow_degraded_main": True,
                "catalog_unavailable": True,
            }
            continue
        contexts[provider_id] = {
            "endpoint": endpoint,
            "api_key": api_key,
            "models": models,
            "allow_degraded_main": saved_main_can_degrade
            and provider_id == configuration.main.provider_id,
        }
    return contexts


def _capability_http_error(exc: urllib.error.HTTPError, api_key: str) -> str:
    """Return bounded provider diagnostics without credentials or raw HTML."""
    fallback = f"Provider rejected the validation request (HTTP {exc.code})."
    try:
        payload = json.loads(exc.read(8192))
        error = payload.get("error", payload) if isinstance(payload, dict) else {}
        message = (
            error.get("message", error.get("detail", ""))
            if isinstance(error, dict)
            else error
        )
        if not isinstance(message, str) or not message.strip():
            return fallback
        if api_key:
            message = message.replace(api_key, "[REDACTED]")
        message = re.sub(r"(?i)bearer\s+\S+", "Bearer [REDACTED]", message)
        message = re.sub(
            r"\b(?:sk|sk-or|sk-opencode|nvapi)-[A-Za-z0-9_-]+", "[REDACTED]", message
        )
        message = re.sub(r"\b(?:AIza|gsk_)[A-Za-z0-9_-]+", "[REDACTED]", message)
        message = re.sub(r"[\w.+-]+@[\w.-]+", "[EMAIL]", message)
        return f"{fallback} {' '.join(message.split())[:400]}"
    except (OSError, ValueError, TypeError):
        return fallback


def _probe_model_capability(
    *,
    provider_id: str,
    endpoint: str,
    api_key: str,
    model: str,
    capability: str,
) -> dict[str, object]:
    if provider_id == "opencode-zen" and (
        capability == "embeddings" or not _zen_chat_model(model)
    ):
        return {
            "available": False,
            "model": model,
            "capability": capability,
            "status": None,
            "reason": "Zen supports documented Chat Completions models here. Select another cloud provider for embeddings.",
        }
    base = normalize_provider_endpoint(provider_id, endpoint).rstrip("/")
    is_gemini = (
        provider_id == "gemini"
        or is_gemini_endpoint_url(base)
        or "gemini" in model.lower()
    )
    if capability == "embeddings":
        path = "/api/embed" if provider_id == "ollama" else "/embeddings"
        body: dict[str, object] = {"model": model, "input": "capability probe"}
        if provider_id == "nvidia-nim":
            body.update(
                {
                    "input_type": "query",
                    "encoding_format": "float",
                    "truncate": "END",
                }
            )
        timeout = 30
    else:
        path = "/api/chat" if provider_id == "ollama" else "/chat/completions"
        body = {
            "model": model,
            "messages": [{"role": "user", "content": "Reply with OK."}],
            "stream": False,
        }
        if provider_id == "ollama":
            body.update(ollama_request_options(0, 16))
        else:
            body.update({"temperature": 0, "max_tokens": 32 if is_gemini else 1})
            body.update(cloud_chat_options(endpoint, model))
        # The first local request also loads the model from disk.
        timeout = 180 if provider_id == "ollama" else 30 if is_gemini else 60
    request = urllib.request.Request(
        f"{base}{path}",
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "User-Agent": f"BerryBrain/{__version__}",
            **({"Authorization": f"Bearer {api_key}"} if api_key else {}),
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            payload = json.loads(response.read())
        dimensions = None
        if capability == "embeddings":
            if provider_id == "ollama":
                vectors = payload.get("embeddings", [])
                vector = vectors[0] if vectors else []
            else:
                rows = payload.get("data", [])
                vector = rows[0].get("embedding", []) if rows else []
            if not isinstance(vector, list) or not vector:
                raise ValueError("The provider returned no embedding vector")
            dimensions = len(vector)
        return {
            "available": True,
            "model": model,
            "capability": capability,
            "status": int(getattr(response, "status", 200)),
            **({"dimensions": dimensions} if dimensions is not None else {}),
        }
    except urllib.error.HTTPError as exc:
        return {
            "available": False,
            "model": model,
            "capability": capability,
            "status": exc.code,
            "reason": _capability_http_error(exc, api_key),
        }
    except (OSError, TimeoutError, ValueError, json.JSONDecodeError):
        return {
            "available": False,
            "model": model,
            "capability": capability,
            "status": None,
            "reason": "The provider capability probe did not complete successfully.",
        }


def _filter_models_by_capability(
    provider_id: str,
    endpoint: str,
    api_key: str,
    models: list[str],
    capability: Literal["chat", "embeddings"] | None,
) -> list[dict[str, object]]:
    if capability is None:
        return [{"id": model} for model in models]

    def probe(model: str) -> dict[str, object]:
        return _probe_model_capability(
            provider_id=provider_id,
            endpoint=endpoint,
            api_key=api_key,
            model=model,
            capability=capability,
        )

    with ThreadPoolExecutor(max_workers=min(8, len(models) or 1)) as executor:
        results = list(executor.map(probe, models))
    return [
        {
            "id": str(result["model"]),
            "capability": capability,
            **(
                {"dimensions": int(result["dimensions"])}
                if result.get("dimensions") is not None
                else {}
            ),
        }
        for result in results
        if result.get("available")
    ]


def _provider_endpoint(session, provider_id: str) -> str:
    configuration = load_configuration(session)
    if configuration:
        return provider_endpoint(configuration, provider_id)
    if provider_id == "ollama":
        return _setting(session, "ollama_base_url") or default_ollama_url()
    return str(PROVIDERS[provider_id]["url"])


def _zen_chat_model(model: str) -> bool:
    # Zen mixes Responses, Messages, Gemini and Chat Completions in /models.
    # Only these documented families use the adapter implemented by BerryBrain.
    # Reference: https://opencode.ai/docs/zen/#endpoints (2026-09-09).
    return model.lower().startswith(
        (
            "deepseek-",
            "minimax-",
            "glm-",
            "kimi-",
            "big-pickle",
            "nemotron-",
            "ling-",
            "mimo-",
        )
    )


def _model_catalog_error(exc: Exception) -> str:
    if isinstance(exc, urllib.error.HTTPError):
        reason = {
            401: "authentication required or invalid API key",
            403: "access denied by the provider",
            429: "provider rate limit reached; retry later",
        }.get(exc.code, "provider request failed")
        return f"Provider model catalog returned HTTP {exc.code}: {reason}."
    if isinstance(exc, TimeoutError):
        return "Provider model catalog request timed out. Please retry."
    return "Provider models could not be loaded. Check connectivity and retry."


def _fetch_models(provider_id: str, endpoint: str, api_key: str) -> list[str]:
    base = endpoint.rstrip("/")
    path = "/api/tags" if provider_id == "ollama" else "/models"
    request = urllib.request.Request(f"{base}{path}")
    if api_key:
        request.add_header("Authorization", f"Bearer {api_key}")
    request.add_header("Accept", "application/json")
    # Identify this API client explicitly; Zen rejects urllib's default agent.
    request.add_header("User-Agent", f"BerryBrain/{__version__}")
    with urllib.request.urlopen(request, timeout=15) as response:
        if int(response.status) >= 400:
            raise ValueError("Provider returned an error")
        payload: Any = json.loads(response.read())
    if isinstance(payload, list):
        raw = payload
    elif provider_id == "ollama":
        raw = payload.get("models", [])
    else:
        raw = payload.get("data", payload.get("models", []))
    models = []
    for item in raw:
        model_id = (
            item
            if isinstance(item, str)
            else item.get("id") or item.get("name") or item.get("model")
        )
        if model_id and (
            provider_id != "opencode-zen" or _zen_chat_model(str(model_id))
        ):
            models.append(str(model_id).strip())
    return sorted(set(models))


def _probe_judge_models(
    provider_id: str,
    endpoint: str,
    api_key: str,
    candidates: list[str],
    *,
    required: int,
) -> list[str]:
    from berrybrain_api.ai_gateway import _cloud_json, _ollama_json

    def probe(model: str) -> bool:
        try:
            if provider_id == "ollama":
                result = _ollama_json(
                    {"ollama_base_url": endpoint, "ollama_model": model},
                    "Return an object with probe set to true.",
                    "Return one JSON object and no prose.",
                    180,
                    32,
                )
            else:
                result = _cloud_json(
                    {
                        "cloud_api_url": endpoint,
                        "cloud_api_key": api_key,
                        "cloud_model": model,
                    },
                    "Return an object with probe set to true.",
                    "Return one JSON object and no prose.",
                    12,
                    32,
                )
            return isinstance(result, dict) and result.get("probe") is True
        except Exception:
            return False

    max_probes = min(len(candidates), 8 if provider_id == "ollama" else 12)
    selected = candidates[:max_probes]
    if provider_id == "ollama":
        checks = [probe(model) for model in selected]
    else:
        with ThreadPoolExecutor(max_workers=min(3, len(selected) or 1)) as executor:
            checks = list(executor.map(probe, selected))
    return [model for model, valid in zip(selected, checks, strict=True) if valid][
        :required
    ]


def _validate_provider_endpoint(provider_id: str, endpoint: str) -> None:
    parsed = urlparse(endpoint)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise HTTPException(status_code=422, detail="Provider endpoint URL is invalid")
    provider = PROVIDERS[provider_id]
    official_url = str(provider["url"]).rstrip("/")
    if provider_id not in {"custom-cloud", "ollama"}:
        if endpoint.rstrip("/") != official_url:
            raise HTTPException(
                status_code=422,
                detail="Known providers must use their registered endpoint URL",
            )
        return
    if provider_id == "ollama":
        return
    if parsed.scheme != "https":
        raise HTTPException(
            status_code=422,
            detail="Custom cloud providers must use HTTPS",
        )
    try:
        addresses = {
            item[4][0]
            for item in socket.getaddrinfo(
                parsed.hostname,
                parsed.port or 443,
                type=socket.SOCK_STREAM,
            )
        }
    except socket.gaierror as exc:
        raise HTTPException(
            status_code=422,
            detail="Custom provider hostname could not be resolved",
        ) from exc
    for address in addresses:
        ip = ipaddress.ip_address(address)
        if not ip.is_global:
            raise HTTPException(
                status_code=422,
                detail="Custom cloud providers must resolve to public addresses",
            )


def _setting(session, key: str) -> str:
    row = session.scalar(select(SettingRecord).where(SettingRecord.key == key))
    return decode_setting_value(key, row.value) if row else ""
