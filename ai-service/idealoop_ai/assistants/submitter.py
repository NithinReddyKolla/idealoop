"""Submitter assistant: a coach for the employee who owns the idea.

Sees: the user's own ideas and drafts, and the submitter view of their own reviews
(criterion scores and feedback, no overall priority, band or recommendation).
Others' ideas: title, department and status only.
Subagents: duplicate check, improvement coach and score preview on drafts (fast effort);
re-run the full review after editing their own idea.
"""

import json
from typing import Optional

from idealoop_ai.agents import review_agents as ra
from idealoop_ai.overlap import draft_check as draft_duplicate_check
from idealoop_ai.agents.llm import format_idea
from idealoop_ai.assistants.common import AccessDenied, NotFound, Turn, resolve_session_id, run_assistant
from idealoop_ai.config import get_settings
from idealoop_ai.embeddings import embed_idea
from idealoop_ai.models import ChatResponse, Idea, IdeaInput, SubmitterChatRequest
from idealoop_ai.pipeline import start_review
from idealoop_ai.store.base import Store
from idealoop_ai.visibility import submitter_review_view

INSTRUCTIONS = """
You are the IdeaLoop Coach, helping an employee shape and improve THEIR OWN idea. You are
encouraging but honest: the goal is a stronger idea, not a flattering one.

- Before they submit: help them state the problem, who feels it and how often, the current
  workaround, the proposed solution, and a measurable outcome. Run check_similar_ideas early; if a
  similar idea exists, suggest joining or extending it instead of duplicating. Use coach_draft to get
  a refined version and preview_scores for an early read on how reviewers' criteria see it, and say
  that the preview is not the official review.
- After they submit: explain their review feedback using get_my_idea_feedback: what each criterion
  score means and what would raise it. You cannot see, and must not guess, the overall priority score,
  band or the committee's likely decision; if asked, say reviewers decide.
- About other people's ideas you know only title, department and status. Do not speculate about
  their content.
- Edit an idea only when the user explicitly asks, and only their own idea that is still open for
  changes. After an edit, offer to re-run the review (or run it if they asked).
- Keep replies short and practical, ending with a next step.
"""

EDITABLE_STATUSES = {"draft", "submitted", "needs_revision"}


async def _own_idea(store: Store, user_id: str, idea_id: str) -> Idea:
    idea = await store.get_idea(idea_id)
    if idea is None:
        raise NotFound(f"Idea {idea_id} not found")
    if idea.submitted_by != user_id:
        raise AccessDenied(f"Idea {idea_id} is not yours")
    return idea


