"""Request and response shapes. JSON uses camelCase to match src/app/core/models.ts."""
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

Department = Literal["QA", "Dev", "DevOps", "DBA", "PMO", "Admin", "Finance", "Product", "Security", "HR"]
IdeaStatus = Literal["Draft", "Submitted", "Under Review", "Approved", "Needs Revision", "Rejected", "Parked"]
Decision = Literal["Approved", "Needs Revision", "Rejected", "Parked"]
ImplStatus = Literal["Not started", "In progress", "At risk", "Completed"]
AnswerKind = Literal["problem", "impact", "cost", "strategy", "detail"]
OverlapLabel = Literal["Likely duplicate", "Overlapping", "Loosely related"]

Name = Annotated[str, Field(min_length=1, max_length=100)]


class Camel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, str_strip_whitespace=True)


# ---------- responses (same shape as the Angular Idea interface) ----------

class AnswerOut(Camel):
    kind: AnswerKind
    question_id: str | None = None
    question: str
    answer: str
    asked_at: str
    answered_at: str


class CommentOut(Camel):
    author: str
    role: Literal["reviewer", "author", "contributor", "ai"]
    text: str
    at: str


class ActivityOut(Camel):
    text: str
    at: str
    by: str


class MilestoneOut(Camel):
    id: int
    name: str
    due: str
    done: bool


class MetricOut(Camel):
    id: int
    name: str
    planned: float
    actual: float
    unit: str = ""


class ReadingOut(Camel):
    metric_id: int
    period: str  # YYYY-MM
    value: float


class ImpactOut(Camel):
    """D10: the latest month's figures and the money they are worth (hours x IMPACT_INR_PER_HOUR)."""
    period: str
    hours: float
    inr: float
    total_inr: float  # every month reported so far


class ImplementationOut(Camel):
    owner: str
    status: ImplStatus
    resources: int
    duration: str
    period: str
    milestones: list[MilestoneOut]
    metrics: list[MetricOut]
    readings: list[ReadingOut] = []
    impact: ImpactOut | None = None


class ImpactValueIn(Camel):
    metric_id: int
    value: float = Field(ge=0, le=1_000_000)


class ImpactCheckIn(Camel):
    """D10: one number per metric for one month, plus an optional note."""
    period: str = Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")
    values: list[ImpactValueIn] = Field(min_length=1, max_length=10)
    note: str = Field(default="", max_length=500)


class TagOut(Camel):
    slug: str
    label: str
    facet: str
    source: Literal["ai", "author", "reviewer"]


class IdeaOut(Camel):
    id: str  # the IDEA-001 code
    title: str
    department: str
    problem: str
    solution: str
    expected_impact: str
    submitted_at: str
    submitted_by: str
    status: IdeaStatus
    answers: list[AnswerOut]
    evaluated_answers: int
    comments: list[CommentOut]
    activity: list[ActivityOut]
    links: list[str]
    merged_into: str | None = None  # code of the idea this one was merged into
    liked_by: list[str] = []  # names of the people who support the idea
    decision_rationale: str = ""
    revision: int = 1  # 1 + times the author adjusted and reshared the idea with AI
    stage_since: str = ""  # when it entered its current stage (Submitted + Under Review = one stage, with the committee)
    implementation: ImplementationOut | None = None
    tags: list[TagOut] = []  # active tags, without ones a person removed


# ---------- requests ----------

class EvaluationIn(Camel):
    """Scorecard computed by the Angular app's engine; the backend only stores it."""

    overall_score: int = Field(ge=0, le=100)
    verdict: str = Field(max_length=100)
    confidence: Literal["High", "Medium", "Low"]
    answer_count: int = Field(default=0, ge=0)
    criteria: list[dict[str, Any]]
    gaps: dict[str, Any] = {}
    suggestions: list[dict[str, Any]] = []
    signals: dict[str, Any] | None = None
    model: str = Field(default="rules-v1", max_length=50)


class OverlapIn(Camel):
    """Closest existing idea, as the Angular engine found it. Stored and auto-linked on submit."""

    idea_id: str
    similarity: float = Field(ge=0, le=1)
    label: OverlapLabel
    shared: list[str] = []
    only_this: list[str] = []
    only_other: list[str] = []


