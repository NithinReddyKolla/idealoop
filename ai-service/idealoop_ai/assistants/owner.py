"""Implementation-owner assistant: keeps an approved initiative on track and its impact measured.

Sees: the user's own initiatives (ideas where owner_id == user), each with its execution plan,
progress updates and full review.
Subagents: progress-update drafter (turns rough notes into a structured update against the plan).
DRAFT ONLY: updates are returned in `ChatResponse.drafts`; the owner posts them through the backend.
"""

import json
from typing import Optional

from idealoop_ai.agents import extra_agents as xa
from idealoop_ai.agents.llm import format_idea
from idealoop_ai.assistants.common import AccessDenied, NotFound, Turn, resolve_session_id, run_assistant
from idealoop_ai.models import ChatResponse, Idea, OwnerChatRequest
from idealoop_ai.store.base import Store
from idealoop_ai.visibility import full_review_view

INSTRUCTIONS = """
You are the IdeaLoop Delivery Assistant for the owner of an approved initiative. Help them keep
delivery on track and prove its impact.

- Look up the initiative with get_initiative before answering: plan, milestones, KPIs and past updates.
- Compare planned and realised impact KPI by KPI. Be explicit when a KPI has not been measured yet,
  and suggest how to measure it.
- When the owner shares progress notes, use draft_progress_update to turn them into a structured
  update and tell them it is a draft for them to check and post.
- Flag slipping milestones early and suggest concrete recovery options (descoping, help needed,
  re-sequencing). Be direct about risk.
"""


async def _own_initiative(store: Store, user_id: str, idea_id: str) -> Idea:
    idea = await store.get_idea(idea_id)
    if idea is None:
        raise NotFound(f"Initiative {idea_id} not found")
    if idea.owner_id != user_id:
        raise AccessDenied(f"You are not the owner of {idea_id}")
    return idea


async def _progress(store: Store, idea_id: str) -> list[dict]:
    record = await store.get_artifact(idea_id, "progress_updates")
    return (record or {}).get("items", [])


def _tools(store: Store, turn: Turn):
    async def list_my_initiatives() -> str:
        """List the initiatives this user owns, with status and latest progress RAG status."""
        rows = []
        for idea in await store.list_ideas():
            if idea.owner_id != turn.user_id:
                continue
            updates = await _progress(store, idea.id)
            rows.append(
                {
                    "id": idea.id,
                    "title": idea.title,
                    "status": idea.status,
                    "has_plan": bool(await store.get_artifact(idea.id, "execution_plan") or await store.get_delivery(idea.id)),
                    "latest_rag": updates[-1]["overall_status"] if updates else None,
                }
            )
        return json.dumps(rows)

    async def get_initiative(idea_id: str) -> str:
        """Full initiative: idea, execution plan (milestones, planned KPIs), progress updates and AI review.

        Args:
            idea_id: The initiative's idea ID.
        """
        try:
            idea = await _own_initiative(store, turn.user_id, idea_id)
        except (AccessDenied, NotFound) as exc:
            return json.dumps({"error": str(exc)})
        return json.dumps(
            {
                "idea": idea.model_dump(mode="json"),
                # What the app tracks (milestones, planned vs actual metrics), then the AI-drafted plan if any.
                "delivery": await store.get_delivery(idea_id),
                "execution_plan": await store.get_artifact(idea_id, "execution_plan"),
                "progress_updates": await _progress(store, idea_id),
                "review": full_review_view(await store.latest_review(idea_id)),
            },
            default=str,
        )

    async def draft_progress_update(idea_id: str, notes: str) -> str:
        """Turn the owner's rough notes into a structured progress update against the plan. Draft only.

        Args:
            idea_id: The initiative's idea ID.
            notes: The owner's notes: what got done, numbers measured, problems, what's next.
        """
        try:
            idea = await _own_initiative(store, turn.user_id, idea_id)
        except (AccessDenied, NotFound) as exc:
            return json.dumps({"error": str(exc)})
        draft = await xa.draft_progress_update(
            idea, await store.get_artifact(idea_id, "execution_plan"), await _progress(store, idea_id), notes
        )
        turn.add_draft("progress_update", [idea_id], draft.model_dump(mode="json"))
        return draft.model_dump_json()

    return [list_my_initiatives, get_initiative, draft_progress_update]


async def chat(store: Store, user_id: str, req: OwnerChatRequest) -> ChatResponse:
    turn = Turn(role="owner", user_id=user_id)
    session_id = resolve_session_id("owner", user_id, req.session_id)

    scope: Optional[str] = None
    if req.idea_id:
        idea = await _own_initiative(store, user_id, req.idea_id)
        scope = f"The owner opened the chat from initiative {idea.id}.\n{format_idea(idea)}"

    reply = await run_assistant(
        turn=turn,
        session_id=session_id,
        instructions=INSTRUCTIONS,
        scope=scope,
        tools=_tools(store, turn),
        message=req.message,
    )
    return ChatResponse(session_id=session_id, role="owner", reply=reply, drafts=turn.drafts)
