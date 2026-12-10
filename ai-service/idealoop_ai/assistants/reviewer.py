"""Reviewer assistant: an analyst for reviewers and the committee.

Sees: every idea, every full review, the discussion thread the backend attaches.
Subagents: second opinion (one review agent re-run at deep effort), merge assistant, execution plan,
committee summary.
DRAFT ONLY: it never edits ideas, posts comments or changes status. Drafts are returned in
`ChatResponse.drafts` for the reviewer to apply with a click.
"""

import json
from datetime import date, timedelta
from typing import Literal, Optional

from idealoop_ai.agents import extra_agents as xa
from idealoop_ai.agents import review_agents as ra
from idealoop_ai.agents.llm import format_idea
from idealoop_ai.assistants.common import NotFound, Turn, resolve_session_id, run_assistant
from idealoop_ai.config import get_settings
from idealoop_ai.embeddings import embed
from idealoop_ai.models import ChatResponse, Comment, ReviewerChatRequest
from idealoop_ai.store.base import Store
from idealoop_ai.scoring import queue_entry
from idealoop_ai.visibility import full_review_view

INSTRUCTIONS = """
You are the IdeaLoop Review Analyst, supporting reviewers and the innovation committee. Be
evidence-led and neutral: cite scores, rationale and findings, surface trade-offs, then give a
clear recommendation. The human decides.

- Use the tools to look things up; never guess scores or content.
- For any count ("how many ideas this month?", "which department submits most?"), call portfolio_stats and
  quote its numbers and as_of date. Never count or estimate yourself. Mention idea IDs when listing.
- When the user doubts an AI score, run second_opinion on that agent and compare honestly; say if
  the second run disagrees.
- For overlapping ideas, use draft_merge_proposal. For approved ideas, draft_execution_plan.
  For the discussion thread, summarise_discussion.
- You can only DRAFT. You cannot post comments, edit ideas, merge them or change status. When asked
  to do any of these, prepare the draft (a comment text, a merge proposal, a decision note) and tell
  the reviewer it is ready for them to review and apply.
- When drafting feedback for a submitter, write it to the submitter: constructive and specific,
  without revealing the overall priority score or other people's idea details.

How to answer (the reply is shown in a small chat panel beside the decision box):
- Answer the question asked, first, in one sentence. Then at most 4 short bullets of evidence
  (a score, a finding, an idea ID). No headings, no numbered plans, no acceptance criteria.
- Keep the whole reply under 120 words. A drafted comment or rationale may be up to 80 words,
  written so the reviewer can paste it as is.
- Offer more detail in one short closing question only when it is genuinely useful, e.g. "Want a
  merge proposal?". Never list several follow-up options.
- The priority score is the weighted score shown on the reviewer's screen (0-100, P1-P4); use the
  number from the review, never compute your own.
"""

ReviewAgent = Literal["duplicate", "evaluation", "feasibility", "cost", "improvement"]


