from __future__ import annotations

import hashlib
import json
import os
import secrets
from datetime import UTC, datetime
from typing import Any, Literal
from urllib.parse import urlparse

from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from berrybrain_api.models import SettingRecord
from berrybrain_api.settings_store import decode_setting_value, set_setting

AI_CONFIGURATION_KEY = "ai_configuration_v2"
AI_PROVIDER_CREDENTIALS_KEY = "ai_provider_credentials_v1"
AI_CONFIGURATION_SCHEMA_VERSION: Literal[2] = 2

PROVIDERS: dict[str, dict[str, Any]] = {
    "nvidia-nim": {
        "label": "NVIDIA NIM",
        "mode": "cloud",
        "url": "https://integrate.api.nvidia.com/v1",
    },
    "gemini": {
        "label": "Google Gemini",
        "mode": "cloud",
        "url": "https://generativelanguage.googleapis.com/v1beta/openai",
    },
    "openai": {
        "label": "OpenAI",
        "mode": "cloud",
        "url": "https://api.openai.com/v1",
    },
    "openrouter": {
        "label": "OpenRouter",
        "mode": "cloud",
        "url": "https://openrouter.ai/api/v1",
    },
    "opencode-zen": {
        "label": "OpenCode Zen",
        "mode": "cloud",
        "url": "https://opencode.ai/zen/v1",
        "chat_only": True,
    },
    "groq": {
        "label": "Groq",
        "mode": "cloud",
        "url": "https://api.groq.com/openai/v1",
    },
    "deepseek": {
        "label": "DeepSeek",
        "mode": "cloud",
        "url": "https://api.deepseek.com",
    },
    "custom-cloud": {
        "label": "Custom OpenAI-compatible",
        "mode": "cloud",
        "url": "",
    },
    "ollama": {
        "label": "Ollama",
        "mode": "local",
        "url": "http://localhost:11434",
    },
}

PREFERRED_CHAT_MODELS: dict[str, tuple[str, ...]] = {
    "gemini": (
        "models/gemini-2.5-flash",
        "gemini-2.5-flash",
        "models/gemini-2.0-flash",
        "gemini-2.0-flash",
        "models/gemini-2.5-flash-lite",
        "gemini-2.5-flash-lite",
        "models/gemini-flash-latest",
        "gemini-flash-latest",
        "models/gemini-flash-lite-latest",
        "gemini-flash-lite-latest",
        "models/gemini-2.5-pro",
        "gemini-2.5-pro",
        "models/gemini-1.5-flash",
        "gemini-1.5-flash",
    ),
    "nvidia-nim": (
        "nvidia/nemotron-3-super-120b-a12b",
        "nvidia/nemotron-3.5-lightning-30b-a3b",
        "meta/llama-3.3-70b-instruct",
        "meta/llama-3.1-70b-instruct",
        "meta/llama-3.1-8b-instruct",
        "mistralai/mistral-small-24b-instruct",
        "qwen/qwen2.5-72b-instruct",
    ),
    "openai": (
        "gpt-4o-mini",
        "gpt-4.1-mini",
        "gpt-4o",
        "gpt-4.1",
        "gpt-4-turbo",
        "gpt-3.5-turbo",
    ),
    "openrouter": (
        "google/gemini-2.5-flash",
        "google/gemini-2.0-flash-001",
        "openai/gpt-4o-mini",
        "meta-llama/llama-3.3-70b-instruct",
    ),
    "opencode-zen": (
        "big-pickle",
        "glm-5",
        "kimi-k2.5",
        "minimax-m2.5",
        "deepseek-v3",
    ),
    "groq": (
        "llama-3.3-70b-versatile",
        "llama-3.1-8b-instant",
        "gemma2-9b-it",
        "mixtral-8x7b-32768",
    ),
    "deepseek": (
        "deepseek-chat",
        "deepseek-reasoner",
    ),
    "ollama": (
        "qwen3:14b",
        "qwen2.5:14b",
        "qwen2.5:7b",
        "gemma3:4b",
        "llama3.2:latest",
        "llama3.1:latest",
        "mistral:latest",
    ),
}

