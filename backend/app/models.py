"""SQLAlchemy mappings for the tables in app/schema_postgres.sql (PostgreSQL / Supabase).

The schema script owns the tables; these classes only map them (never call create_all).
Times are stored as UTC without a time zone (TIMESTAMP).
"""
from datetime import date, datetime, timezone
from decimal import Decimal

from sqlalchemy import BigInteger, Computed, Date, DateTime, ForeignKey, Integer, Numeric, SmallInteger, String, Unicode
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "Users"

    id: Mapped[int] = mapped_column("Id", Integer, primary_key=True)
    name: Mapped[str] = mapped_column("Name", Unicode(100))
    email: Mapped[str | None] = mapped_column("Email", Unicode(200))
    department: Mapped[str | None] = mapped_column("Department", String(20))
    role: Mapped[str] = mapped_column("Role", String(20), default="Submitter")
    password_hash: Mapped[str | None] = mapped_column("PasswordHash", String(200))
    is_active: Mapped[bool] = mapped_column("IsActive", default=True)
    # Computed by the database from Role (True for reviewers); never written by the app (see schema_postgres.sql).
    is_reviewer: Mapped[bool] = mapped_column("IsReviewer", Computed("CASE WHEN Role = 'Reviewer' THEN 1 ELSE 0 END", persisted=True))
    created_at: Mapped[datetime] = mapped_column("CreatedAt", DateTime, default=utcnow)


class Idea(Base):
    __tablename__ = "Ideas"

    id: Mapped[int] = mapped_column("Id", Integer, primary_key=True)
    # Computed by the database from Id (IDEA-001); never written by the app. The real expression is in
    # schema_postgres.sql; the one below is only a marker for SQLAlchemy (the app never creates tables).
    code: Mapped[str] = mapped_column(
        "Code",
        String(15),
        Computed("CAST('IDEA-' + CASE WHEN Id < 1000 THEN RIGHT('00' + CAST(Id AS VARCHAR(10)), 3) ELSE CAST(Id AS VARCHAR(10)) END AS VARCHAR(15))", persisted=True),
    )
    title: Mapped[str] = mapped_column("Title", Unicode(200))
    department: Mapped[str] = mapped_column("Department", String(20))
    problem: Mapped[str] = mapped_column("Problem", Unicode(2000), default="")
    solution: Mapped[str] = mapped_column("Solution", Unicode(4000))
    expected_impact: Mapped[str] = mapped_column("ExpectedImpact", Unicode(1000))
    status: Mapped[str] = mapped_column("Status", String(20), default="Submitted")
    submitted_by_id: Mapped[int] = mapped_column("SubmittedById", ForeignKey("Users.Id"))
    submitted_at: Mapped[datetime] = mapped_column("SubmittedAt", DateTime, default=utcnow)
    current_evaluation_id: Mapped[int | None] = mapped_column("CurrentEvaluationId", BigInteger)
    overall_score: Mapped[int | None] = mapped_column("OverallScore", SmallInteger)
    merged_into_id: Mapped[int | None] = mapped_column("MergedIntoId", ForeignKey("Ideas.Id"))
    decision_rationale: Mapped[str] = mapped_column("DecisionRationale", Unicode(1000), default="")
    updated_at: Mapped[datetime] = mapped_column("UpdatedAt", DateTime, default=utcnow, onupdate=utcnow)

    submitter: Mapped[User] = relationship(foreign_keys=[submitted_by_id])
    answers: Mapped[list["IdeaAnswer"]] = relationship(order_by="IdeaAnswer.seq")
    comments: Mapped[list["Comment"]] = relationship(order_by=lambda: (Comment.created_at, Comment.id))
    events: Mapped[list["IdeaEvent"]] = relationship(order_by=lambda: (IdeaEvent.created_at, IdeaEvent.id))
    implementation: Mapped["Implementation | None"] = relationship()
    likes: Mapped[list["IdeaLike"]] = relationship(order_by=lambda: IdeaLike.created_at)
    tags: Mapped[list["IdeaTag"]] = relationship(viewonly=True)


class IdeaAnswer(Base):
    __tablename__ = "IdeaAnswers"

    id: Mapped[int] = mapped_column("Id", BigInteger, primary_key=True)
    idea_id: Mapped[int] = mapped_column("IdeaId", ForeignKey("Ideas.Id"))
    seq: Mapped[int] = mapped_column("Seq", SmallInteger)
    kind: Mapped[str] = mapped_column("Kind", String(10))
    question: Mapped[str] = mapped_column("Question", Unicode(500))
    answer: Mapped[str] = mapped_column("Answer", Unicode(2000))
    question_id: Mapped[str | None] = mapped_column("QuestionId", String(20), nullable=True)
    asked_at: Mapped[datetime] = mapped_column("AskedAt", DateTime, default=utcnow)
    answered_at: Mapped[datetime] = mapped_column("AnsweredAt", DateTime, default=utcnow)