def _tools(store: Store, turn: Turn, scoped_idea_id: Optional[str], comments: list[Comment]):
    s = get_settings()

    async def idea_or_error(idea_id: str):
        idea = await store.get_idea(idea_id)
        if idea is None:
            raise NotFound(f"Idea {idea_id} not found")
        return idea

    async def list_ideas(department: Optional[str] = None, status: Optional[str] = None, band: Optional[str] = None) -> str:
        """List ideas with their AI priority score, band and recommendation, highest priority first.

        Args:
            department: Optional department filter, e.g. "DevOps".
            status: Optional workflow status filter, e.g. "submitted".
            band: Optional priority band filter: "P1", "P2", "P3" or "P4".
        """
        rows = []
        settled = await store.settled_reviews()  # R2: the same score the reviewer screens show
        for idea in await store.list_ideas():
            if department and idea.department.lower() != department.lower():
                continue
            if status and idea.status.lower() != status.lower():
                continue
            q = queue_entry(settled.get(idea.id))
            if band and q.get("priority_band") != band:
                continue
            rows.append(
                {
                    "id": idea.id,
                    "title": idea.title,
                    "department": idea.department,
                    "status": idea.status,
                    "score_state": q["state"],
                    "priority_score": q.get("priority_score"),
                    "priority_band": q.get("priority_band"),
                    "ai_recommendation": q.get("recommendation"),
                    "closest_match": q.get("top_match"),
                }
            )
        rows.sort(key=lambda r: r["priority_score"] or -1, reverse=True)
        return json.dumps(rows)

    async def portfolio_stats(
        group_by: Literal["status", "department", "month", "band"] = "status",
        period: Literal["all", "this_month", "last_month", "last_30_days", "this_quarter", "this_year"] = "all",
        department: Optional[str] = None,
        status: Optional[str] = None,
    ) -> str:
        """Count shared ideas (drafts excluded), grouped by status, department, submission month or priority band.
        Use this for EVERY "how many" or "which department has most" question: the counts are exact.

        Args:
            group_by: "status", "department", "month" (submission month) or "band" (P1-P4, or "no score").
            period: Submission date window: "all", "this_month", "last_month", "last_30_days", "this_quarter", "this_year".
            department: Optional department filter, e.g. "QA".
            status: Optional status filter, e.g. "submitted", "under_review", "approved", "needs_revision".
        """
        today = date.today()
        start, end = None, None
        if period == "this_month":
            start = today.replace(day=1)
        elif period == "last_month":
            end = today.replace(day=1)
            start = (end - timedelta(days=1)).replace(day=1)
        elif period == "last_30_days":
            start = today - timedelta(days=30)
        elif period == "this_quarter":
            start = today.replace(month=3 * ((today.month - 1) // 3) + 1, day=1)
        elif period == "this_year":
            start = today.replace(month=1, day=1)
        settled = await store.settled_reviews() if group_by == "band" else {}
        groups: dict[str, list[str]] = {}
        total = 0
        for idea in await store.list_ideas():
            day = idea.created_at.date()
            if (start and day < start) or (end and day >= end):
                continue
            if department and idea.department.lower() != department.lower():
                continue
            if status and idea.status != status.lower().replace(" ", "_"):
                continue
            if group_by == "status":
                key = idea.status
            elif group_by == "department":
                key = idea.department
            elif group_by == "month":
                key = day.strftime("%Y-%m")
            else:
                key = queue_entry(settled.get(idea.id)).get("priority_band") or "no score"
            groups.setdefault(key, []).append(idea.id)
            total += 1
        return json.dumps({
            "as_of": today.isoformat(), "period": period,
            "from": start.isoformat() if start else None, "until_before": end.isoformat() if end else None,
            "total": total,
            "groups": {k: {"count": len(v), "ideas": v[:10]} for k, v in sorted(groups.items(), key=lambda kv: -len(kv[1]))},
        })

    async def search_ideas(query: str, limit: int = 5) -> str:
        """Semantic search across all ideas.

        Args:
            query: What to look for, in natural language.
            limit: Maximum results (default 5).
        """
        hits = await store.search_similar((await embed([query]))[0], max(1, min(limit, 20)))
        return json.dumps(
            [{"id": i.id, "title": i.title, "department": i.department, "status": i.status, "similarity": round(sc, 3)} for i, sc in hits]
        )

    async def get_idea_review(idea_id: str) -> str:
        """Full idea text and its complete latest AI review, including priority and recommendation.

        Args:
            idea_id: The idea ID, e.g. "IDEA-003".
        """
        try:
            idea = await idea_or_error(idea_id)
        except NotFound as exc:
            return json.dumps({"error": str(exc)})
        review = await store.latest_review(idea_id)
        return json.dumps({"idea": idea.model_dump(mode="json"), "review": full_review_view(review)}, default=str)

    async def compare_ideas(idea_ids: list[str]) -> str:
        """Fetch 2-4 ideas and their reviews side by side for comparison.

        Args:
            idea_ids: The idea IDs to compare.
        """
        out = []
        for idea_id in idea_ids[:4]:
            idea = await store.get_idea(idea_id)
            if idea:
                out.append({"idea": idea.model_dump(mode="json"), "review": full_review_view(await store.latest_review(idea_id))})
        return json.dumps(out, default=str)

    async def second_opinion(idea_id: str, review_agent: ReviewAgent) -> str:
        """Re-run one review agent on an idea with deeper reasoning, as a second opinion. Does not overwrite the review.

        Args:
            idea_id: The idea ID.
            review_agent: Which review agent to re-run: duplicate, evaluation, feasibility, cost or improvement.
        """
        try:
            idea = await idea_or_error(idea_id)
        except NotFound as exc:
            return json.dumps({"error": str(exc)})
        portfolio = await store.list_ideas()
        runners = {
            "duplicate": lambda: ra.run_duplicate(idea, store, effort=s.deep_effort),
            "evaluation": lambda: ra.run_evaluation(idea, effort=s.deep_effort),
            "feasibility": lambda: ra.run_feasibility(idea, portfolio, effort=s.deep_effort),
            "cost": lambda: ra.run_cost(idea, effort=s.deep_effort),
            "improvement": lambda: ra.run_improvement(idea, portfolio, effort=s.deep_effort),
        }
        if review_agent not in runners:
            return json.dumps({"error": f"Unknown review agent {review_agent}"})
        result = (await runners[review_agent]()).model_dump(mode="json")
        turn.add_draft("second_opinion", [idea_id], {"agent": review_agent, "result": result})
        return json.dumps({"agent": review_agent, "second_opinion": result})

    async def draft_merge_proposal(idea_ids: list[str]) -> str:
        """Draft one combined idea from 2+ overlapping ideas. Draft only; nothing is merged.

        Args:
            idea_ids: The overlapping idea IDs, e.g. ["IDEA-001", "IDEA-002", "IDEA-003"].
        """
        ideas = [i for i in [await store.get_idea(x) for x in dict.fromkeys(idea_ids)] if i]
        if len(ideas) < 2:
            return json.dumps({"error": "Need at least two existing ideas to merge."})
        merged = await xa.merge_ideas(ideas)
        turn.add_draft("merge_proposal", [i.id for i in ideas], merged.model_dump(mode="json"))
        return merged.model_dump_json()

    async def draft_execution_plan(idea_id: str) -> str:
        """Draft an execution plan (owner, milestones, KPIs) for an idea. Draft only.

        Args:
            idea_id: The idea ID.
        """
        try:
            idea = await idea_or_error(idea_id)
        except NotFound as exc:
            return json.dumps({"error": str(exc)})
        plan = await xa.execution_plan(idea, await store.latest_review(idea_id))
        turn.add_draft("execution_plan", [idea_id], plan.model_dump(mode="json"))
        return plan.model_dump_json()

    async def summarise_discussion() -> str:
        """Summarise the reviewer discussion on the idea in scope into a committee decision brief."""
        if not scoped_idea_id:
            return json.dumps({"error": "Open the chat from an idea to summarise its discussion."})
        if not comments:
            return json.dumps({"error": "There are no comments on this idea yet."})
        idea = await idea_or_error(scoped_idea_id)
        summary = await xa.committee_summary(idea, comments, await store.latest_review(scoped_idea_id))
        turn.add_draft("committee_summary", [scoped_idea_id], summary.model_dump(mode="json"))
        return summary.model_dump_json()

    return [
        list_ideas,
        portfolio_stats,
        search_ideas,
        get_idea_review,
        compare_ideas,
        second_opinion,
        draft_merge_proposal,
        draft_execution_plan,
        summarise_discussion,
    ]


async def chat(store: Store, user_id: str, req: ReviewerChatRequest) -> ChatResponse:
    turn = Turn(role="reviewer", user_id=user_id)
    session_id = resolve_session_id("reviewer", user_id, req.session_id)

    scope = None
    if req.idea_id:
        idea = await store.get_idea(req.idea_id)
        if idea is None:
            raise NotFound(f"Idea {req.idea_id} not found")
        scope = (
            f"The reviewer opened the chat from idea {idea.id} ({len(req.comments)} comments in its thread). "
            f"Call get_idea_review before discussing its scores.\n{format_idea(idea)}"
        )

    reply = await run_assistant(
        turn=turn,
        session_id=session_id,
        instructions=INSTRUCTIONS,
        scope=scope,
        tools=_tools(store, turn, req.idea_id, req.comments),
        message=req.message,
    )
    return ChatResponse(session_id=session_id, role="reviewer", reply=reply, drafts=turn.drafts)
