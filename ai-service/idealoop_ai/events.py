"""Callbacks to the app backend (B2).

The AI service never writes app tables. When Triage has tagged an idea, it tells the backend, which writes
"IdeaTags" (and creates proposed tags). Authenticated with the shared AI_SERVICE_TOKEN.
"""

import asyncio
import logging
from typing import Any

import httpx

from idealoop_ai.config import get_settings

log = logging.getLogger("idealoop.events")

# Shared client, created on first use (a new httpx client per call costs ~0.7 s on Windows).
_client: httpx.AsyncClient | None = None


def _http() -> httpx.AsyncClient:
    global _client
    if _client is None:
        _client = httpx.AsyncClient(timeout=15)
    return _client


async def notify_app(event: str, payload: dict[str, Any]) -> bool:
    """POST {event, ...payload} to APP_CALLBACK_URL. Retries twice; never raises."""
    s = get_settings()
    if not s.app_callback_url:
        return False
    headers = {"Authorization": f"Bearer {s.ai_service_token}"} if s.ai_service_token else {}
    body = {"event": event, **payload}
    for attempt in range(3):
        try:
            r = await _http().post(s.app_callback_url, json=body, headers=headers)
            if r.status_code < 400:
                return True
            log.warning("App callback %s -> %s: %s", event, r.status_code, r.text[:200])
            if r.status_code < 500:
                return False  # a 4xx will not get better by retrying
        except httpx.HTTPError as exc:
            log.warning("App callback %s failed (attempt %d): %s", event, attempt + 1, exc)
        await asyncio.sleep(1 + attempt)
    return False