PREFERRED_EMBEDDING_MODELS: dict[str, tuple[str, ...]] = {
    "gemini": (
        "models/gemini-embedding-001",
        "gemini-embedding-001",
        "models/text-embedding-004",
        "text-embedding-004",
        "models/gemini-embedding-exp-03-07",
        "gemini-embedding-exp-03-07",
        "models/gemini-embedding-2",
        "gemini-embedding-2",
        "models/embedding-001",
        "embedding-001",
    ),
    "nvidia-nim": (
        "nvidia/nemotron-3-embed-1b",
        "nvidia/llama-3.2-nv-embedqa-1b-v2",
        "nvidia/nv-embedqa-e5-v5",
        "baai/bge-m3",
    ),
    "openai": (
        "text-embedding-3-small",
        "text-embedding-3-large",
        "text-embedding-ada-002",
    ),
    "openrouter": (
        "openai/text-embedding-3-small",
        "baai/bge-m3",
        "thenlper/gte-base",
    ),
    "ollama": (
        "bge-m3",
        "bge-m3:latest",
        "nomic-embed-text",
        "nomic-embed-text:latest",
        "mxbai-embed-large",
        "all-minilm",
    ),
}


def is_gemini_endpoint_url(endpoint_url: str) -> bool:
    raw = endpoint_url.strip()
    if not raw:
        return False
    candidate = raw if "://" in raw else f"https://{raw}"
    return urlparse(candidate).hostname == "generativelanguage.googleapis.com"


def normalize_provider_endpoint(provider_id: str, endpoint_url: str) -> str:
    url = endpoint_url.strip().rstrip("/")
    if is_gemini_endpoint_url(url) and not url.lower().endswith("/openai"):
        return "https://generativelanguage.googleapis.com/v1beta/openai"
    if not url and provider_id in PROVIDERS:
        return str(PROVIDERS[provider_id]["url"]).rstrip("/")
    return url


def detect_provider_from_key_or_url(
    api_key: str = "",
    provider_id: str = "",
    endpoint_url: str = "",
    mode: Literal["cloud", "local"] = "cloud",
) -> tuple[str, str, Literal["cloud", "local"]]:
    if mode == "local" or provider_id == "ollama":
        url = endpoint_url.strip() or str(PROVIDERS["ollama"]["url"])
        return "ollama", url, "local"
    key = api_key.strip()
    url = normalize_provider_endpoint(provider_id, endpoint_url)
    if key.startswith("AIza") or is_gemini_endpoint_url(url):
        target_id = "custom-cloud" if provider_id == "custom-cloud" else "gemini"
        return target_id, url or str(PROVIDERS["gemini"]["url"]), "cloud"
    if key.startswith("nvapi-"):
        return "nvidia-nim", str(PROVIDERS["nvidia-nim"]["url"]), "cloud"
    if key.startswith("gsk_"):
        return "groq", str(PROVIDERS["groq"]["url"]), "cloud"
    if key.startswith("sk-or-"):
        return "openrouter", str(PROVIDERS["openrouter"]["url"]), "cloud"
    if key.startswith("sk-opencode-"):
        return "opencode-zen", str(PROVIDERS["opencode-zen"]["url"]), "cloud"
    if key.startswith("sk-"):
        if provider_id in {"deepseek", "openrouter", "opencode-zen", "custom-cloud"}:
            return provider_id, url or str(PROVIDERS[provider_id]["url"]), "cloud"
        return "openai", str(PROVIDERS["openai"]["url"]), "cloud"
    if provider_id in PROVIDERS and PROVIDERS[provider_id]["mode"] == "cloud":
        return provider_id, url or str(PROVIDERS[provider_id]["url"]), "cloud"
    if url:
        detected = _provider_id_for_url(url)
        return detected, url, "cloud"
    return "nvidia-nim", str(PROVIDERS["nvidia-nim"]["url"]), "cloud"


class ModelSlot(BaseModel):
    provider_id: str = ""
    model_id: str = ""


class JudgeSlot(ModelSlot):
    enabled: bool = True
    mode: Literal["single_model", "committee"] = "single_model"


class HippoRagSlot(ModelSlot):
    enabled: bool = True


class BackgroundSlot(BaseModel):
    """An Ollama model for work that nobody waits for.

    Only a local model is accepted: choosing where background work runs must
    never send the notes to one more cloud provider.
    """

    provider_id: Literal["ollama"] = "ollama"
    model_id: str = Field(min_length=1, max_length=200)
    endpoint_url: str = Field(default="", max_length=500)
    judge: bool = True
    generation: bool = True


