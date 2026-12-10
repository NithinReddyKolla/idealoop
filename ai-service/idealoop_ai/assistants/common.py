"""Shared plumbing for the role-specific assistants.

Each role gets its own instructions, context and tool set. A tool a role does not have cannot be
called, and every tool re-checks ownership, so access rules do not depend on the prompt.
Identity (user id) comes from the trusted backend, never from the browser.
"""

import functools
import hashlib
import logging
import uuid
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Any, Callable, Optional

from agno.agent import Agent
from agno.db.in_memory import InMemoryDb
from agno.run.base import RunStatus

from idealoop_ai.llm import router
from idealoop_ai.llm.runner import chat_models
from idealoop_ai.prompts import system_for
from idealoop_ai.safety import mask_pii
from idealoop_ai.models import Role


class AccessDenied(Exception):
    pass


class NotFound(Exception):
    pass


class AssistantFailed(Exception):
    """Claude could not answer (API error, missing credentials...). Never returned as a normal reply."""


@dataclass
class Turn:
    """Per-request state the tools write into."""

    role: Role
    user_id: str
    drafts: list[dict[str, Any]] = field(default_factory=list)
    triggered_reviews: list[str] = field(default_factory=list)

    def add_draft(self, kind: str, idea_ids: list[str], payload: dict[str, Any]) -> None:
        self.drafts.append({"type": kind, "idea_ids": idea_ids, "payload": payload})


@lru_cache
def session_db() -> InMemoryDb:
    return InMemoryDb()


def _user_tag(user_id: str) -> str:
    return hashlib.sha256(user_id.encode()).hexdigest()[:10]


def resolve_session_id(role: Role, user_id: str, requested: Optional[str]) -> str:
    """Sessions are namespaced by role and user, so nobody can continue someone else's chat."""
    prefix = f"{role}-{_user_tag(user_id)}-"
    if requested is None:
        return prefix + uuid.uuid4().hex[:12]
    if not requested.startswith(prefix):
        raise AccessDenied("This chat session belongs to a different user or role.")
    return requested


log = logging.getLogger("idealoop.assistants")


def _masked(tool: Callable) -> Callable:
    """Tool results can contain idea text: mask personal data before the model sees it (A5)."""

    @functools.wraps(tool)  # keeps the name, docstring and signature Agno reads
    async def wrapper(*args, **kwargs):
        result = await tool(*args, **kwargs)
        return mask_pii(result) if isinstance(result, str) else result

    return wrapper


async def run_assistant(
    *,
    turn: Turn,
    session_id: str,
    instructions: str,
    scope: Optional[str],
    tools: list[Callable],
    message: str,
) -> str:
    """One chat turn on the `coach` route; if the primary model fails, the turn is retried on the fallback."""
    last_error = "unknown error"
    for spec, is_fallback in chat_models("coach"):
        agent = Agent(
            name=f"{turn.role}_assistant",
            model=router.build_model(spec),
            system_message=system_for(instructions) + ("\n\n" + mask_pii(scope) if scope else ""),
            tools=[_masked(t) for t in tools],
            db=session_db(),
            add_history_to_context=True,
            num_history_runs=10,
            tool_call_limit=8,
            markdown=True,
            telemetry=False,
        )
        try:
            out = await agent.arun(mask_pii(message), session_id=session_id, user_id=turn.user_id)
        except Exception as exc:  # provider unreachable
            last_error = f"{type(exc).__name__}: {exc}"
        else:
            if out.status != RunStatus.error:
                return out.content if isinstance(out.content, str) else str(out.content or "")
            last_error = str(out.content or "unknown error").strip('"')
        log.warning("Assistant turn failed on %s%s: %s", spec.key, " (fallback)" if is_fallback else "", last_error)
    raise AssistantFailed(last_error)