class IdeaEvaluation(Base):
    __tablename__ = "IdeaEvaluations"

    id: Mapped[int] = mapped_column("Id", BigInteger, primary_key=True)
    idea_id: Mapped[int] = mapped_column("IdeaId", ForeignKey("Ideas.Id"))
    version: Mapped[int] = mapped_column("Version", SmallInteger)
    answer_count: Mapped[int] = mapped_column("AnswerCount", SmallInteger, default=0)
    overall_score: Mapped[int] = mapped_column("OverallScore", SmallInteger)
    verdict: Mapped[str] = mapped_column("Verdict", Unicode(100))
    confidence: Mapped[str] = mapped_column("Confidence", String(6))
    criteria_json: Mapped[str] = mapped_column("CriteriaJson", Unicode)
    gaps_json: Mapped[str] = mapped_column("GapsJson", Unicode, default="{}")
    suggestions_json: Mapped[str] = mapped_column("SuggestionsJson", Unicode, default="[]")
    signals_json: Mapped[str | None] = mapped_column("SignalsJson", Unicode)
    model: Mapped[str] = mapped_column("Model", String(50), default="rules-v1")
    created_at: Mapped[datetime] = mapped_column("CreatedAt", DateTime, default=utcnow)


class IdeaRelation(Base):
    """One row per pair of ideas, always stored with idea_a_id < idea_b_id."""

    __tablename__ = "IdeaRelations"

    idea_a_id: Mapped[int] = mapped_column("IdeaAId", ForeignKey("Ideas.Id"), primary_key=True)
    idea_b_id: Mapped[int] = mapped_column("IdeaBId", ForeignKey("Ideas.Id"), primary_key=True)
    similarity: Mapped[Decimal | None] = mapped_column("Similarity", Numeric(4, 3))
    overlap_label: Mapped[str | None] = mapped_column("OverlapLabel", String(20))
    shared_concepts: Mapped[str] = mapped_column("SharedConcepts", Unicode, default="[]")
    only_a_concepts: Mapped[str] = mapped_column("OnlyAConcepts", Unicode, default="[]")
    only_b_concepts: Mapped[str] = mapped_column("OnlyBConcepts", Unicode, default="[]")
    status: Mapped[str] = mapped_column("Status", String(15), default="Suggested")
    action_by_id: Mapped[int | None] = mapped_column("ActionById", ForeignKey("Users.Id"))
    computed_at: Mapped[datetime | None] = mapped_column("ComputedAt", DateTime)
    updated_at: Mapped[datetime] = mapped_column("UpdatedAt", DateTime, default=utcnow, onupdate=utcnow)


class Comment(Base):
    __tablename__ = "Comments"

    id: Mapped[int] = mapped_column("Id", BigInteger, primary_key=True)
    idea_id: Mapped[int] = mapped_column("IdeaId", ForeignKey("Ideas.Id"))
    author_id: Mapped[int] = mapped_column("AuthorId", ForeignKey("Users.Id"))
    role: Mapped[str] = mapped_column("Role", String(12))
    kind: Mapped[str] = mapped_column("Kind", String(10), default="Comment")
    parent_id: Mapped[int | None] = mapped_column("ParentId", ForeignKey("Comments.Id"))
    body: Mapped[str] = mapped_column("Body", Unicode(2000))
    created_at: Mapped[datetime] = mapped_column("CreatedAt", DateTime, default=utcnow)

    author: Mapped[User] = relationship()


class IdeaEvent(Base):
    __tablename__ = "IdeaEvents"

    id: Mapped[int] = mapped_column("Id", BigInteger, primary_key=True)
    idea_id: Mapped[int] = mapped_column("IdeaId", ForeignKey("Ideas.Id"))
    event_type: Mapped[str] = mapped_column("EventType", String(20))
    from_status: Mapped[str | None] = mapped_column("FromStatus", String(20))
    to_status: Mapped[str | None] = mapped_column("ToStatus", String(20))
    message: Mapped[str] = mapped_column("Message", Unicode(400))
    data_json: Mapped[str | None] = mapped_column("DataJson", Unicode)
    actor_id: Mapped[int] = mapped_column("ActorId", ForeignKey("Users.Id"))
    created_at: Mapped[datetime] = mapped_column("CreatedAt", DateTime, default=utcnow)

    actor: Mapped[User] = relationship()


