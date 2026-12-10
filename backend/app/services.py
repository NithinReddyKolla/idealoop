"""Business rules shared by the routers: status workflow, timeline, users, and Idea serialization."""
import json
import os
from datetime import date, datetime, timezone
from typing import Any

from fastapi import HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, selectinload

from .models import (
    Comment, ImpactMetric, ImpactReading, Idea, IdeaEvaluation, IdeaEvent, IdeaLike, IdeaRelation, IdeaTag, Implementation,
    Milestone, Notification, User, utcnow,
)
from .schemas import (
    ActivityOut, AnswerOut, CommentOut, EvaluationIn, IdeaOut, ImpactOut, ImplementationOut, MetricOut, MilestoneOut,
    ReadingOut, TagOut,
)

SYSTEM = "System"
AI = "IdeaLoop AI"

# The review workflow. The database does not enforce this: every status change must go through change_status().
# Approved and Needs Revision are reached through Under Review (decide() records that step when it is skipped).
ALLOWED: dict[str, set[str]] = {
    "Draft": {"Submitted", "Under Review"},  # D2: Submit moves a draft to Submitted
    "Submitted": {"Under Review", "Rejected", "Parked"},
    "Under Review": {"Approved", "Needs Revision", "Rejected", "Parked"},
    "Needs Revision": {"Submitted", "Under Review", "Rejected", "Parked"},
    "Rejected": {"Under Review", "Parked"},
    "Parked": {"Under Review", "Rejected"},
    "Approved": {"Parked"},
}

LINKED_STATUSES = ("Linked", "MergeProposed", "Merged")
# D1: the title is optional; until Triage suggests one, an idea is stored under this placeholder.
UNTITLED = "Untitled idea"
FACET_ORDER = {"type": 0, "priority": 1, "topic": 2, "tech": 3, "beneficiary": 4}


# ---------- lookups ----------

def get_idea(s: Session, code: str) -> Idea:
    idea = s.scalar(select(Idea).where(Idea.code == code.upper()))
    if idea is None:
        raise HTTPException(404, f"Idea {code} not found.")
    return idea


def get_user(s: Session, name: str, role: str = "Submitter") -> User:
    """Finds a user by name, creating one on first use (the UI has no login yet; it sends display names)."""
    name = name.strip()
    user = s.scalar(select(User).where(User.name == name))
    if user is None:
        user = User(name=name, role=role)
        s.add(user)
        s.flush()
    return user


def get_implementation(s: Session, idea: Idea) -> Implementation:
    impl = s.get(Implementation, idea.id)
    if impl is None:
        raise HTTPException(409, f"{idea.code} has no implementation yet. Approve it first.")
    return impl


def pair(x: int, y: int) -> tuple[int, int]:
    """IdeaRelations rows are stored with the smaller id first."""
    return (x, y) if x < y else (y, x)


def today_local() -> date:
    return datetime.now().date()


# ---------- writes ----------

def log(s: Session, idea: Idea, event_type: str, message: str, actor: User, *,
        from_status: str | None = None, to_status: str | None = None, data: dict[str, Any] | None = None) -> None:
    s.add(IdeaEvent(
        idea_id=idea.id, event_type=event_type, message=message[:400], actor_id=actor.id,
        from_status=from_status, to_status=to_status, data_json=json.dumps(data) if data else None,
    ))


WITH_COMMITTEE = ("Submitted", "Under Review")
# The Activity list shows stages only: drafted, submitted, each status change, a new revision, merged, a project
# and its milestones. Scorecard saves, comments, overlap flags, links and delivery/metric updates stay in IdeaEvents
# (the queue clock, journey bar and reports still read them) but are not listed.
STAGE_EVENTS = frozenset({"Drafted", "Submitted", "StatusChanged", "Edited", "Merged", "ProjectLinked", "MilestoneDone"})


def stage_since(idea: Idea) -> datetime:
    """When the idea entered its current stage. Submitted and Under Review count as one stage (with the committee),
    so a reviewer starting the review does not reset the waiting clock (R3 queue, D5 journey bar)."""
    stage = lambda st: "committee" if st in WITH_COMMITTEE else st  # noqa: E731
    moves = sorted((e for e in idea.events if e.event_type == "StatusChanged"), key=lambda e: e.created_at, reverse=True)
    for e in moves:
        if stage(e.from_status) != stage(e.to_status):
            return e.created_at
    return idea.submitted_at


