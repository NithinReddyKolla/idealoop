"""The six review agents that run when an idea is submitted.

duplicate, evaluation, feasibility, cost and improvement run in parallel; priority runs last and
combines their outputs into a weighted score (computed in code, so it is never a black box) plus a
recommended status for a human reviewer.
"""

from typing import Optional

from idealoop_ai.agents.llm import clamp_score, format_idea, format_portfolio, run_structured
from idealoop_ai.config import get_settings
from idealoop_ai.embeddings import embed_idea
from idealoop_ai.models import (
    CostEstimate,
    DecisionJudgement,
    DuplicateJudgement,
    DuplicateMatch,
    DuplicateResult,
    EvaluationResult,
    FeasibilityResult,
    Idea,
    IdeaInput,
    ImprovementResult,
    PriorityBreakdownItem,
    PriorityResult,
)
from idealoop_ai.store.base import Store

# ---------------------------------------------------------------------------
# Duplicate & overlap
# ---------------------------------------------------------------------------

DUPLICATE_INSTRUCTIONS = """
You are the Duplicate & Overlap Detection agent of an internal innovation platform.
You receive a new idea and candidate ideas retrieved by embedding similarity. Embedding
similarity is only a hint: decide for yourself, from the problem being solved, the users, and the
mechanism, how each candidate relates to the new idea.

- duplicate: same problem and essentially the same solution (different wording or tool choice counts).
- overlapping: same core problem, but a different or partial solution; worth merging or coordinating.
- related: adjacent problem space; worth linking for awareness.
- unrelated: no meaningful overlap.

Recommend "merge" for duplicates and for overlapping ideas whose combination would be stronger,
"link" for related ideas, "none" otherwise. Explain the overlap concretely (what is shared) and the
key differences (what each adds), so a reviewer can act without reading both ideas in full.
Return one entry per candidate, using the candidate's id exactly as given.
"""

_RELATION_RANK = {"duplicate": 0, "overlapping": 1, "related": 2, "unrelated": 3}


def text_hash(idea: Idea) -> str:
    """Hash of what the AI reads for an idea (text + answers): the key of cached verdicts (A4)."""
    import hashlib

    from idealoop_ai.embeddings import idea_text

    return hashlib.sha256(idea_text(idea).encode("utf-8")).hexdigest()


def _verdict_from(matches: list[DuplicateMatch]) -> str:
    relations = {m.relation for m in matches}
    return "duplicate" if "duplicate" in relations else "overlapping" if "overlapping" in relations else "unique"


async def run_duplicate(
    idea: Idea, store: Store, effort: Optional[str] = None, hits: Optional[list[tuple[Idea, float]]] = None
) -> DuplicateResult:
    """Judge the most similar ideas. `hits` (idea, similarity) can be passed in by the pipeline, which already
    retrieved them; verdicts for unchanged pairs come from the cache, and only new pairs reach the model."""
    s = get_settings()
    if hits is None:
        vector = await embed_idea(idea)
        await store.save_embedding(idea.id, vector)
        hits = await store.search_similar(vector, s.duplicate_top_k, exclude_ids=(idea.id,))
    hits = [(other, sim) for other, sim in hits if sim >= s.duplicate_min_similarity]
    if not hits:
        return DuplicateResult(verdict="unique", matches=[], summary="No existing idea is semantically close to this one.")

    mine = text_hash(idea)
    cached: dict[str, DuplicateMatchJudgement] = {}
    if effort is None:  # a second opinion always asks the model again
        for other, _ in hits:
            hit = await store.get_pair(idea.id, other.id, mine, text_hash(other))
            if hit:
                cached[other.id] = DuplicateMatchJudgement.model_validate(hit)
    todo = [(o, sim) for o, sim in hits if o.id not in cached]

    summary = None
    judged: list[DuplicateMatchJudgement] = list(cached.values())
    if todo:
        candidates = "\n\n".join(f"Embedding similarity: {sim:.2f}\n{format_idea(other, 'candidate')}" for other, sim in todo)
        judgement = await run_structured(
            "duplicate",
            DUPLICATE_INSTRUCTIONS,
            f"New idea:\n{format_idea(idea, 'new_idea')}\n\nCandidates:\n{candidates}",
            DuplicateJudgement,
            effort,
        )
        summary = judgement.summary
        todo_ids = {o.id: o for o, _ in todo}
        for m in judgement.matches:
            if m.idea_id in todo_ids:
                judged.append(m)
                await store.save_pair(idea.id, m.idea_id, mine, text_hash(todo_ids[m.idea_id]), m.model_dump(mode="json"))

    by_id = {other.id: (other, sim) for other, sim in hits}
    matches = [
        DuplicateMatch(
            **m.model_dump(),
            title=by_id[m.idea_id][0].title,
            department=by_id[m.idea_id][0].department,
            similarity=round(by_id[m.idea_id][1], 3),
        )
        for m in judged
        if m.idea_id in by_id and m.relation != "unrelated"
    ]
    matches.sort(key=lambda m: (_RELATION_RANK[m.relation], -m.similarity))
    if summary is None or (cached and todo):
        summary = (
            "Overlaps with " + ", ".join(f"{m.idea_id} ({m.relation})" for m in matches) + "."
            if matches else "No meaningful overlap with similar ideas."
        )
    return DuplicateResult(verdict=_verdict_from(matches), matches=matches, summary=summary)