class AIConfiguration(BaseModel):
    schema_version: Literal[2] = AI_CONFIGURATION_SCHEMA_VERSION
    mode: Literal["cloud", "local"]
    main: ModelSlot
    fallback_main: ModelSlot | None = None
    embedding: ModelSlot
    judge: JudgeSlot
    hipporag: HippoRagSlot
    background: BackgroundSlot | None = None
    endpoint_url: str = ""
    validated_at: datetime | None = None
    capability_snapshot: dict[str, object] = Field(default_factory=dict)
    configuration_fingerprint: str = ""

    @model_validator(mode="after")
    def validate_mode_and_slots(self) -> AIConfiguration:
        slots = {
            "main": self.main,
            "embedding": self.embedding,
            "judge": self.judge,
            "hipporag": self.hipporag,
        }
        for name, slot in slots.items():
            if name == "judge" and not self.judge.enabled:
                raise ValueError("Judge must be enabled")
            if name == "hipporag" and not self.hipporag.enabled:
                raise ValueError("HippoRAG must be enabled")
            provider = PROVIDERS.get(slot.provider_id)
            if provider is None:
                raise ValueError(f"Unknown provider for {name}")
            if name == "embedding" and provider.get("chat_only"):
                raise ValueError(
                    "OpenCode Zen does not provide embeddings through this integration; choose another cloud provider for embeddings"
                )
            if provider["mode"] != self.mode:
                raise ValueError(
                    f"{name} provider belongs to {provider['mode']}, not {self.mode}"
                )
            if not slot.model_id.strip():
                raise ValueError(f"A model is required for {name}")
        if self.mode == "cloud" and not self.endpoint_url.strip():
            provider = PROVIDERS[self.main.provider_id]
            if not provider["url"]:
                raise ValueError("A provider endpoint URL is required")
        if self.fallback_main is not None:
            fallback = self.fallback_main
            provider = PROVIDERS.get(fallback.provider_id)
            if provider is None or provider["mode"] != self.mode:
                raise ValueError("Fallback provider must match the selected AI mode")
            if not fallback.model_id.strip():
                raise ValueError("A fallback chat model is required")
            if fallback.provider_id == "custom-cloud":
                raise ValueError("Custom fallback endpoints are not supported")
            if (
                fallback.provider_id == self.main.provider_id
                and fallback.model_id == self.main.model_id
            ):
                raise ValueError("Fallback must differ from the main model")
        return self


def configuration_fingerprint(
    configuration: AIConfiguration, key_revision: str = ""
) -> str:
    payload = configuration.model_dump(mode="json")
    if configuration.fallback_main is None:
        # Preserve fingerprints of saved v2 configurations created before this
        # optional field existed; upgrades must not invalidate their AI gate.
        payload.pop("fallback_main", None)
    if configuration.background is None:
        payload.pop("background", None)
    payload["validated_at"] = None
    payload["configuration_fingerprint"] = ""
    payload["key_revision"] = key_revision
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def provider_catalog() -> list[dict[str, object]]:
    from berrybrain_api.judge_committee import (
        DEFAULT_COMMITTEE_SIZE,
        DEFAULT_JUDGE_ROLES,
    )

    return [
        {
            "id": provider_id,
            "label": data["label"],
            "mode": data["mode"],
            "url": default_ollama_url() if provider_id == "ollama" else data["url"],
            "capabilities": (
                ["chat", "structured_output", "health"]
                if data.get("chat_only")
                else [
                    "chat",
                    "embeddings",
                    "structured_output",
                    "health",
                ]
            ),
            "judgeDefaults": {
                "committeeSize": DEFAULT_COMMITTEE_SIZE,
                "roles": [dict(role) for role in DEFAULT_JUDGE_ROLES[:3]],
                "assignment": "distinct_available_non_generator_models",
            },
        }
        for provider_id, data in PROVIDERS.items()
    ]


def load_configuration(session: Session) -> AIConfiguration | None:
    row = session.execute(
        select(SettingRecord).where(SettingRecord.key == AI_CONFIGURATION_KEY)
    ).scalar_one_or_none()
    if row is None:
        return migrate_legacy_configuration(session)
    try:
        raw = decode_setting_value(AI_CONFIGURATION_KEY, row.value)
        return AIConfiguration.model_validate_json(raw)
    except (ValueError, json.JSONDecodeError):
        return None


