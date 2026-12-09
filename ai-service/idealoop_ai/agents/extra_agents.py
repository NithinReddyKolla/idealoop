"""On-demand agents: pre-submit duplicate check, merge assistant, execution plan, committee summary."""

from idealoop_ai.agents.llm import format_idea, run_structured
from idealoop_ai.config import get_settings
from idealoop_ai.embeddings import embed_idea
from idealoop_ai.models import (
    Comment,
    CommitteeSummary,
    DraftCheckResult,
    DraftDuplicateHit,
    ExecutionPlan,
    Idea,
    IdeaInput,
    MergedIdea,
    ProgressUpdateDraft,
    Review,
)
from idealoop_ai.store.base import Store

# ---------------------------------------------------------------------------
# Pre-submit duplicate check: embeddings only, no LLM call, so it can run as the user types.
# ---------------------------------------------------------------------------

async def draft_duplicate_check(draft: IdeaInput, store: Store, k: int = 5) -> DraftCheckResult:
    vector = await embed_idea(draft)
    hits = [
        (idea, sim)
        for idea, sim in await store.search_similar(vector, k)
        if sim >= get_settings().duplicate_min_similarity
    ]
    similar = [
        DraftDuplicateHit(
            idea_id=i.id, title=i.title, department=i.department, status=i.status, similarity=round(s, 3)
        )
        for i, s in hits
    ]
    likely = bool(similar) and similar[0].similarity >= get_settings().draft_likely_duplicate_similarity
    hint = (
        f"This looks close to {similar[0].idea_id} ({similar[0].title}). "
        "Consider commenting on or extending it instead of submitting a new idea."
        if likely
        else None
    )
    return DraftCheckResult(similar_ideas=similar, likely_duplicate=likely, hint=hint)


# ---------------------------------------------------------------------------
# Merge assistant
# ---------------------------------------------------------------------------

MERGE_INSTRUCTIONS = """
You are the Merge Assistant. Several employees submitted overlapping ideas. Draft ONE combined
idea that keeps the strongest parts of each, resolves conflicts (e.g. competing tool choices) in
favour of the company's current landscape and priorities, and states a single measurable expected
impact. Do not lose any submitter's core concern. Record what was taken from each source idea,
which conflicts you resolved and how, and how to credit the original submitters.
"""


async def merge_ideas(ideas: list[Idea]) -> MergedIdea:
    sources = "\n\n".join(format_idea(i, "source_idea") for i in ideas)
    return await run_structured("merge", MERGE_INSTRUCTIONS, sources, MergedIdea)


# ---------------------------------------------------------------------------
# Execution plan (on approval)
# ---------------------------------------------------------------------------

PLAN_INSTRUCTIONS = """
You are the Execution Planning agent. The idea has been approved. Turn it into an execution plan
the internal team can start on Monday: a suggested owner role and department, the team, 3-6
milestones with week ranges, deliverables and exit criteria, and 2-5 KPIs with baseline, target,
measurement method and review cadence. The KPIs are the "planned impact" that realised impact will
be tracked against, so make them measurable. Respect the company's capacity and approval constraints.
"""


async def execution_plan(idea: Idea, review: Review | None) -> ExecutionPlan:
    context = ""
    if review:
        keep = ("feasibility", "cost", "improvement", "priority")
        context = "\n".join(
            f"<{name}_review>{run.result}</{name}_review>"
            for name, run in review.agents.items()
            if name in keep and run.result
        )
    return await run_structured(
        "execution_plan", PLAN_INSTRUCTIONS, f"{format_idea(idea)}\n\n{context}", ExecutionPlan
    )


# ---------------------------------------------------------------------------
# Committee summary
# ---------------------------------------------------------------------------

COMMITTEE_INSTRUCTIONS = """
You are the Committee Secretary. Summarise the review discussion on an idea for the committee
chair: where reviewers agree, the arguments for and against, open questions, and disagreements that
are still unresolved. Attribute points to reviewers by name where it matters. Recommend a decision
only if the discussion supports one; otherwise say "undecided". Stay neutral and faithful to what
was actually said; the AI review scores are background, not votes.
"""


async def committee_summary(idea: Idea, comments: list[Comment], review: Review | None) -> CommitteeSummary:
    thread = "\n".join(
        f"- {c.author} ({c.role}){' at ' + c.created_at.isoformat() if c.created_at else ''}: {c.text}"
        for c in comments
    )
    background = ""
    if review and review.agents.get("priority") and review.agents["priority"].result:
        p = review.agents["priority"].result
        background = (
            f"<ai_review priority_score=\"{p.get('priority_score')}\" band=\"{p.get('priority_band')}\" "
            f"recommended=\"{p.get('recommended_status')}\">{p.get('decision_rationale')}</ai_review>"
        )
    return await run_structured(
        "committee_summary",
        COMMITTEE_INSTRUCTIONS,
        f"{format_idea(idea)}\n\n{background}\n\n<discussion>\n{thread}\n</discussion>",
        CommitteeSummary,
    )


# ---------------------------------------------------------------------------
# Progress update (implementation owner)
# ---------------------------------------------------------------------------

PROGRESS_INSTRUCTIONS = """
You are the Progress Reporting agent. An implementation owner gave you rough notes about their
initiative. Turn them into a structured status update against the execution plan: the status of
each milestone, realised values for each planned KPI (say "not measured yet" rather than inventing
a number), blockers, help needed and next steps. Set overall_status green / amber / red honestly:
amber if any milestone is at risk or a KPI is off track, red if a milestone is delayed with no
recovery plan. Use only facts from the notes, the plan and earlier updates.
"""


async def draft_progress_update(
    idea: Idea, plan: dict | None, previous: list[dict], notes: str
) -> ProgressUpdateDraft:
    history = "\n".join(f"<previous_update>{u}</previous_update>" for u in previous[-3:])
    return await run_structured(
        "progress_update",
        PROGRESS_INSTRUCTIONS,
        f"{format_idea(idea)}\n\n<execution_plan>{plan or 'no plan recorded'}</execution_plan>\n"
        f"{history}\n\n<owner_notes>\n{notes}\n</owner_notes>",
        ProgressUpdateDraft,
    )