# ---------------------------------------------------------------------------
# Evaluation
# ---------------------------------------------------------------------------

EVALUATION_INSTRUCTIONS = """
You are the Idea Evaluation agent. Score the idea on four criteria, each an integer 0-10 with a
one- or two-sentence rationale that cites specifics. Use the full range; do not cluster around 6-7.

business_impact
  9-10 company-wide or client-facing, large and measurable (money, incidents, audit risk)
  6-8  several teams, measurable savings or risk reduction
  3-5  one team, or benefit stated vaguely
  0-2  negligible or unmeasurable
strategic_alignment (against the company's strategic priorities)
  9-10 directly advances one of the top two priorities
  6-8  clearly supports a listed priority
  3-5  tangential
  0-2  none, or an area the company explicitly treats as out of scope for this programme
innovation
  9-10 novel approach for this company; 5-6 sensible application of known tools; 0-2 commodity purchase
clarity
  9-10 problem, users, solution and a measurable outcome are all explicit
  5-6  problem and solution clear, outcome vague
  0-2  one-line wish with no detail

List which strategic priorities it supports (by name), its strengths and concerns, and a two-sentence summary.
"""


async def run_evaluation(idea: IdeaInput, effort: Optional[str] = None) -> EvaluationResult:
    result = await run_structured(
        "evaluation", EVALUATION_INSTRUCTIONS, format_idea(idea), EvaluationResult, effort
    )
    for field in ("business_impact", "strategic_alignment", "innovation", "clarity"):
        score = getattr(result, field)
        score.score = clamp_score(score.score)
    return result


# ---------------------------------------------------------------------------
# Feasibility
# ---------------------------------------------------------------------------

FEASIBILITY_INSTRUCTIONS = """
You are the Feasibility agent. Judge how feasible the idea is for THIS company right now: its
technology landscape, team capacity, approval constraints, and what is already in the portfolio.

feasibility score (integer 0-10)
  9-10 internal team can ship it on existing platforms in under 4 weeks, no special approvals
  6-8  feasible with moderate integration work or one approval step
  3-5  significant unknowns, new platforms, client approval, or heavy InfoSec involvement
  0-2  blocked in the current scenario

Name concrete dependencies (systems, teams, approvals), risks with severity and mitigation, any
hard blockers, and conflicts or synergies with existing portfolio ideas (reference their IDs).
Flag platform mismatches explicitly, e.g. building on a tool the company is moving away from.
"""


async def run_feasibility(
    idea: Idea, portfolio: list[Idea], effort: Optional[str] = None
) -> FeasibilityResult:
    result = await run_structured(
        "feasibility",
        FEASIBILITY_INSTRUCTIONS,
        f"{format_idea(idea)}\n\n{format_portfolio(portfolio, exclude_id=idea.id)}",
        FeasibilityResult,
        effort,
    )
    result.feasibility.score = clamp_score(result.feasibility.score)
    return result


# ---------------------------------------------------------------------------
# Cost / effort
# ---------------------------------------------------------------------------

COST_INSTRUCTIONS = """
You are the Cost & Effort Estimation agent. Estimate the effort to deliver a production-ready
first version, using the company's blended engineering rate and constraints.

- effort_size: S (<2 person-weeks), M (2-6), L (6-16), XL (>16).
- Give a person-week range and the matching build-cost range in INR lakh
  (person-weeks x blended rate), plus a note on recurring costs (licences, cloud, hardware, upkeep).
  For non-software ideas, estimate purchase and running costs instead.
- cost_effort score (integer 0-10, higher is better = cheaper/faster):
  9-10 S and under INR 3 lakh; 6-8 M; 3-5 L or near the INR 15 lakh fund limit; 0-2 XL or above it.
- List the roles needed and the assumptions behind the estimate. Be realistic, not optimistic.
"""


async def run_cost(idea: IdeaInput, effort: Optional[str] = None) -> CostEstimate:
    result = await run_structured("cost", COST_INSTRUCTIONS, format_idea(idea), CostEstimate, effort)
    result.cost_effort.score = clamp_score(result.cost_effort.score)
    return result


# ---------------------------------------------------------------------------
# Improvement suggestions
# ---------------------------------------------------------------------------