class IdeaCreate(Camel):
    title: str = Field(default="", max_length=200)  # D1: optional; Triage suggests one
    department: Department
    problem: str = Field(default="", max_length=2000)
    solution: str = Field(default="", max_length=4000)  # an autosaved draft may not have it yet
    expected_impact: str = Field(default="", max_length=1000)
    draft: bool = False  # "Save draft": only the author sees it until they submit it for final review
    evaluation: EvaluationIn | None = None
    overlap: OverlapIn | None = None


class IdeaRevise(Camel):
    """Author's adjusted idea ("Adjust idea & reshare with AI"), with the engine's new scorecard."""

    title: str = Field(default="", max_length=200)
    problem: str = Field(default="", max_length=2000)
    solution: str = Field(default="", max_length=4000)  # a draft being autosaved may still be incomplete
    expected_impact: str = Field(default="", max_length=1000)
    department: Department | None = None
    evaluation: EvaluationIn | None = None


class AnswerCreate(Camel):
    kind: AnswerKind
    question_id: str | None = Field(default=None, max_length=20)  # an AI question (C8): saving again replaces the answer
    question: str = Field(min_length=1, max_length=500)
    answer: str = Field(min_length=1, max_length=2000)


class RelationCreate(Camel):
    other_id: str


class CommentCreate(Camel):
    text: str = Field(min_length=1, max_length=2000)


class LikeOut(Camel):
    likes: int
    liked: bool


class DecisionCreate(Camel):
    decision: Decision
    rationale: str = Field(default="", max_length=1000)  # required for everything except Approved
    owner: str | None = Field(default=None, max_length=100)  # implementation owner when approving; defaults to the submitter


class MilestoneDone(Camel):
    id: int
    done: bool


class DeliveryUpdate(Camel):
    """The Delivery tracker form, saved in one go ("Save update")."""

    status: ImplStatus
    owner: str | None = Field(default=None, max_length=100)
    resources: int = Field(default=2, ge=1, le=50)
    duration: str = Field(default="6 weeks", min_length=1, max_length=30)
    milestones: list[MilestoneDone] = []


Period = Literal["Demo month", "Q1 Pilot", "Full Rollout"]


class MetricValues(Camel):
    id: int
    planned: float = Field(ge=0, le=9_999_999_999)
    actual: float = Field(ge=0, le=9_999_999_999)


class MetricsUpdate(Camel):
    """"Update actual metrics" ("Save metrics"): planned and actual for every metric, and the period they cover."""

    period: Period = "Demo month"
    metrics: list[MetricValues]


# ---------- projects ----------

ProjectStatus = Literal["Planning", "In Progress", "On Hold", "Completed"]
ProjectHealth = Literal["On Track", "At Risk", "Delayed"]
ProjectRole = Literal["PMO", "Devs", "QAs", "DevOps", "AI Engineers"]
TaskStatus = Literal["todo", "in_progress", "done"]
Priority = Literal["High", "Medium", "Low"]
DateText = Annotated[str, Field(pattern=r"^(\d{4}-\d{2}-\d{2})?$")]  # YYYY-MM-DD, or "" for none


class RoleAllocation(Camel):
    count: int = Field(default=0, ge=0, le=50)
    hours: int = Field(default=0, ge=0, le=5000)


class Costing(Camel):
    labor_cost: float = Field(default=0, ge=0, le=9_999_999_999)
    infra_cost: float = Field(default=0, ge=0, le=9_999_999_999)
    tooling_cost: float = Field(default=0, ge=0, le=9_999_999_999)
    contingency_cost: float = Field(default=0, ge=0, le=9_999_999_999)
    total_cost: float = 0  # ignored on input: the sum of the four


class ProjectCreate(Camel):
    name: str = Field(min_length=1, max_length=200)
    idea_ids: list[str] = Field(min_length=1)
    description: str = Field(default="", max_length=2000)
    owner: str = Field(min_length=1, max_length=100)
    department: Department
    status: ProjectStatus = "Planning"
    duration: str = Field(default="8 weeks", min_length=1, max_length=30)
    start_date: DateText = ""
    target_date: DateText = ""
    team: list[str] = []  # user names; the owner is always added
    roles: dict[ProjectRole, RoleAllocation] = {}
    costing: Costing = Costing()
    success_metrics: str = Field(default="", max_length=1000)
    expected_roi: str = Field(default="", max_length=500)
    notes: str = Field(default="", max_length=1000)


