import re
from contextlib import suppress

import httpx

from berrybrain_worker.cloud_gateway import parse_json_response
from berrybrain_worker.model_usage import record_response_usage

MAX_OUTPUT_TOKENS = 4096
# Portuguese text and JSON use 3 to 4 characters per token.
MIN_CHARACTERS_PER_TOKEN = 3
MAX_CONTEXT = 32_768
CONTEXT_ERROR = re.compile(r"exceeds? the (?:available )?context", re.IGNORECASE)


class OllamaError(Exception):
    pass


async def check_health(ollama_base_url: str, timeout: float = 10) -> bool:
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.get(f"{ollama_base_url}/api/tags")
            return response.status_code == 200
    except Exception:
        return False


async def generate(
    ollama_base_url: str,
    model: str,
    prompt: str,
    system: str | None = None,
    ollama_timeout: int = 120,
    num_ctx: int = 8192,
    *,
    json_mode: bool = False,
) -> str:
    payload: dict = {
        "model": model,
        "prompt": prompt,
        "stream": False,
        # Without these, Ollama cuts a long prompt without any warning.
        "truncate": False,
        "options": {
            "num_ctx": context_size(len(prompt) + len(system or ""), num_ctx),
            "num_predict": MAX_OUTPUT_TOKENS,
        },
        # Reasoning text would use the answer's tokens and minutes of CPU.
        "think": False,
    }
    if json_mode:
        payload["format"] = "json"
    if system:
        payload["system"] = system

    try:
        async with httpx.AsyncClient(timeout=ollama_timeout) as client:
            response = await client.post(
                f"{ollama_base_url}/api/generate",
                json=payload,
            )
            if response.status_code == 400 and CONTEXT_ERROR.search(response.text):
                raise OllamaError(
                    "Ollama HTTP 400: this request is longer than the context of the "
                    "local model. Use a model with a larger context or raise "
                    "BERRYBRAIN_OLLAMA_NUM_CTX."
                )
            response.raise_for_status()
            data = response.json()
            record_response_usage(data)
            return data["response"]
    except OllamaError:
        raise
    except httpx.TimeoutException as e:
        raise OllamaError(f"Ollama timeout after {ollama_timeout}s") from e
    except httpx.HTTPError as e:
        raise OllamaError(f"Ollama HTTP error: {e}") from e
    except Exception as e:
        raise OllamaError(f"Ollama error: {e}") from e


async def generate_json(
    ollama_base_url: str,
    model: str,
    prompt: str,
    system: str | None = None,
    ollama_timeout: int = 120,
    num_ctx: int = 8192,
) -> dict:
    raw = await generate(
        ollama_base_url,
        model,
        prompt,
        system,
        ollama_timeout,
        num_ctx,
        json_mode=True,
    )
    try:
        return parse_json_response(raw)
    except ValueError as exc:
        raise OllamaError(f"Ollama returned {exc}") from exc


def context_size(prompt_characters: int, configured: int) -> int:
    """Grow in powers of two: Ollama reloads the model when this changes."""
    needed = prompt_characters // MIN_CHARACTERS_PER_TOKEN + MAX_OUTPUT_TOKENS
    size = configured
    while size < needed and size < MAX_CONTEXT:
        size *= 2
    return size


async def generate_embedding(
    ollama_base_url: str,
    model: str,
    text: str,
    ollama_timeout: int = 120,
) -> list[float]:
    payload = {"model": model, "input": text}
    try:
        async with httpx.AsyncClient(timeout=ollama_timeout) as client:
            response = await client.post(
                f"{ollama_base_url}/api/embed",
                json=payload,
            )
            response.raise_for_status()
            data = response.json()
            record_response_usage(data)
            if "embeddings" in data and len(data["embeddings"]) > 0:
                return data["embeddings"][0]
            return data.get("embedding", [])
    except httpx.TimeoutException:
        raise OllamaError(f"Ollama embedding timeout after {ollama_timeout}s")
    except httpx.HTTPError as e:
        raise OllamaError(f"Ollama embedding HTTP error: {e}")
    except Exception as e:
        raise OllamaError(f"Ollama embedding error: {e}")


async def log_ai_call(
    api_client: httpx.AsyncClient,
    api_url: str,
    provider: str,
    model: str,
    prompt: str,
    response_text: str,
    duration_ms: float,
    target_type: str = "system",
    target_id: str = "worker",
) -> None:
    with suppress(Exception):
        await api_client.post(
            f"{api_url}/api/v1/automation-logs",
            json={
                "action_type": "AI_GENERATE",
                "target_type": target_type,
                "target_id": target_id,
                "description": f"AI call: {model} ({provider})",
                "before_state": {
                    "provider": provider,
                    "model": model,
                    "prompt_length": len(prompt),
                },
                "after_state": {
                    "provider": provider,
                    "model": model,
                    "response_length": len(response_text),
                    "duration_ms": duration_ms,
                },
                "reversible": False,
            },
        )
