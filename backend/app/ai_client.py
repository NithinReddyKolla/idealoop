"""Client for the Claude AI service (idealoopai/ai-service).

The browser never calls the AI service. This backend does, after checking who the user is: it sends the
shared AI_SERVICE_TOKEN, plus the user's name in X-User-Id for the assistants. The AI service reads ideas
straight from this database and keeps its own data in the `ai` schema.
"""
import logging
import os
from typing import Any

import httpx
from fastapi import HTTPException

from . import db  # noqa: F401  (loads backend/.env)

log = logging.getLogger("uvicorn.error")

# Embedded mode defaults to this server's own mount; otherwise set AI_SERVICE_URL (empty = AI disabled).
_EMBEDDED = os.getenv("AI_EMBEDDED", "").strip().lower() in ("1", "true", "yes")
_DEFAULT_URL = f"http://127.0.0.1:{os.getenv('PORT', '8000')}/ai-svc" if _EMBEDDED else ""
AI_URL = (os.getenv("AI_SERVICE_URL", "").strip() or _DEFAULT_URL).rstrip("/")
AI_TOKEN = os.getenv("AI_SERVICE_TOKEN", "").strip()

# Assistant turns can call several agents; reviews only need to be started.
CHAT_TIMEOUT = 180.0
AGENT_TIMEOUT = 120.0
QUICK_TIMEOUT = 20.0

PASS_THROUGH = (400, 403, 404, 409, 422)


def enabled() -> bool:
    return bool(AI_URL)


# One shared client: creating an httpx client per call costs 0.6-0.9 s on Windows (it builds a new SSL
# context each time), which made every AI request slow. httpx.Client is safe to share across threads.
_client = httpx.Client()


def call(method: str, path: str, *, user_name: str | None = None, json: Any = None,
         params: dict[str, str] | None = None, timeout: float = QUICK_TIMEOUT) -> Any:
    """Calls the AI service. Its 4xx errors pass through; anything else becomes 502/503."""
    if not enabled():
        raise HTTPException(503, "The Claude AI service is not configured (set AI_SERVICE_URL).")
    headers = {"Authorization": f"Bearer {AI_TOKEN}"} if AI_TOKEN else {}
    if user_name:
        headers["X-User-Id"] = user_name
    try:
        r = _client.request(method, AI_URL + path, headers=headers, json=json, params=params, timeout=timeout)
    except httpx.TimeoutException:
        raise HTTPException(504, "The Claude AI service took too long to answer. Please try again.")
    except httpx.HTTPError as exc:
        raise HTTPException(503, f"The Claude AI service is unreachable ({type(exc).__name__}).")
    if r.status_code >= 400:
        try:
            detail = r.json().get("detail")
        except ValueError:
            detail = r.text[:300]
        log.warning("AI service %s %s -> %s: %s", method, path, r.status_code, detail)
        raise HTTPException(r.status_code if r.status_code in PASS_THROUGH else 502, f"AI service: {detail}")
    return r.json() if r.content else None


def start_review_quietly(code: str) -> None:
    """Background task: start a Claude review. Never fails the request that triggered it."""
    if not enabled():
        return
    try:
        call("POST", f"/ideas/{code}/reviews")
    except HTTPException as exc:
        log.warning("Could not start the AI review of %s: %s", code, exc.detail)


def start_priority_quietly(code: str) -> None:
    """Background task (C6): compute the deferred priority score once the idea is Under Review."""
    if not enabled():
        return
    try:
        call("POST", f"/ideas/{code}/priority")
    except HTTPException as exc:
        log.warning("Could not start the AI priority step of %s: %s", code, exc.detail)