IMPROVEMENT_INSTRUCTIONS = """
You are the Improvement Coach agent. Your job is to make the idea stronger, not to judge it.

- If the idea is too vague to evaluate with confidence, set needs_clarification and ask the 3-5
  questions that would unblock a reviewer.
- Propose the smallest MVP worth building first, and what to leave out of it.
- Give 3-6 actionable suggestions covering scope, risks and edge cases, success metrics, and
  stakeholders. If an existing portfolio idea overlaps, suggest merging or coordinating (area "merge")
  and name its ID.
- Define 2-4 success metrics with baseline, target and how to measure them.
- Write a refined title, description and expected impact the submitter could adopt as-is.
  Keep the submitter's intent; do not invent numbers they did not give. Mark estimates as estimates.
"""


async def run_improvement(
    idea: IdeaInput, portfolio: list[Idea], effort: Optional[str] = None
) -> ImprovementResult:
    # Brief portfolio (title, department, status only): these suggestions are shown to submitters,
    # who must not see other people's idea text.
    exclude = idea.id if isinstance(idea, Idea) else None
    return await run_structured(
        "improvement",
        IMPROVEMENT_INSTRUCTIONS,
        f"{format_idea(idea)}\n\n{format_portfolio(portfolio, exclude_id=exclude, brief=True)}",
        ImprovementResult,
        effort,
    )


# ---------------------------------------------------------------------------
# Priority & decision
# ---------------------------------------------------------------------------

DECISION_INSTRUCTIONS = """
You are the Review Decision agent. Other agents have already scored the idea and a weighted
priority score was computed from their scores. Recommend the next workflow status for a human
reviewer, who makes the final call.

Guidelines (use judgement, explain any departure):
- needs_revision + merge_with_existing: the duplicate agent found a duplicate or strongly
  overlapping idea; list the IDs to merge with.
- needs_revision + clarify_and_resubmit: the idea is too vague to evaluate (low clarity or the
  improvement agent asked for clarification).
- parked + route_elsewhere: valid request, but it belongs to another process or budget
  (e.g. facilities), or has no strategic alignment.
- parked + park: aligned but low priority right now, or blocked.
- approved + proceed: priority band P1/P2, feasible, no hard blockers.

Write a rationale that ties the scores and findings together, the concrete next steps, and your confidence.
"""


def _band(score: float) -> str:
    if score >= 75:
        return "P1"
    if score >= 60:
        return "P2"
    if score >= 45:
        return "P3"
    return "P4"


def compute_priority(
    evaluation: EvaluationResult, feasibility: FeasibilityResult, cost: CostEstimate
) -> tuple[float, str, list[PriorityBreakdownItem]]:
    s = get_settings()
    rows = [
        ("business_impact", evaluation.business_impact.score, s.weight_business_impact),
        ("strategic_alignment", evaluation.strategic_alignment.score, s.weight_strategic_alignment),
        ("feasibility", feasibility.feasibility.score, s.weight_feasibility),
        ("cost_effort", cost.cost_effort.score, s.weight_cost_effort),
        ("clarity", evaluation.clarity.score, s.weight_clarity),
    ]
    total_weight = sum(w for _, _, w in rows) or 1.0
    breakdown = [
        PriorityBreakdownItem(
            criterion=name, score=score, weight=weight, weighted_points=round(score * 10 * weight / total_weight, 2)
        )
        for name, score, weight in rows
    ]
    total = round(sum(b.weighted_points for b in breakdown), 1)
    return total, _band(total), breakdown


async def run_priority(
    idea: Idea,
    duplicate: DuplicateResult,
    evaluation: EvaluationResult,
    feasibility: FeasibilityResult,
    cost: CostEstimate,
    improvement: ImprovementResult,
) -> PriorityResult:
    score, band, breakdown = compute_priority(evaluation, feasibility, cost)
    findings = "\n".join(
        [
            f"<priority score=\"{score}\" band=\"{band}\">",
            *(f"- {b.criterion}: {b.score}/10 x weight {b.weight}" for b in breakdown),
            "</priority>",
            f"<duplicate_check>{duplicate.model_dump_json()}</duplicate_check>",
            f"<evaluation>{evaluation.model_dump_json()}</evaluation>",
            f"<feasibility>{feasibility.model_dump_json()}</feasibility>",
            f"<cost>{cost.model_dump_json()}</cost>",
            f"<improvement>{improvement.model_dump_json(include={'needs_clarification', 'clarifying_questions', 'mvp_scope'})}</improvement>",
        ]
    )
    decision = await run_structured(
        "priority", DECISION_INSTRUCTIONS, f"{format_idea(idea)}\n\n{findings}", DecisionJudgement
    )
    return PriorityResult(
        **decision.model_dump(), priority_score=score, priority_band=band, breakdown=breakdown
    )