class ProjectUpdate(Camel):
    """"Update status": any field left out is unchanged."""

    status: ProjectStatus | None = None
    health: ProjectHealth | None = None
    budget_spent: float | None = Field(default=None, ge=0, le=9_999_999_999)
    target_date: DateText | None = None


class ProjectOut(Camel):
    """A row in the portfolio (also the header of the project page)."""

    id: str  # PRJ-001
    name: str
    description: str
    idea_ids: list[str]
    owner: str
    department: str
    status: ProjectStatus
    health: ProjectHealth
    duration: str
    start_date: str
    target_date: str
    team: list[str]
    progress: int  # % of tasks done (milestones when there are no tasks)
    tasks_done: int
    tasks_total: int
    open_risks: int
    roles: dict[str, RoleAllocation]
    total_resources: int
    total_hours: int
    costing: Costing
    budget_spent: float
    expected_roi: str
    success_metrics: str
    notes: str
    created_by: str
    created_at: str


class TaskOut(Camel):
    id: int
    title: str
    assignee: str
    due: str
    priority: Priority
    status: TaskStatus


class TaskCreate(Camel):
    title: str = Field(min_length=1, max_length=200)
    assignee: str = Field(default="", max_length=100)  # a user name, or "" for unassigned
    due: DateText = ""
    priority: Priority = "Medium"
    status: TaskStatus = "todo"


class TaskUpdate(Camel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    assignee: str | None = Field(default=None, max_length=100)
    due: DateText | None = None
    priority: Priority | None = None
    status: TaskStatus | None = None


class MyTaskOut(TaskOut):
    project_id: str
    project_name: str


class ProjectMilestoneOut(Camel):
    id: int
    name: str
    due: str
    done: bool


class ProjectMilestoneCreate(Camel):
    name: str = Field(min_length=1, max_length=200)
    due: DateText = ""


class RiskOut(Camel):
    id: int
    text: str
    severity: Priority
    status: Literal["open", "resolved"]


class RiskCreate(Camel):
    text: str = Field(min_length=1, max_length=1000)
    severity: Priority = "Medium"


class RiskUpdate(Camel):
    status: Literal["open", "resolved"] | None = None
    severity: Priority | None = None


class ProjectActivityOut(Camel):
    text: str
    actor: str
    at: str


class ProgressPoint(Camel):
    date: str
    value: int


class IdeaRef(Camel):
    id: str
    title: str
    status: IdeaStatus
    author: str


class ProjectDetailOut(ProjectOut):
    can_edit: bool  # reviewers, the owner and team members
    ideas: list[IdeaRef]
    tasks: list[TaskOut]
    milestones: list[ProjectMilestoneOut]
    risks: list[RiskOut]
    activity: list[ProjectActivityOut]  # newest first
    progress_history: list[ProgressPoint]


# ---------- notifications ----------

class NotificationOut(Camel):
    id: int
    kind: Literal["idea", "comment", "project", "risk", "system"]
    text: str
    link: str
    at: str
    read: bool


class NotificationsOut(Camel):
    items: list[NotificationOut]  # newest first
    unread: int


# ---------- people and profile ----------

class PersonOut(Camel):
    name: str
    department: str
    role: Literal["Submitter", "Reviewer"]


class ProfileOut(Camel):
    name: str
    role: Literal["Submitter", "Reviewer"]
    department: str
    email: str


class ProfileUpdate(Camel):
    department: Department | None = None
    email: str | None = Field(default=None, max_length=200, pattern=r"^$|^[^@\s]+@[^@\s]+\.[^@\s]+$")


class PasswordChange(Camel):
    current: str = Field(min_length=1, max_length=200)
    new: str = Field(min_length=6, max_length=200)


# ---------- login ----------

class LoginIn(Camel):
    name: Name
    password: str = Field(min_length=1, max_length=200)


class SessionUser(Camel):
    name: str
    role: Literal["Submitter", "Reviewer"]


class AuthOut(Camel):
    token: str
    user: SessionUser