def save_configuration(
    session: Session,
    configuration: AIConfiguration,
    *,
    validated: bool,
) -> AIConfiguration:
    key_revision = _setting(session, "ai_key_revision")
    updated = configuration.model_copy(
        update={
            "validated_at": datetime.now(UTC) if validated else None,
            "configuration_fingerprint": configuration_fingerprint(
                configuration, key_revision
            ),
        }
    )
    set_setting(
        session,
        AI_CONFIGURATION_KEY,
        updated.model_dump_json(),
    )
    provider = PROVIDERS[updated.main.provider_id]
    endpoint = updated.endpoint_url or str(provider["url"])
    legacy = {
        "ai_provider": updated.mode,
        "graph_ai_provider": updated.mode,
        "kb_embedding_provider": updated.mode,
        "judge_provider": updated.judge.provider_id,
        "hipporag_provider": updated.hipporag.provider_id,
        "ai_api_url": endpoint if updated.mode == "cloud" else "",
        "ai_custom_url": endpoint if updated.mode == "cloud" else "",
        "ollama_base_url": endpoint if updated.mode == "local" else "",
        "ai_model": updated.main.model_id if updated.mode == "cloud" else "",
        "graph_ai_model": updated.main.model_id if updated.mode == "cloud" else "",
        "ollama_model": updated.main.model_id if updated.mode == "local" else "",
        "graph_ollama_model": (
            updated.main.model_id if updated.mode == "local" else ""
        ),
        "kb_embedding_model": updated.embedding.model_id,
        "judge_model": updated.judge.model_id,
        "hipporag_model": updated.hipporag.model_id,
        "judge_enabled": "true",
        "hipporag_enabled": "true",
        "automatic_vault_organization": "true",
        "cognitive_enrich_on_save": "true",
        "remote_content_consent": "true" if updated.mode == "cloud" else "false",
    }
    for key, value in legacy.items():
        set_setting(session, key, value)
    return updated


def load_provider_credentials(session: Session) -> dict[str, str]:
    raw = _setting(session, AI_PROVIDER_CREDENTIALS_KEY)
    if raw:
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            payload = {}
        if isinstance(payload, dict):
            return {
                str(provider_id): str(value)
                for provider_id, value in payload.items()
                if provider_id in PROVIDERS and isinstance(value, str) and value
            }
    return {}


def save_provider_credentials(
    session: Session, credentials: dict[str, str]
) -> dict[str, str]:
    current = load_provider_credentials(session)
    updates = {
        provider_id: value.strip()
        for provider_id, value in credentials.items()
        if provider_id in PROVIDERS and value.strip()
    }
    if not updates:
        return current
    updated = {**current, **updates}
    set_setting(
        session,
        AI_PROVIDER_CREDENTIALS_KEY,
        json.dumps(updated, sort_keys=True, separators=(",", ":")),
    )
    set_setting(session, "ai_key_revision", secrets.token_urlsafe(24))
    return updated


def provider_api_key(session: Session, provider_id: str) -> str:
    credentials = load_provider_credentials(session)
    if provider_id in credentials:
        return credentials[provider_id]
    configuration = load_configuration(session)
    if configuration and configuration.main.provider_id == provider_id:
        return _setting(session, "ai_api_key")
    return ""


def provider_endpoint(configuration: AIConfiguration, provider_id: str) -> str:
    if provider_id == configuration.main.provider_id and configuration.endpoint_url:
        return configuration.endpoint_url
    if provider_id == "ollama":
        return background_endpoint(configuration) or default_ollama_url()
    return str(PROVIDERS[provider_id]["url"])


def default_ollama_url() -> str:
    """Inside a container, ``localhost`` is not the machine that runs Ollama."""
    return os.environ.get("BERRYBRAIN_OLLAMA_BASE_URL", "").strip().rstrip("/") or str(
        PROVIDERS["ollama"]["url"]
    )


def background_endpoint(configuration: AIConfiguration) -> str:
    background = configuration.background
    return background.endpoint_url.strip().rstrip("/") if background else ""


def background_route(configuration: AIConfiguration) -> dict[str, str]:
    """Flat values of the background slot for the gateway and the worker."""
    background = configuration.background
    if background is None:
        return {"background_judge": "false", "background_generation": "false"}
    return {
        "background_judge": "true" if background.judge else "false",
        "background_generation": "true" if background.generation else "false",
        "background_model": background.model_id.strip(),
        "background_base_url": provider_endpoint(configuration, "ollama"),
    }