def change_status(s: Session, idea: Idea, to: str, actor: User, message: str, data: dict[str, Any] | None = None) -> None:
    current = idea.status
    if to not in ALLOWED.get(current, set()):
        raise HTTPException(409, f"{idea.code} cannot move from {current} to {to}.")
    idea.status = to
    idea.updated_at = utcnow()
    log(s, idea, "StatusChanged", message, actor, from_status=current, to_status=to, data=data)


def notify(s: Session, kind: str, text: str, link: str = "", *, to: User | None = None, reviewers: bool = False) -> None:
    """A notification for one user (to), for every reviewer (reviewers=True), or for everyone."""
    audience = "user" if to is not None else "reviewers" if reviewers else "all"
    s.add(Notification(kind=kind, text=text[:400], link=link[:100], audience=audience, user_id=to.id if to else None))


def revision(s: Session, idea: Idea) -> int:
    """1 + times the idea was adjusted and reshared with AI (same rule as IdeaOut.revision)."""
    return 1 + (s.scalar(select(func.count()).select_from(IdeaEvent).where(
        IdeaEvent.idea_id == idea.id, IdeaEvent.event_type == "Edited")) or 0)


def visible(ideas: list[Idea], user: User) -> list[Idea]:
    """Everyone sees every idea except other people's drafts."""
    return [i for i in ideas if i.status != "Draft" or i.submitted_by_id == user.id]


def save_evaluation(s: Session, idea: Idea, ev: EvaluationIn) -> tuple[int | None, int]:
    """Stores a new evaluation version and points the idea at it. Returns (before, after) scores."""
    before = idea.overall_score
    version = (s.scalar(select(func.max(IdeaEvaluation.version)).where(IdeaEvaluation.idea_id == idea.id)) or 0) + 1
    row = IdeaEvaluation(
        idea_id=idea.id, version=version, answer_count=ev.answer_count, overall_score=ev.overall_score,
        verdict=ev.verdict, confidence=ev.confidence, model=ev.model,
        criteria_json=json.dumps(ev.criteria), gaps_json=json.dumps(ev.gaps),
        suggestions_json=json.dumps(ev.suggestions), signals_json=json.dumps(ev.signals) if ev.signals is not None else None,
    )
    s.add(row)
    s.flush()
    idea.current_evaluation_id = row.id
    idea.overall_score = ev.overall_score
    message = "AI evaluation saved" if before is None else f"AI evaluation updated ({before} → {ev.overall_score})"
    log(s, idea, "Evaluated", message, get_user(s, SYSTEM, "System"),
        data={"version": version, "before": before, "after": ev.overall_score})
    return before, ev.overall_score


def get_relation(s: Session, a: Idea, b: Idea) -> IdeaRelation | None:
    return s.get(IdeaRelation, pair(a.id, b.id))


def upsert_relation(s: Session, a: Idea, b: Idea, status: str, actor: User) -> IdeaRelation:
    rel = get_relation(s, a, b)
    if rel is None:
        lo, hi = pair(a.id, b.id)
        rel = IdeaRelation(idea_a_id=lo, idea_b_id=hi, status=status, action_by_id=actor.id,
                           shared_concepts="[]", only_a_concepts="[]", only_b_concepts="[]")
        s.add(rel)
    else:
        rel.status = status
        rel.action_by_id = actor.id
        rel.updated_at = utcnow()
    return rel


def recalc_after_milestones(impl: Implementation, milestones: list[Milestone]) -> None:
    """Same rule as the UI: all done -> Completed; otherwise Not started / Completed -> In progress."""
    if milestones and all(m.is_done for m in milestones):
        impl.status = "Completed"
        impl.completed_at = impl.completed_at or utcnow()
    elif impl.status in ("Not started", "Completed"):
        impl.status = "In progress"
        impl.completed_at = None
    impl.updated_at = utcnow()


# ---------- overdue milestones -> At risk ----------

def overdue(milestones: list[Milestone], today: date | None = None) -> list[Milestone]:
    """Milestones not done whose due date has passed."""
    today = today or today_local()
    return [m for m in milestones if not m.is_done and m.due_date < today]


