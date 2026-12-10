"""Shared data contracts: ideas, per-agent outputs, review records and API payloads.

The agent output models double as the JSON returned to the backend/frontend, so field names
are part of the integration contract. Change them deliberately.
"""

from datetime import datetime, timezone
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


# ---------------------------------------------------------------------------
# Ideas
# ---------------------------------------------------------------------------

IdeaStatus = Literal[
    "draft", "submitted", "under_review", "approved", "needs_revision", "rejected", "parked", "in_progress", "done"
]


class IdeaInput(BaseModel):
    """The submission form. Matches the organiser's sample data fields."""

    title: str
    department: str
    description: str
    expected_impact: str = ""


class IdeaAnswer(BaseModel):
    """The author's answer to one of the AI's questions (C8). question_id ties it to the review that asked."""

    question_id: Optional[str] = None
    question: str
    answer: str


class Idea(IdeaInput):
    id: str
    status: IdeaStatus = "submitted"
    submitted_by: Optional[str] = None
    owner_id: Optional[str] = Field(default=None, description="Implementation owner, set once approved.")
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)
    answers: list[IdeaAnswer] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Agent outputs (structured outputs from Claude)
# Scores are integers 0-10; the range lives in descriptions because structured outputs do not
# enforce numeric bounds, and code clamps them afterwards.
# ---------------------------------------------------------------------------


class CriterionScore(BaseModel):
    score: int = Field(description="Integer from 0 (very poor) to 10 (excellent).")
    rationale: str = Field(description="One or two sentences citing specifics from the idea or company context.")


# --- Duplicate agent ---

class DuplicateMatchJudgement(BaseModel):
    idea_id: str
    relation: Literal["duplicate", "overlapping", "related", "unrelated"] = Field(
        description="duplicate = same problem and essentially the same solution; overlapping = same problem, "
        "different or partial solution; related = adjacent problem space; unrelated = no real overlap."
    )
    overlap_explanation: str = Field(description="How the two ideas overlap: shared problem, users, mechanism.")
    key_differences: str = Field(description="What one idea covers that the other does not.")
    recommended_action: Literal["merge", "link", "none"]


class DuplicateJudgement(BaseModel):
    verdict: Literal["duplicate", "overlapping", "unique"] = Field(
        description="Overall verdict for the new idea, driven by its strongest match."
    )
    matches: list[DuplicateMatchJudgement]
    summary: str = Field(description="Two sentences a reviewer can read at a glance.")


class DuplicateMatch(DuplicateMatchJudgement):
    title: str
    department: str
    similarity: float = Field(description="Pair score 0-1 (C5: 0.75 x problem similarity + 0.25 x tag overlap).")
    problem_similarity: Optional[float] = None
    solution_similarity: Optional[float] = None
    tag_overlap: Optional[float] = None


class DuplicateResult(BaseModel):
    verdict: Literal["duplicate", "overlapping", "unique"]
    matches: list[DuplicateMatch]
    summary: str


# --- Evaluation agent ---

class EvaluationResult(BaseModel):
    business_impact: CriterionScore
    strategic_alignment: CriterionScore
    innovation: CriterionScore
    clarity: CriterionScore = Field(description="How clearly the problem, solution and expected outcome are stated.")
    aligned_priorities: list[str] = Field(description="Company strategic priorities this idea supports, if any.")
    strengths: list[str]
    concerns: list[str]
    summary: str


# --- Feasibility agent ---

class Risk(BaseModel):
    risk: str
    severity: Literal["low", "medium", "high"]
    mitigation: str


class FeasibilityResult(BaseModel):
    feasibility: CriterionScore
    technical_complexity: Literal["low", "medium", "high"]
    dependencies: list[str] = Field(description="Systems, teams, approvals or other ideas this depends on.")
    risks: list[Risk]
    blockers: list[str] = Field(description="Hard blockers in the current scenario; empty if none.")
    portfolio_conflicts: list[str] = Field(
        description="Conflicts or synergies with existing ideas in the portfolio, referencing their IDs."
    )
    summary: str


# --- Cost / effort agent ---

class CostEstimate(BaseModel):
    cost_effort: CriterionScore = Field(
        description="10 = very cheap and quick to deliver, 0 = very expensive and slow. Higher is better."
    )
    effort_size: Literal["S", "M", "L", "XL"] = Field(description="S <2 person-weeks, M 2-6, L 6-16, XL >16.")
    person_weeks_low: float
    person_weeks_high: float
    estimated_cost_inr_lakh_low: float = Field(description="Build cost in INR lakh, using the company's blended rate.")
    estimated_cost_inr_lakh_high: float
    recurring_cost_note: str = Field(description="Ongoing licence, cloud or maintenance costs; say 'none' if none.")
    team_roles: list[str]
    assumptions: list[str]
    summary: str


# --- Improvement agent ---

class Suggestion(BaseModel):
    area: Literal["scope", "risk", "metrics", "edge_case", "stakeholders", "clarity", "merge"]
    suggestion: str = Field(description="A concrete, actionable change.")
    why: str