def configuration_gate(session: Session) -> dict[str, object]:
    configuration = load_configuration(session)
    if configuration is None:
        return {
            "required": True,
            "valid": False,
            "reason": "missing_or_conflicting_configuration",
            "schemaVersion": AI_CONFIGURATION_SCHEMA_VERSION,
        }
    fingerprint = configuration_fingerprint(
        configuration, _setting(session, "ai_key_revision")
    )
    valid = bool(
        configuration.validated_at
        and configuration.configuration_fingerprint == fingerprint
    )
    return {
        "required": not valid,
        "valid": valid,
        "reason": "" if valid else "configuration_requires_validation",
        "schemaVersion": AI_CONFIGURATION_SCHEMA_VERSION,
        "mode": configuration.mode,
        "fingerprint": configuration.configuration_fingerprint,
        "validatedAt": (
            configuration.validated_at.isoformat()
            if configuration.validated_at
            else None
        ),
    }


def embedding_execution_configuration(session: Session) -> dict[str, str]:
    configuration = load_configuration(session)
    gate = configuration_gate(session)
    if configuration is None or not gate["valid"]:
        return {}
    endpoint = provider_endpoint(configuration, configuration.embedding.provider_id)
    result = {
        "provider": configuration.mode,
        "embedding_provider": configuration.mode,
        "embedding_model": configuration.embedding.model_id,
        "remote_content_consent": (
            "true" if configuration.mode == "cloud" else "false"
        ),
    }
    if configuration.mode == "cloud":
        result.update(
            {
                "cloud_api_url": endpoint,
                "cloud_api_key": provider_api_key(
                    session, configuration.embedding.provider_id
                ),
                "cloud_provider": configuration.embedding.provider_id,
                "cloud_embedding_model": configuration.embedding.model_id,
            }
        )
    else:
        result.update(
            {
                "ollama_base_url": endpoint,
                "ollama_model": configuration.embedding.model_id,
            }
        )
    return result


def migrate_legacy_configuration(session: Session) -> AIConfiguration | None:
    provider = _setting(session, "ai_provider") or "local"
    graph_provider = _setting(session, "graph_ai_provider") or provider
    embedding_provider = _setting(session, "kb_embedding_provider") or provider
    if len({provider, graph_provider, embedding_provider}) != 1:
        return None
    mode = "cloud" if provider == "cloud" else "local"
    provider_id = (
        _provider_id_for_url(
            _setting(session, "ai_api_url") or _setting(session, "ai_custom_url")
        )
        if mode == "cloud"
        else "ollama"
    )
    main_model = (
        _setting(session, "ai_model")
        if mode == "cloud"
        else _setting(session, "ollama_model")
    )
    embedding_model = _setting(session, "kb_embedding_model")
    judge_model = _setting(session, "judge_model") or main_model
    hipporag_model = _setting(session, "hipporag_model") or embedding_model
    if not all((main_model, embedding_model, judge_model, hipporag_model)):
        return None
    endpoint = (
        _setting(session, "ai_api_url") or _setting(session, "ai_custom_url")
        if mode == "cloud"
        else _setting(session, "ollama_base_url") or str(PROVIDERS["ollama"]["url"])
    )
    try:
        configuration = AIConfiguration(
            mode=mode,
            main=ModelSlot(provider_id=provider_id, model_id=main_model),
            embedding=ModelSlot(provider_id=provider_id, model_id=embedding_model),
            judge=JudgeSlot(provider_id=provider_id, model_id=judge_model),
            hipporag=HippoRagSlot(provider_id=provider_id, model_id=hipporag_model),
            endpoint_url=endpoint,
        )
    except ValueError:
        return None
    return configuration


def _setting(session: Session, key: str) -> str:
    row = session.execute(
        select(SettingRecord).where(SettingRecord.key == key)
    ).scalar_one_or_none()
    return decode_setting_value(key, row.value) if row is not None else ""


def _provider_id_for_url(url: str) -> str:
    normalized = url.rstrip("/")
    for provider_id, data in PROVIDERS.items():
        if data["mode"] == "cloud" and str(data["url"]).rstrip("/") == normalized:
            return provider_id
    return "custom-cloud"