class Implementation(Base):
    __tablename__ = "Implementations"

    idea_id: Mapped[int] = mapped_column("IdeaId", ForeignKey("Ideas.Id"), primary_key=True)
    owner_id: Mapped[int] = mapped_column("OwnerId", ForeignKey("Users.Id"))
    status: Mapped[str] = mapped_column("Status", String(12), default="Not started")
    started_at: Mapped[datetime] = mapped_column("StartedAt", DateTime, default=utcnow)
    target_date: Mapped[date | None] = mapped_column("TargetDate", Date)
    resources: Mapped[int] = mapped_column("Resources", SmallInteger, default=2)
    duration: Mapped[str] = mapped_column("Duration", String(30), default="6 weeks")
    period: Mapped[str] = mapped_column("Period", String(20), default="Demo month")
    completed_at: Mapped[datetime | None] = mapped_column("CompletedAt", DateTime)
    updated_at: Mapped[datetime] = mapped_column("UpdatedAt", DateTime, default=utcnow, onupdate=utcnow)

    owner: Mapped[User] = relationship()
    milestones: Mapped[list["Milestone"]] = relationship(order_by="Milestone.sort_order")
    metrics: Mapped[list["ImpactMetric"]] = relationship(order_by="ImpactMetric.sort_order")


class Milestone(Base):
    __tablename__ = "Milestones"

    id: Mapped[int] = mapped_column("Id", Integer, primary_key=True)
    idea_id: Mapped[int] = mapped_column("IdeaId", ForeignKey("Implementations.IdeaId"))
    sort_order: Mapped[int] = mapped_column("SortOrder", SmallInteger)
    name: Mapped[str] = mapped_column("Name", Unicode(200))
    due_date: Mapped[date] = mapped_column("DueDate", Date)
    is_done: Mapped[bool] = mapped_column("IsDone", default=False)
    completed_at: Mapped[datetime | None] = mapped_column("CompletedAt", DateTime)


class ImpactMetric(Base):
    __tablename__ = "ImpactMetrics"

    id: Mapped[int] = mapped_column("Id", Integer, primary_key=True)
    idea_id: Mapped[int] = mapped_column("IdeaId", ForeignKey("Implementations.IdeaId"))
    sort_order: Mapped[int] = mapped_column("SortOrder", SmallInteger)
    name: Mapped[str] = mapped_column("Name", Unicode(100))
    unit: Mapped[str | None] = mapped_column("Unit", String(20))
    planned_value: Mapped[Decimal] = mapped_column("PlannedValue", Numeric(12, 2))
    actual_value: Mapped[Decimal] = mapped_column("ActualValue", Numeric(12, 2), default=Decimal(0))
    updated_at: Mapped[datetime] = mapped_column("UpdatedAt", DateTime, default=utcnow, onupdate=utcnow)


class ImpactReading(Base):
    """D10: one month's value of one impact metric, reported by the implementation owner or a reviewer."""
    __tablename__ = "ImpactReadings"

    id: Mapped[int] = mapped_column("Id", Integer, primary_key=True)
    metric_id: Mapped[int] = mapped_column("MetricId", ForeignKey("ImpactMetrics.Id"))
    period: Mapped[str] = mapped_column("Period", String(7))
    value: Mapped[Decimal] = mapped_column("Value", Numeric(12, 2))
    note: Mapped[str] = mapped_column("Note", Unicode(500), default="")
    reported_by_id: Mapped[int] = mapped_column("ReportedBy", ForeignKey("Users.Id"))
    created_at: Mapped[datetime] = mapped_column("CreatedAt", DateTime, default=utcnow)


class Tag(Base):
    __tablename__ = "Tags"

    id: Mapped[int] = mapped_column("Id", Integer, primary_key=True)
    slug: Mapped[str] = mapped_column("Slug", String(60))
    label: Mapped[str] = mapped_column("Label", Unicode(100))
    facet: Mapped[str] = mapped_column("Facet", String(20))
    status: Mapped[str] = mapped_column("Status", String(10), default="active")
    merged_into_id: Mapped[int | None] = mapped_column("MergedIntoId", ForeignKey("Tags.Id"))
    created_at: Mapped[datetime] = mapped_column("CreatedAt", DateTime, default=utcnow)


class IdeaTag(Base):
    __tablename__ = "IdeaTags"

    idea_id: Mapped[int] = mapped_column("IdeaId", ForeignKey("Ideas.Id", ondelete="CASCADE"), primary_key=True)
    tag_id: Mapped[int] = mapped_column("TagId", ForeignKey("Tags.Id"), primary_key=True)
    source: Mapped[str] = mapped_column("Source", String(10))
    confidence: Mapped[Decimal | None] = mapped_column("Confidence", Numeric(4, 3))
    removed: Mapped[bool] = mapped_column("Removed", default=False)
    created_at: Mapped[datetime] = mapped_column("CreatedAt", DateTime, default=utcnow)

    tag: Mapped[Tag] = relationship()