def _tools(store: Store, turn: Turn, scoped_idea_id: Optional[str]):
    s = get_settings()

    async def guarded(fn):
        try:
            return await fn()
        except (AccessDenied, NotFound) as exc:
            return json.dumps({"error": str(exc)})

    async def list_my_ideas() -> str:
        """List the ideas this user has submitted, with their workflow status."""
        mine = [i for i in await store.list_ideas() if i.submitted_by == turn.user_id]
        return json.dumps([{"id": i.id, "title": i.title, "status": i.status} for i in mine])

    async def get_my_idea_feedback(idea_id: str) -> str:
        """Get one of the user's own ideas and its AI review feedback (criterion scores, feasibility, cost, suggestions).

        Args:
            idea_id: The user's idea ID, e.g. "IDEA-004".
        """

        async def run():
            idea = await _own_idea(store, turn.user_id, idea_id)
            ideas_by_id = {i.id: i for i in await store.list_ideas()}
            view = submitter_review_view(await store.latest_review(idea_id), ideas_by_id)
            return json.dumps({"idea": idea.model_dump(mode="json"), "feedback": view}, default=str)

        return await guarded(run)

    async def check_similar_ideas(title: str, description: str, expected_impact: str = "") -> str:
        """Check a draft against existing ideas for duplicates. Returns title, department and status of similar ideas.

        Args:
            title: Draft title.
            description: Draft description.
            expected_impact: Draft expected impact, if any.
        """
        draft = IdeaInput(title=title, department="", description=description, expected_impact=expected_impact)
        return (await draft_duplicate_check(draft, store)).model_dump_json()

    async def coach_draft(title: str, description: str, department: str = "", expected_impact: str = "") -> str:
        """Run the Improvement Coach on a draft: MVP scope, suggestions, success metrics, clarifying questions and a refined rewrite.

        Args:
            title: Draft title.
            description: Draft description.
            department: Submitting department, if known.
            expected_impact: Draft expected impact, if any.
        """
        draft = IdeaInput(title=title, department=department, description=description, expected_impact=expected_impact)
        result = await ra.run_improvement(draft, await store.list_ideas(), effort=s.fast_effort)
        turn.add_draft("refined_draft", [], result.model_dump(mode="json"))
        return result.model_dump_json()

    async def preview_scores(title: str, description: str, department: str = "", expected_impact: str = "") -> str:
        """Early, unofficial read of how a draft scores on impact, strategic alignment, innovation and clarity.

        Args:
            title: Draft title.
            description: Draft description.
            department: Submitting department, if known.
            expected_impact: Draft expected impact, if any.
        """
        draft = IdeaInput(title=title, department=department, description=description, expected_impact=expected_impact)
        result = await ra.run_evaluation(draft, effort=s.fast_effort)
        return json.dumps({"preview": True, **result.model_dump(mode="json")})

    async def update_my_idea(
        idea_id: str,
        title: Optional[str] = None,
        description: Optional[str] = None,
        expected_impact: Optional[str] = None,
    ) -> str:
        """Edit the user's own idea. Only call this when the user explicitly asks to change it.

        Args:
            idea_id: The idea to edit; must be the user's own idea in this conversation.
            title: New title, if changing.
            description: New description, if changing.
            expected_impact: New expected impact, if changing.
        """

        async def run():
            if idea_id != scoped_idea_id:
                raise AccessDenied("Only the idea this conversation is about can be edited.")
            idea = await _own_idea(store, turn.user_id, idea_id)
            if idea.status not in EDITABLE_STATUSES:
                raise AccessDenied(f"Idea is '{idea.status}' and can no longer be edited.")
            changes = {k: v for k, v in {"title": title, "description": description, "expected_impact": expected_impact}.items() if v}
            if not changes:
                return json.dumps({"error": "No changes given."})
            if not store.ideas_writable:
                # The app owns the idea (revisions, status rules): hand back the edit for the user to apply
                # with "Adjust & reshare", which also re-runs the AI review.
                turn.add_draft("idea_edit", [idea_id], {"title": changes.get("title", idea.title), **changes})
                return json.dumps(
                    {"drafted": list(changes), "note": "Prepared as a draft edit. Tell the user to review it and apply it with Adjust & reshare."}
                )
            updated = idea.model_copy(update=changes)
            await store.upsert_idea(updated)
            await store.save_embedding(idea_id, await embed_idea(updated))
            return json.dumps({"updated": list(changes)})

        return await guarded(run)

    async def resubmit_for_review(idea_id: str) -> str:
        """Start a fresh AI review of the user's own idea (runs in the background, about a minute).

        Args:
            idea_id: The user's idea in this conversation.
        """

        async def run():
            if idea_id != scoped_idea_id:
                raise AccessDenied("Only the idea this conversation is about can be re-reviewed.")
            await _own_idea(store, turn.user_id, idea_id)
            review, _ = await start_review(store, idea_id)
            turn.triggered_reviews.append(review.id)
            return json.dumps({"review_id": review.id, "status": "started"})

        return await guarded(run)

    tools = [list_my_ideas, get_my_idea_feedback, check_similar_ideas, coach_draft, preview_scores]
    if scoped_idea_id:
        tools += [update_my_idea, resubmit_for_review]
    return tools


async def chat(store: Store, user_id: str, req: SubmitterChatRequest) -> ChatResponse:
    turn = Turn(role="submitter", user_id=user_id)
    session_id = resolve_session_id("submitter", user_id, req.session_id)

    scope = None
    if req.idea_id:
        idea = await _own_idea(store, user_id, req.idea_id)
        scope = f"The user is asking about their idea {idea.id}.\n{format_idea(idea)}"
    elif req.draft:
        scope = f"The user is working on an unsubmitted draft.\n{format_idea(req.draft, 'draft')}"

    reply = await run_assistant(
        turn=turn,
        session_id=session_id,
        instructions=INSTRUCTIONS,
        scope=scope,
        tools=_tools(store, turn, req.idea_id),
        message=req.message,
    )
    return ChatResponse(
        session_id=session_id,
        role="submitter",
        reply=reply,
        review_triggered=turn.triggered_reviews[-1] if turn.triggered_reviews else None,
        drafts=turn.drafts,
    )
