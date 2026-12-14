import json
import re
from urllib.parse import urlparse

import httpx

from berrybrain_worker.model_usage import record_response_usage


class CloudError(Exception):
    pass


async def cloud_generate(
    api_url: str,
    api_key: str,
    model: str,
    prompt: str,
    system: str | None = None,
    timeout: int = 120,
    json_mode: bool = False,
) -> str:
    messages = []
    if system:
        messages.append({"role": "system", "content": system})
    messages.append({"role": "user", "content": prompt})

    body: dict = {
        "model": model,
        "messages": messages,
        "max_tokens": 8192,
        "temperature": 0.1,
    }
    if json_mode:
        body["response_format"] = {"type": "json_object"}
        if urlparse(
            api_url
        ).hostname == "integrate.api.nvidia.com" and model.startswith(
            "nvidia/nemotron-3"
        ):
            body["chat_template_kwargs"] = {"enable_thinking": False}

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.post(
                f"{api_url}/chat/completions",
                json=body,
                headers={"Authorization": f"Bearer {api_key}"},
            )
            response.raise_for_status()
            data = response.json()
            record_response_usage(data)
            msg = data["choices"][0]["message"]
            content = msg.get("content") or ""
            reasoning = msg.get("reasoning_content") or ""
            if not content and reasoning:
                content = reasoning
            return content
    except httpx.TimeoutException:
        raise CloudError(f"Cloud timeout after {timeout}s")
    except httpx.HTTPError as e:
        raise CloudError(f"Cloud HTTP error: {e}")
    except Exception as e:
        raise CloudError(f"Cloud error: {e}")


async def cloud_generate_json(
    api_url: str,
    api_key: str,
    model: str,
    prompt: str,
    system: str | None = None,
    timeout: int = 120,
) -> dict:
    raw = await cloud_generate(
        api_url, api_key, model, prompt, system, timeout, json_mode=True
    )
    try:
        return parse_json_response(raw)
    except ValueError as exc:
        raise CloudError(f"Cloud returned {exc}") from exc


def parse_json_response(raw: str) -> dict:
    """Read the JSON object of an answer, also when a model adds text around it."""
    if not raw or not raw.strip():
        raise ValueError("empty response")
    invalid = f"invalid JSON (len={len(raw)}): {raw[:200]}"
    try:
        parsed = json.loads(_clean_json_text(raw))
    except json.JSONDecodeError:
        candidate = _extract_balanced_json_object(raw)
        if not candidate:
            raise ValueError(invalid) from None
        try:
            parsed = json.loads(candidate)
        except json.JSONDecodeError:
            raise ValueError(invalid) from None
    if not isinstance(parsed, dict):
        raise ValueError("JSON that is not an object")
    return parsed


def _clean_json_text(raw: str) -> str:
    text = str(raw or "").strip()
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL | re.IGNORECASE)
    text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\s*```$", "", text)
    text = "".join(ch for ch in text if ch >= " " or ch in "\n\r\t")
    return re.sub(r",(\s*[}\]])", r"\1", text).strip()


def _extract_balanced_json_object(raw: str) -> str:
    text = _clean_json_text(raw)
    start = text.find("{")
    if start < 0:
        return ""
    depth = 0
    in_string = False
    escape = False
    for index in range(start, len(text)):
        char = text[index]
        if escape:
            escape = False
            continue
        if char == "\\" and in_string:
            escape = True
            continue
        if char == '"':
            in_string = not in_string
            continue
        if in_string:
            continue
        if char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return re.sub(r",(\s*[}\]])", r"\1", text[start : index + 1])
    return ""


async def cloud_generate_embedding(
    api_url: str,
    api_key: str,
    model: str,
    text: str,
    timeout: int = 120,
    *,
    provider: str = "",
    input_type: str = "passage",
) -> list[float]:
    body: dict[str, object] = {"model": model, "input": text}
    if provider.strip().lower().startswith("nvidia"):
        body.update(
            {
                "input_type": input_type,
                "encoding_format": "float",
                "truncate": "END",
            }
        )
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.post(
                f"{api_url}/embeddings",
                json=body,
                headers={"Authorization": f"Bearer {api_key}"},
            )
            response.raise_for_status()
            data = response.json()
            record_response_usage(data)
            return data["data"][0]["embedding"]
    except httpx.TimeoutException:
        raise CloudError(f"Cloud embedding timeout after {timeout}s")
    except httpx.HTTPStatusError as exc:
        detail = _safe_http_error_detail(exc.response)
        raise CloudError(
            f"Cloud embedding HTTP {exc.response.status_code}: {detail}"
        ) from exc
    except httpx.HTTPError as e:
        raise CloudError(f"Cloud embedding transport error: {e}") from e
    except Exception as e:
        raise CloudError(f"Cloud embedding error: {e}") from e


def _safe_http_error_detail(response: httpx.Response) -> str:
    try:
        payload = response.json()
    except (json.JSONDecodeError, ValueError):
        return response.reason_phrase or "Request rejected"
    if not isinstance(payload, dict):
        return response.reason_phrase or "Request rejected"
    error = payload.get("error")
    if isinstance(error, dict):
        detail = error.get("message") or error.get("code")
    else:
        detail = error or payload.get("message") or payload.get("detail")
    return str(detail or response.reason_phrase or "Request rejected")[:300]
