"""Assess (C3) and Improve (C4): the two agents that run in parallel after Triage.

Assess replaces the evaluation, feasibility and cost agents with one call. Its result is mapped back into
the old `evaluation`, `feasibility` and `cost` shapes (`to_evaluation` etc.) so the reviewer screens keep
working unchanged. Improve replaces the improvement agent and maps into `improvement` the same way.

Both get Triage's structured reading of the idea, so they do not re-derive problem, solution and metric.
"""

from typing import Optional

from idealoop_ai.agents.llm import clamp_score, format_idea, format_neighbours, run_structured
from idealoop_ai.agents.triage import TriageResult
from idealoop_ai.models import (
    ASSESS_CRITERIA,
    AssessResult,
    CostEstimate,
    CriterionScore,
    EvaluationResult,
    FeasibilityResult,
    Idea,
    ImproveResult,
    ImprovementResult,
    SuccessMetric,
    Suggestion,
)
from idealoop_ai.safety import wrap_data

ASSESS_INSTRUCTIONS = """
You are the Assess agent. Score the idea for THIS company on six criteria, each an integer 0-10 with a
rationale of at most 15 words. Use the full range; do not cluster around 6-7.

business_impact      9-10 company-wide or client-facing, large and measurable; 6-8 several teams, measurable;
                     3-5 one team or vague benefit; 0-2 negligible.
strategic_alignment  9-10 advances one of the top two priorities; 6-8 supports a listed priority; 3-5 tangential;
                     0-2 none, or outside this programme (e.g. facilities requests).
feasibility          9-10 internal team, existing platforms, under 4 weeks; 6-8 moderate integration or one
                     approval; 3-5 big unknowns, new platforms, client or InfoSec approval; 0-2 blocked.
cost_effectiveness   higher = cheaper and quicker. 9-10 S and under INR 3 lakh; 6-8 M; 3-5 L or near the
                     INR 15 lakh fund limit; 0-2 XL or above it.
innovation           9-10 novel for this company; 5-6 sensible use of known tools; 0-2 commodity purchase.
clarity              9-10 problem, users, solution and a measurable outcome all explicit; 5-6 outcome vague;
                     0-2 one-line wish.

Also give: the company priorities it supports (by name), up to 2 risks with severity and a short mitigation,
the effort size (S <2 person-weeks, M 2-6, L 6-16, XL >16), a person-week range, the matching
build cost in INR lakh (person-weeks x the blended rate; purchase and running costs for non-software ideas),
recurring costs, and a one-sentence plain-language verdict (e.g. "Strong impact and alignment; cost unclear.").
Be realistic, not optimistic. Answers to earlier questions count as part of the idea.
"""

IMPROVE_INSTRUCTIONS = """
You are the Improve agent. Make the idea stronger; do not judge it.
- suggestions: exactly 2 review points, the two changes that would improve the idea most, each one short
  sentence of at most 20 words, with its area and a one-line why. If a similar idea is listed, one may be to coordinate with it (area "merge",
  name its ID).
- implementation_plan: exactly 2 steps to build the first version, each at most 20 words.
Keep their intent; do not invent numbers they did not give.
"""


def _triage_block(tri: Optional[TriageResult]) -> str:
    if tri is None:
        return ""
    body = (
        f"Type: {tri.idea_type}\nProblem: {tri.problem or '(not stated)'}\nSolution: {tri.solution or '(not stated)'}\n"
        f"Success metric: {tri.success_metric or '(not stated)'}\nMissing: {', '.join(tri.missing) or 'nothing'}"
    )
    return "\n\nTriage reading of the idea:\n" + wrap_data("triage", body)