class IdeaLike(Base):
    """"Support" for an idea: one row per user who liked it."""

    __tablename__ = "IdeaLikes"

    idea_id: Mapped[int] = mapped_column("IdeaId", ForeignKey("Ideas.Id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[int] = mapped_column("UserId", ForeignKey("Users.Id"), primary_key=True)
    created_at: Mapped[datetime] = mapped_column("CreatedAt", DateTime, default=utcnow)

    user: Mapped[User] = relationship()


class Project(Base):
    """A delivery project created by a reviewer from one or more ideas."""

    __tablename__ = "Projects"

    id: Mapped[int] = mapped_column("Id", Integer, primary_key=True)
    # Computed by the database from Id (PRJ-001); never written by the app (see schema_postgres.sql).
    code: Mapped[str] = mapped_column("Code", String(15), Computed("'PRJ-' || Id", persisted=True))
    name: Mapped[str] = mapped_column("Name", Unicode(200))
    description: Mapped[str] = mapped_column("Description", Unicode(2000), default="")
    owner_name: Mapped[str] = mapped_column("OwnerName", Unicode(100))
    department: Mapped[str] = mapped_column("Department", String(20))
    status: Mapped[str] = mapped_column("Status", String(15), default="Planning")
    health: Mapped[str] = mapped_column("Health", String(10), default="On Track")
    duration: Mapped[str] = mapped_column("Duration", String(30), default="8 weeks")
    start_date: Mapped[str] = mapped_column("StartDate", String(30), default="TBD")
    target_date: Mapped[date | None] = mapped_column("TargetDate", Date)
    roles_json: Mapped[str] = mapped_column("RolesJson", Unicode, default="{}")
    labor_cost: Mapped[Decimal] = mapped_column("LaborCost", Numeric(12, 2), default=Decimal(0))
    infra_cost: Mapped[Decimal] = mapped_column("InfraCost", Numeric(12, 2), default=Decimal(0))
    tooling_cost: Mapped[Decimal] = mapped_column("ToolingCost", Numeric(12, 2), default=Decimal(0))
    contingency_cost: Mapped[Decimal] = mapped_column("ContingencyCost", Numeric(12, 2), default=Decimal(0))
    budget_spent: Mapped[Decimal] = mapped_column("BudgetSpent", Numeric(12, 2), default=Decimal(0))
    expected_roi: Mapped[str] = mapped_column("ExpectedRoi", Unicode(500), default="")
    success_metrics: Mapped[str] = mapped_column("SuccessMetrics", Unicode(1000), default="")
    notes: Mapped[str] = mapped_column("Notes", Unicode(1000), default="")
    created_by_id: Mapped[int] = mapped_column("CreatedById", ForeignKey("Users.Id"))
    created_at: Mapped[datetime] = mapped_column("CreatedAt", DateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column("UpdatedAt", DateTime, default=utcnow, onupdate=utcnow)

    created_by: Mapped[User] = relationship()
    ideas: Mapped[list[Idea]] = relationship(secondary="ProjectIdeas", order_by=Idea.id)
    members: Mapped[list[User]] = relationship(secondary="ProjectMembers", order_by=User.name)
    tasks: Mapped[list["ProjectTask"]] = relationship(order_by=lambda: ProjectTask.id, cascade="all, delete-orphan")
    milestones: Mapped[list["ProjectMilestone"]] = relationship(order_by=lambda: ProjectMilestone.sort_order,
                                                                cascade="all, delete-orphan")
    risks: Mapped[list["ProjectRisk"]] = relationship(order_by=lambda: ProjectRisk.id, cascade="all, delete-orphan")
    activity: Mapped[list["ProjectActivity"]] = relationship(order_by=lambda: ProjectActivity.id, cascade="all, delete-orphan")
    progress: Mapped[list["ProjectProgress"]] = relationship(order_by=lambda: ProjectProgress.day, cascade="all, delete-orphan")


class ProjectIdea(Base):
    __tablename__ = "ProjectIdeas"

    project_id: Mapped[int] = mapped_column("ProjectId", ForeignKey("Projects.Id", ondelete="CASCADE"), primary_key=True)
    idea_id: Mapped[int] = mapped_column("IdeaId", ForeignKey("Ideas.Id", ondelete="CASCADE"), primary_key=True)


class ProjectMember(Base):
    __tablename__ = "ProjectMembers"

    project_id: Mapped[int] = mapped_column("ProjectId", ForeignKey("Projects.Id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[int] = mapped_column("UserId", ForeignKey("Users.Id"), primary_key=True)


class ProjectTask(Base):
    __tablename__ = "ProjectTasks"

    id: Mapped[int] = mapped_column("Id", Integer, primary_key=True)
    project_id: Mapped[int] = mapped_column("ProjectId", ForeignKey("Projects.Id", ondelete="CASCADE"))
    title: Mapped[str] = mapped_column("Title", Unicode(200))
    assignee_id: Mapped[int | None] = mapped_column("AssigneeId", ForeignKey("Users.Id"))
    due_date: Mapped[date | None] = mapped_column("DueDate", Date)
    priority: Mapped[str] = mapped_column("Priority", String(6), default="Medium")
    status: Mapped[str] = mapped_column("Status", String(12), default="todo")
    created_at: Mapped[datetime] = mapped_column("CreatedAt", DateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column("UpdatedAt", DateTime, default=utcnow, onupdate=utcnow)

    assignee: Mapped[User | None] = relationship()


class ProjectMilestone(Base):
    __tablename__ = "ProjectMilestones"

    id: Mapped[int] = mapped_column("Id", Integer, primary_key=True)
    project_id: Mapped[int] = mapped_column("ProjectId", ForeignKey("Projects.Id", ondelete="CASCADE"))
    sort_order: Mapped[int] = mapped_column("SortOrder", SmallInteger)
    name: Mapped[str] = mapped_column("Name", Unicode(200))
    due_date: Mapped[date | None] = mapped_column("DueDate", Date)
    is_done: Mapped[bool] = mapped_column("IsDone", default=False)
    done_at: Mapped[datetime | None] = mapped_column("DoneAt", DateTime)


class ProjectRisk(Base):
    __tablename__ = "ProjectRisks"

    id: Mapped[int] = mapped_column("Id", Integer, primary_key=True)
    project_id: Mapped[int] = mapped_column("ProjectId", ForeignKey("Projects.Id", ondelete="CASCADE"))
    text: Mapped[str] = mapped_column("Text", Unicode(1000))
    severity: Mapped[str] = mapped_column("Severity", String(6), default="Medium")
    status: Mapped[str] = mapped_column("Status", String(8), default="open")
    created_at: Mapped[datetime] = mapped_column("CreatedAt", DateTime, default=utcnow)
    resolved_at: Mapped[datetime | None] = mapped_column("ResolvedAt", DateTime)


class ProjectActivity(Base):
    __tablename__ = "ProjectActivity"

    id: Mapped[int] = mapped_column("Id", BigInteger, primary_key=True)
    project_id: Mapped[int] = mapped_column("ProjectId", ForeignKey("Projects.Id", ondelete="CASCADE"))
    actor_id: Mapped[int] = mapped_column("ActorId", ForeignKey("Users.Id"))
    text: Mapped[str] = mapped_column("Text", Unicode(400))
    created_at: Mapped[datetime] = mapped_column("CreatedAt", DateTime, default=utcnow)

    actor: Mapped[User] = relationship()


class ProjectProgress(Base):
    __tablename__ = "ProjectProgress"

    project_id: Mapped[int] = mapped_column("ProjectId", ForeignKey("Projects.Id", ondelete="CASCADE"), primary_key=True)
    day: Mapped[date] = mapped_column("Day", Date, primary_key=True)
    value: Mapped[int] = mapped_column("Value", SmallInteger)


class Notification(Base):
    __tablename__ = "Notifications"

    id: Mapped[int] = mapped_column("Id", BigInteger, primary_key=True)
    kind: Mapped[str] = mapped_column("Kind", String(10))
    text: Mapped[str] = mapped_column("Text", Unicode(400))
    link: Mapped[str] = mapped_column("Link", String(100), default="")
    audience: Mapped[str] = mapped_column("Audience", String(10))
    user_id: Mapped[int | None] = mapped_column("UserId", ForeignKey("Users.Id"))
    created_at: Mapped[datetime] = mapped_column("CreatedAt", DateTime, default=utcnow)


class NotificationRead(Base):
    __tablename__ = "NotificationReads"

    notification_id: Mapped[int] = mapped_column("NotificationId", ForeignKey("Notifications.Id", ondelete="CASCADE"),
                                                 primary_key=True)
    user_id: Mapped[int] = mapped_column("UserId", ForeignKey("Users.Id"), primary_key=True)
    read_at: Mapped[datetime] = mapped_column("ReadAt", DateTime, default=utcnow)