def flag_at_risk(s: Session, idea_id: int, impl: Implementation, milestones: list[Milestone], *, force: bool) -> bool:
    """Not started / In progress with an overdue milestone -> At risk, logged by System. Returns True if it changed.

    force=False (on read): only when nobody has updated the delivery since that milestone fell due, so a person who
    set the status by hand after it went overdue is not overruled until another milestone goes overdue.
    """
    late = overdue(milestones)
    if not late or impl.status not in ("Not started", "In progress"):
        return False
    if not force and impl.updated_at and impl.updated_at.date() > max(m.due_date for m in late):
        return False
    impl.status = "At risk"
    impl.updated_at = utcnow()
    first = min(late, key=lambda m: m.due_date)
    more = f" (+{len(late) - 1} more)" if len(late) > 1 else ""
    log(s, s.get(Idea, idea_id), "DeliveryUpdate",
        f"At risk: {first.name} overdue since {first.due_date:%d %b %Y}{more}", get_user(s, SYSTEM, "System"),
        data={"auto": "atRisk", "overdue": [m.name for m in late]})
    return True


def flag_overdue_deliveries(s: Session) -> None:
    """Run before ideas are read: dates pass without anyone acting, so the check happens on read."""
    impls = s.scalars(
        select(Implementation)
        .where(Implementation.status.in_(("Not started", "In progress")))
        .options(selectinload(Implementation.milestones))
    ).all()
    changed = [i for i in impls if flag_at_risk(s, i.idea_id, i, list(i.milestones), force=False)]
    if changed:
        s.commit()


# ---------- serialization ----------