class SuccessMetric(BaseModel):
    metric: str
    baseline: str = Field(description="Current value if known or how to measure it; 'unknown' if not stated.")
    target: str
    how_to_measure: str


class ImprovementResult(BaseModel):
    implementation_plan: list[str] = Field(default_factory=list)
    needs_clarification: bool = Field(description="True if the idea is too vague to evaluate with confidence.")
    clarifying_questions: list[str]
    mvp_scope: str = Field(description="The smallest version worth building first, in 2-3 sentences.")
    out_of_scope_for_mvp: list[str]
    suggestions: list[Suggestion]
    success_metrics: list[SuccessMetric]
    refined_title: str
    refined_description: str = Field(description="A sharper rewrite of the idea the submitter could adopt.")
    refined_expected_impact: str


# --- Assess agent (C3): replaces evaluation + feasibility + cost in one call ---

class AssessCriterion(BaseModel):
    score: int = Field(description="Integer 0-10.")
    rationale: str = Field(description="At most 15 words.")


class AssessResult(BaseModel):
    business_impact: AssessCriterion
    strategic_alignment: AssessCriterion
    feasibility: AssessCriterion
    cost_effectiveness: AssessCriterion = Field(description="10 = cheap and quick, 0 = very expensive and slow.")
    innovation: AssessCriterion
    clarity: AssessCriterion
    aligned_priorities: list[str] = Field(description="Names of the company priorities it supports; may be empty.")
    risks: list[Risk] = Field(description="At most 2.")
    effort_size: Literal["S", "M", "L", "XL"] = Field(description="S <2 person-weeks, M 2-6, L 6-16, XL >16.")
    person_weeks_low: float
    person_weeks_high: float
    cost_inr_lakh_low: float
    cost_inr_lakh_high: float
    recurring_cost: str = Field(description='Ongoing licence, cloud or upkeep costs; "none" if none.')
    verdict: str = Field(description='One plain sentence, e.g. "Strong impact and alignment; cost unclear."')


ASSESS_CRITERIA: tuple[str, ...] = (
    "business_impact", "strategic_alignment", "feasibility", "cost_effectiveness", "innovation", "clarity",
)


# --- Improve agent (C4) ---

class ImproveSuggestion(BaseModel):
    area: Literal["scope", "risk", "metrics", "edge_case", "stakeholders", "clarity", "merge"]
    suggestion: str = Field(description="A concrete, actionable change.")
    why: str


class ImproveMetric(BaseModel):
    metric: str
    baseline: str = Field(description='Current value, or "unknown".')
    target: str


class ImproveResult(BaseModel):
    suggestions: list[ImproveSuggestion] = Field(description="Exactly 2 review points.")
    implementation_plan: list[str] = Field(description="Exactly 2 short steps to build the first version.")


# --- Decision (priority) agent ---

class DecisionJudgement(BaseModel):
    recommended_status: Literal["approved", "needs_revision", "parked"]
    recommended_action: Literal["proceed", "merge_with_existing", "clarify_and_resubmit", "route_elsewhere", "park"]
    merge_with_idea_ids: list[str]
    decision_rationale: str = Field(description="Two sentences tying the scores and findings together.")
    next_steps: list[str] = Field(description="At most 3.")
    confidence: Literal["low", "medium", "high"]


class PriorityBreakdownItem(BaseModel):
    criterion: str
    score: int
    weight: float
    weighted_points: float


class PriorityResult(DecisionJudgement):
    priority_score: float = Field(description="Weighted score 0-100, computed in code from the agent scores.")
    priority_band: Literal["P1", "P2", "P3", "P4"]
    breakdown: list[PriorityBreakdownItem]


# ---------------------------------------------------------------------------
# Extra features
# ---------------------------------------------------------------------------


class MergedIdea(BaseModel):
    title: str
    department: str = Field(description="Proposed owning department.")
    description: str
    expected_impact: str
    what_was_taken_from_each: list[str] = Field(description="One entry per source idea: 'IDEA-00X: ...'.")
    conflicts_resolved: list[str]
    contributors_note: str = Field(description="How to credit the original submitters.")


class Milestone(BaseModel):
    name: str
    week_start: int
    week_end: int
    deliverables: list[str]
    exit_criteria: str


class Kpi(BaseModel):
    name: str
    baseline: str
    target: str
    measurement: str
    review_cadence: str


class ExecutionPlan(BaseModel):
    suggested_owner_role: str
    suggested_owner_department: str
    team: list[str]
    milestones: list[Milestone]
    kpis: list[Kpi] = Field(description="Planned impact metrics to compare against realised impact later.")
    risks_to_watch: list[str]
    first_week_actions: list[str]


class Comment(BaseModel):
    author: str
    role: str = "reviewer"
    text: str
    created_at: Optional[datetime] = None


class CommitteeSummary(BaseModel):
    consensus: str
    points_in_favour: list[str]
    points_against: list[str]
    open_questions: list[str]
    unresolved_disagreements: list[str]
    recommended_decision: Literal["approved", "needs_revision", "parked", "undecided"]
    decision_brief: str = Field(description="A one-paragraph brief for the committee chair.")