async def run_assess(idea: Idea, tri: Optional[TriageResult], neighbours: list[Idea]) -> AssessResult:
    prompt = f"{format_idea(idea)}{_triage_block(tri)}\n\nSimilar existing ideas:\n{format_neighbours(neighbours, idea.id)}"
    result = await run_structured("assess", ASSESS_INSTRUCTIONS, prompt, AssessResult)
    for name in ASSESS_CRITERIA:
        getattr(result, name).score = clamp_score(getattr(result, name).score)
    result.risks = result.risks[:2]
    lo, hi = sorted((max(0.0, result.person_weeks_low), max(0.0, result.person_weeks_high)))
    result.person_weeks_low, result.person_weeks_high = lo, hi
    lo, hi = sorted((max(0.0, result.cost_inr_lakh_low), max(0.0, result.cost_inr_lakh_high)))
    result.cost_inr_lakh_low, result.cost_inr_lakh_high = lo, hi
    return result


async def run_improve(idea: Idea, tri: Optional[TriageResult], neighbours: list[Idea]) -> ImproveResult:
    # Neighbours as title/department/status only: these suggestions are shown to the author.
    prompt = f"{format_idea(idea)}{_triage_block(tri)}\n\nSimilar existing ideas:\n{format_neighbours(neighbours, idea.id)}"
    result = await run_structured("improve", IMPROVE_INSTRUCTIONS, prompt, ImproveResult)
    result.suggestions = result.suggestions[:2]
    result.implementation_plan = [s.strip() for s in result.implementation_plan if s.strip()][:2]
    return result


# --------------------------------------------------------------------------- legacy shapes (reviewer screens)

def _c(a) -> CriterionScore:
    return CriterionScore(score=a.score, rationale=a.rationale)


def _complexity(feasibility: int) -> str:
    return "low" if feasibility >= 7 else "medium" if feasibility >= 4 else "high"


def to_evaluation(a: AssessResult) -> EvaluationResult:
    strengths = [f"{n.replace('_', ' ').capitalize()}: {getattr(a, n).rationale}" for n in ASSESS_CRITERIA if getattr(a, n).score >= 7]
    concerns = [f"{n.replace('_', ' ').capitalize()}: {getattr(a, n).rationale}" for n in ASSESS_CRITERIA if getattr(a, n).score <= 4]
    return EvaluationResult(
        business_impact=_c(a.business_impact),
        strategic_alignment=_c(a.strategic_alignment),
        innovation=_c(a.innovation),
        clarity=_c(a.clarity),
        aligned_priorities=a.aligned_priorities,
        strengths=strengths[:4],
        concerns=concerns[:4],
        summary=a.verdict,
    )


def to_feasibility(a: AssessResult) -> FeasibilityResult:
    return FeasibilityResult(
        feasibility=_c(a.feasibility),
        technical_complexity=_complexity(a.feasibility.score),
        dependencies=[],
        risks=a.risks,
        blockers=[r.risk for r in a.risks if r.severity == "high" and a.feasibility.score <= 2],
        portfolio_conflicts=[],
        summary=a.feasibility.rationale,
    )


def to_cost(a: AssessResult, tri: Optional[TriageResult] = None) -> CostEstimate:
    return CostEstimate(
        cost_effort=_c(a.cost_effectiveness),
        effort_size=a.effort_size,
        person_weeks_low=a.person_weeks_low,
        person_weeks_high=a.person_weeks_high,
        estimated_cost_inr_lakh_low=a.cost_inr_lakh_low,
        estimated_cost_inr_lakh_high=a.cost_inr_lakh_high,
        recurring_cost_note=a.recurring_cost,
        team_roles=[],
        assumptions=[tri.cost_hints] if tri and tri.cost_hints else [],
        summary=a.cost_effectiveness.rationale,
    )


def to_improvement(i: ImproveResult, tri: Optional[TriageResult] = None) -> ImprovementResult:
    return ImprovementResult(
        implementation_plan=i.implementation_plan,
        needs_clarification=bool(tri and tri.completeness == "low"),
        clarifying_questions=[q.text for q in tri.questions] if tri else [],
        mvp_scope=i.implementation_plan[0] if i.implementation_plan else "",
        out_of_scope_for_mvp=[],
        suggestions=[Suggestion(area=s.area, suggestion=s.suggestion, why=s.why) for s in i.suggestions],
        success_metrics=[],
        refined_title=tri.suggested_title if tri else "",
        refined_description="",
        refined_expected_impact="",
    )