def fmt(dt: datetime | None) -> str:
    """UTC from the database -> local "YYYY-MM-DD HH:mm", the format the Angular date helpers expect."""
    if dt is None:
        return ""
    return dt.replace(tzinfo=timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M")


def load_ideas(s: Session, ids: list[int] | None = None) -> list[Idea]:
    """Loads ideas with everything the UI needs in a fixed number of queries (no N+1)."""
    q = (
        select(Idea)
        .options(
            selectinload(Idea.submitter),
            selectinload(Idea.answers),
            selectinload(Idea.comments).selectinload(Comment.author),
            selectinload(Idea.events).selectinload(IdeaEvent.actor),
            selectinload(Idea.likes).selectinload(IdeaLike.user),
            selectinload(Idea.tags).selectinload(IdeaTag.tag),
            selectinload(Idea.implementation).options(
                selectinload(Implementation.owner),
                selectinload(Implementation.milestones),
                selectinload(Implementation.metrics),
            ),
        )
        .order_by(Idea.id)
        .execution_options(populate_existing=True)
    )
    if ids is not None:
        q = q.where(Idea.id.in_(ids))
    return list(s.scalars(q))


def serialize(s: Session, ideas: list[Idea]) -> list[IdeaOut]:
    if not ideas:
        return []
    ids = [i.id for i in ideas]

    eval_ids = [i.current_evaluation_id for i in ideas if i.current_evaluation_id]
    answer_counts = dict(s.execute(
        select(IdeaEvaluation.id, IdeaEvaluation.answer_count).where(IdeaEvaluation.id.in_(eval_ids))
    ).all()) if eval_ids else {}

    links: dict[int, list[int]] = {i: [] for i in ids}
    rels = s.scalars(select(IdeaRelation).where(
        IdeaRelation.status.in_(LINKED_STATUSES),
        or_(IdeaRelation.idea_a_id.in_(ids), IdeaRelation.idea_b_id.in_(ids)),
    )).all()
    for r in rels:
        if r.idea_a_id in links:
            links[r.idea_a_id].append(r.idea_b_id)
        if r.idea_b_id in links:
            links[r.idea_b_id].append(r.idea_a_id)
    other_ids = {o for lst in links.values() for o in lst} | {i.merged_into_id for i in ideas if i.merged_into_id}
    codes = dict(s.execute(select(Idea.id, Idea.code).where(Idea.id.in_(other_ids))).all()) if other_ids else {}

    metric_ids = [m.id for i in ideas if i.implementation for m in i.implementation.metrics]
    readings: dict[int, list[ImpactReading]] = {}
    if metric_ids:
        for r in s.scalars(select(ImpactReading).where(ImpactReading.metric_id.in_(metric_ids)).order_by(ImpactReading.period)):
            readings.setdefault(r.metric_id, []).append(r)

    out: list[IdeaOut] = []
    for i in ideas:
        impl = i.implementation
        out.append(IdeaOut(
            id=i.code, title=i.title, department=i.department, problem=i.problem, solution=i.solution,
            expected_impact=i.expected_impact, submitted_at=fmt(i.submitted_at), submitted_by=i.submitter.name,
            status=i.status,
            answers=[AnswerOut(kind=a.kind, question_id=a.question_id, question=a.question, answer=a.answer,
                               asked_at=fmt(a.asked_at), answered_at=fmt(a.answered_at)) for a in i.answers],
            evaluated_answers=answer_counts.get(i.current_evaluation_id, 0),
            comments=[CommentOut(author=c.author.name, role=c.role, text=c.body, at=fmt(c.created_at)) for c in i.comments],
            activity=[ActivityOut(text=e.message, at=fmt(e.created_at), by=e.actor.name) for e in i.events if e.event_type in STAGE_EVENTS],
            links=sorted(codes[o] for o in links[i.id]),
            merged_into=codes.get(i.merged_into_id) if i.merged_into_id else None,
            liked_by=[like.user.name for like in i.likes],
            decision_rationale=i.decision_rationale,
            revision=1 + sum(1 for e in i.events if e.event_type == "Edited"),
            stage_since=fmt(stage_since(i)),
            implementation=ImplementationOut(
                owner=impl.owner.name, status=impl.status, resources=impl.resources, duration=impl.duration, period=impl.period,
                milestones=[MilestoneOut(id=m.id, name=m.name, due=m.due_date.isoformat(), done=m.is_done) for m in impl.milestones],
                metrics=[MetricOut(id=m.id, name=m.name, planned=float(m.planned_value), actual=float(m.actual_value),
                                   unit=m.unit or "") for m in impl.metrics],
                readings=[ReadingOut(metric_id=r.metric_id, period=r.period, value=float(r.value))
                          for m in impl.metrics for r in readings.get(m.id, [])],
                impact=impact_of(impl.metrics, readings),
            ) if impl else None,
            tags=[TagOut(slug=t.tag.slug, label=t.tag.label, facet=t.tag.facet, source=t.source)
                  for t in sorted(i.tags, key=lambda t: (FACET_ORDER.get(t.tag.facet, 9), t.tag.label))
                  if not t.removed and t.tag.status == "active"],
        ))
    return out


IMPACT_INR_PER_HOUR = float(os.getenv("IMPACT_INR_PER_HOUR", "3000"))  # Rs 1.2 lakh per person-week / 40 hours


def impact_of(metrics: list[ImpactMetric], readings: dict[int, list["ImpactReading"]]) -> ImpactOut | None:
    """D10: the latest reported month (hours and rupees) and the rupees of every month so far. Only metrics measured
    in hours are worth money; counts (teams onboarded) are shown, not converted."""
    hourly = [m for m in metrics if (m.unit or "").lower().startswith("hour")]
    all_r = [r for m in metrics for r in readings.get(m.id, [])]
    if not all_r:
        return None
    latest = max(r.period for r in all_r)
    hours_latest = sum(float(r.value) for m in hourly for r in readings.get(m.id, []) if r.period == latest)
    hours_total = sum(float(r.value) for m in hourly for r in readings.get(m.id, []))
    return ImpactOut(period=latest, hours=hours_latest, inr=round(hours_latest * IMPACT_INR_PER_HOUR),
                     total_inr=round(hours_total * IMPACT_INR_PER_HOUR))


def remind_impact(s: Session, period: str) -> int:
    """D10: ask each implementation owner for the month's figures, once per owner, idea and month. Returns how many
    reminders were sent. Run on the 1st of the month (backend start) and on demand (POST /impact/remind)."""
    sent = 0
    month = datetime.strptime(period, "%Y-%m").strftime("%B %Y")
    for impl in s.scalars(select(Implementation).where(Implementation.status != "Not started")):
        metric_ids = [m.id for m in impl.metrics]
        if not metric_ids or s.scalar(select(ImpactReading.id).where(ImpactReading.metric_id.in_(metric_ids),
                                                                     ImpactReading.period == period).limit(1)):
            continue
        idea = s.get(Idea, impl.idea_id)
        text_ = f"How much did '{idea.title}' save in {month}? Add this month's figures."
        if s.scalar(select(Notification.id).where(Notification.user_id == impl.owner_id, Notification.text == text_).limit(1)):
            continue
        notify(s, "project", text_, f"/ideas/{idea.code}", to=impl.owner)
        sent += 1
    s.commit()
    return sent


def respond(s: Session, *ideas: Idea) -> list[IdeaOut]:
    """Flushes, reloads the affected ideas fresh, commits, and returns them in UI shape."""
    s.flush()
    ids = list(dict.fromkeys(i.id for i in ideas if i is not None))
    by_id = {i.id: i for i in load_ideas(s, ids)}
    result = serialize(s, [by_id[i] for i in ids])
    s.commit()
    return result