MilestoneState = Literal["not_started", "on_track", "at_risk", "delayed", "done"]


class MilestoneStatus(BaseModel):
    name: str
    status: MilestoneState
    note: str


class MetricReading(BaseModel):
    kpi: str
    realised_value: str = Field(description="Measured value so far; 'not measured yet' if none.")
    planned_target: str
    on_track: bool
    note: str


class ProgressUpdateDraft(BaseModel):
    overall_status: Literal["green", "amber", "red"]
    summary: str = Field(description="Two or three sentences for stakeholders.")
    milestones: list[MilestoneStatus]
    metrics: list[MetricReading] = Field(description="Realised impact against the planned KPIs.")
    blockers: list[str]
    help_needed: list[str]
    next_steps: list[str]


class ProgressUpdate(ProgressUpdateDraft):
    """A posted update (the owner submitted it through the backend)."""

    author: str
    created_at: datetime = Field(default_factory=utcnow)


class DraftDuplicateHit(BaseModel):
    idea_id: str
    title: str
    department: str
    status: str
    similarity: float


class DraftCheckResult(BaseModel):
    similar_ideas: list[DraftDuplicateHit]
    likely_duplicate: bool
    hint: Optional[str] = None


# ---------------------------------------------------------------------------
# Review records
# ---------------------------------------------------------------------------

# The agents that run (C1-C6), and the legacy result keys the reviewer screens read. Legacy keys are
# filled from the new agents' results (assess -> evaluation/feasibility/cost, improve -> improvement,
# overlap -> duplicate), so those screens keep working unchanged.
PIPELINE_RUNS: tuple[str, ...] = ("triage", "assess", "improve", "overlap", "priority")
MIRRORS: dict[str, tuple[str, ...]] = {
    "assess": ("evaluation", "feasibility", "cost"),
    "improve": ("improvement",),
    "overlap": ("duplicate",),
}
REVIEW_AGENTS: tuple[str, ...] = PIPELINE_RUNS + tuple(m for ms in MIRRORS.values() for m in ms)
# skipped: not run for this review (stopped early on a vague idea, or overlap reused on an update).
RunStatus = Literal["queued", "running", "completed", "failed", "skipped"]
# needs_clarification: stopped after Triage because the idea is too vague to assess (C2).
ReviewStatus = Literal["queued", "running", "completed", "failed", "needs_clarification"]


class AgentRun(BaseModel):
    agent: str
    status: RunStatus = "queued"
    result: Optional[dict[str, Any]] = None
    error: Optional[str] = None
    started_at: Optional[datetime] = None
    finished_at: Optional[datetime] = None
    # One entry per model call: provider, model, tokens, latency, fallback, cost (A3).
    usage: list[dict[str, Any]] = Field(default_factory=list)


class Review(BaseModel):
    id: str
    idea_id: str
    status: ReviewStatus = "queued"
    agents: dict[str, AgentRun]
    created_at: datetime = Field(default_factory=utcnow)
    finished_at: Optional[datetime] = None
    model: str = ""
    # Hash of idea text + answers + models + prompt versions: an identical request reuses this review (A4).
    input_hash: Optional[str] = None
    kind: str = "full"  # full | update
    # previous_review_id, text_hash (idea text without answers), answers_seen {question_id: answer},
    # score_changes {criterion: [before, after]} against the previous assessed review (C8).
    meta: dict[str, Any] = Field(default_factory=dict)


# ---------------------------------------------------------------------------
# API payloads
# ---------------------------------------------------------------------------


class ReviewAccepted(BaseModel):
    review_id: str
    idea_id: str
    status: ReviewStatus
    reused: bool = False  # True when nothing changed and the latest completed review was returned (A4)


class MergeRequest(BaseModel):
    idea_ids: list[str] = Field(min_length=2)


class CommitteeSummaryRequest(BaseModel):
    comments: list[Comment]


Role = Literal["submitter", "reviewer", "owner"]


class SubmitterChatRequest(BaseModel):
    message: str
    session_id: Optional[str] = None
    idea_id: Optional[str] = Field(default=None, description="One of the user's own ideas to discuss.")
    draft: Optional[IdeaInput] = Field(default=None, description="An unsubmitted draft to refine.")


class ReviewerChatRequest(BaseModel):
    message: str
    session_id: Optional[str] = None
    idea_id: Optional[str] = Field(default=None, description="The idea under review, if any.")
    comments: list[Comment] = Field(
        default_factory=list, description="The idea's discussion thread, attached by the backend (it owns comments)."
    )


class OwnerChatRequest(BaseModel):
    message: str
    session_id: Optional[str] = None
    idea_id: Optional[str] = Field(default=None, description="One of the user's own initiatives.")


class ChatResponse(BaseModel):
    session_id: str
    role: Role
    reply: str
    review_triggered: Optional[str] = None
    drafts: list[dict[str, Any]] = Field(
        default_factory=list,
        description="Structured drafts the assistant produced this turn (merge proposal, plan, update...). "
        "Nothing is applied; the UI shows them with a button for the human to apply.",
    )
