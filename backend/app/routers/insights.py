"""Dashboard and Analytics & Reports: numbers computed from the database (ported from the v2 prototype's repository.py).

Drafts never count. On the dashboard, reviewers and the admin see the whole portfolio; submitters see their own ideas
and the projects those ideas are part of (or that they own or work on).
"""
import json
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from ..auth import REVIEW_ROLES, current_user
from ..db import get_session
from ..models import Idea, IdeaEvaluation, IdeaEvent, Implementation, Project, ProjectActivity, User
from .. import services as svc
from .projects import _load as load_projects

router = APIRouter(tags=["insights"])

Range = Literal["1m", "3m", "6m", "12m"]
MONTHS = {"1m": 1, "3m": 3, "6m": 6, "12m": 12}
REVIEW_STATUSES = ["Submitted", "Under Review", "Needs Revision", "Approved", "Rejected", "Parked"]
HEALTH = ["On Track", "At Risk", "Delayed"]
ACTIVE = ("Planning", "In Progress", "On Hold")


def _local(dt: datetime) -> datetime:
    """Database UTC -> local time (naive), the clock users see."""
    return dt.replace(tzinfo=timezone.utc).astimezone().replace(tzinfo=None)


def _month_start(d: date, back: int) -> datetime:
    y, m = d.year, d.month - back
    while m <= 0:
        m, y = m + 12, y - 1
    return datetime(y, m, 1)


def _months_back(n: int) -> list[int]:
    """[n-1, ..., 1, 0]: months before this one, oldest first (a function, as `range` is a parameter name below)."""
    return list(range(n - 1, -1, -1))


def _score10(score: int | None) -> float | None:
    return None if score is None else round(score / 10, 1)


def _ideas(s: Session) -> list[Idea]:
    return list(s.scalars(select(Idea).where(Idea.status != "Draft")
                          .options(selectinload(Idea.submitter), selectinload(Idea.events).selectinload(IdeaEvent.actor))))


def _summary(i: Idea) -> dict:
    return {"id": i.code, "title": i.title, "department": i.department, "author": i.submitter.name, "status": i.status,
            "score": _score10(i.overall_score), "submittedAt": svc.fmt(i.submitted_at)}


@router.get("/dashboard")
def dashboard(range: Range = "6m", s: Session = Depends(get_session), user: User = Depends(current_user)):
    reviewer = user.role in REVIEW_ROLES
    months = MONTHS[range]
    today = svc.today_local()
    cutoff, prev_cutoff = _month_start(today, months - 1), _month_start(today, 2 * months - 1)

    pool = _ideas(s)
    if not reviewer:
        pool = [i for i in pool if i.submitted_by_id == user.id]
    cur = [i for i in pool if _local(i.submitted_at) >= cutoff]
    prev = [i for i in pool if prev_cutoff <= _local(i.submitted_at) < cutoff]

    def delta(a: int, b: int) -> int | None:
        return None if b == 0 else round(100 * (a - b) / b)  # no baseline: a % change would mean nothing

    status = Counter(i.status for i in cur)
    projects = load_projects(s)
    in_project = {i.code for p in projects for i in p.ideas}
    if not reviewer:
        mine = {i.code for i in pool}
        projects = [p for p in projects if mine & {i.code for i in p.ideas} or p.owner_name.lower() == user.name.lower()
                    or any(m.id == user.id for m in p.members)]
    active = [p for p in projects if p.status in ACTIVE]
    health = Counter(p.health for p in active)
    approved = lambda lst: sum(1 for i in lst if i.status == "Approved")  # noqa: E731

    feed = [{"kind": "idea", "ref": i.code, "text": f"{e.message}: {i.title}", "actor": e.actor.name, "at": e.created_at}
            for i in pool for e in i.events]
    if reviewer:
        rows = s.execute(select(ProjectActivity, Project.code, Project.name)
                         .join(Project, ProjectActivity.project_id == Project.id)
                         .options(selectinload(ProjectActivity.actor))
                         .order_by(ProjectActivity.created_at.desc()).limit(20)).all()
        feed += [{"kind": "project", "ref": code, "text": f"{a.text} ({name})", "actor": a.actor.name, "at": a.created_at}
                 for a, code, name in rows]
    feed.sort(key=lambda x: x["at"], reverse=True)

    return {
        "kpis": {
            "totalIdeas": len(cur),
            "totalIdeasDelta": delta(len(cur), len(prev)),
            "approved": status.get("Approved", 0),
            "approvedDelta": delta(approved(cur), approved(prev)),
            "pendingReview": status.get("Submitted", 0) + status.get("Under Review", 0),
            "activeProjects": len(active),
            "completedProjects": sum(1 for p in projects if p.status == "Completed"),
        },
        "statusBreakdown": [{"status": x, "count": status.get(x, 0)} for x in REVIEW_STATUSES],
        "pipeline": [
            {"stage": "Submitted", "count": len(cur)},
            {"stage": "Reviewed", "count": sum(1 for i in cur if i.status not in ("Submitted",))},
            {"stage": "Approved", "count": approved(cur)},
            {"stage": "In Project", "count": sum(1 for i in cur if i.code in in_project)},
        ],
        "projectHealth": [{"health": h, "count": health.get(h, 0)} for h in HEALTH],
        "activeProjectsTotal": len(active),
        "recentIdeas": [_summary(i) for i in sorted(cur, key=lambda i: i.submitted_at, reverse=True)[:6]],
        "activity": [{**a, "at": svc.fmt(a["at"])} for a in feed[:8]],
    }


@router.get("/reports")
def reports(range: Range = "6m", s: Session = Depends(get_session), _: User = Depends(current_user)):
    pool = list(s.scalars(select(Idea).where(Idea.status != "Draft").options(selectinload(Idea.submitter))))
    today = svc.today_local()
    keys = [_month_start(today, k).strftime("%Y-%m") for k in _months_back(MONTHS[range])]
    month = {i.id: _local(i.submitted_at).strftime("%Y-%m") for i in pool}
    new, approved_in = Counter(month.values()), Counter(month[i.id] for i in pool if i.status == "Approved")
    running = sum(1 for m in month.values() if m < keys[0])
    trend = []
    for k in keys:
        running += new.get(k, 0)
        trend.append({"month": k, "new": new.get(k, 0), "approved": approved_in.get(k, 0), "cumulative": running})

    projects = load_projects(s)
    active = [p for p in projects if p.status != "Completed"]
    health = Counter(p.health for p in active)

    authors = Counter(i.submitter.name for i in pool)
    approved_by = Counter(i.submitter.name for i in pool if i.status == "Approved")

    eval_ids = [i.current_evaluation_id for i in pool if i.current_evaluation_id]
    crit: dict[str, list[float]] = {}
    for raw in s.scalars(select(IdeaEvaluation.criteria_json).where(IdeaEvaluation.id.in_(eval_ids))) if eval_ids else []:
        for c in json.loads(raw):
            if not c.get("pending") and c.get("value") is not None:
                crit.setdefault(c["name"], []).append(float(c["value"]))

    impact = []
    impls = s.scalars(select(Implementation).where(Implementation.idea_id.in_([i.id for i in pool]))
                      .options(selectinload(Implementation.metrics))) if pool else []
    titles = {i.id: (i.code, i.title) for i in pool}
    for impl in impls:
        for m in impl.metrics:
            impact.append({"ideaId": titles[impl.idea_id][0], "idea": titles[impl.idea_id][1], "metric": m.name,
                           "planned": float(m.planned_value), "actual": float(m.actual_value)})

    decided = sum(1 for i in pool if i.status in ("Approved", "Rejected", "Parked"))
    n_approved = sum(1 for i in pool if i.status == "Approved")
    scores = [i.overall_score for i in pool if i.overall_score is not None]
    return {
        "trend": trend,
        "projectPerformance": {
            "onTrackPct": round(100 * health.get("On Track", 0) / len(active)) if active else 0,
            "breakdown": [{"health": h, "count": health.get(h, 0)} for h in HEALTH],
            "active": len(active),
        },
        "topContributors": [{"name": n, "ideas": c, "approved": approved_by.get(n, 0)} for n, c in authors.most_common(6)],
        "byDepartment": [{"department": d, "count": c} for d, c in Counter(i.department for i in pool).most_common()],
        "criteria": [{"name": k, "avg": round(sum(v) / len(v), 1)} for k, v in crit.items()],
        "impact": impact,
        "summary": {
            "totalIdeas": len(pool),
            "approvalRate": round(100 * n_approved / decided) if decided else 0,
            "avgScore": round(sum(scores) / len(scores) / 10, 1) if scores else 0,
            "budgetTotal": sum(float(p.labor_cost + p.infra_cost + p.tooling_cost + p.contingency_cost) for p in projects),
            "budgetSpent": sum(float(p.budget_spent) for p in projects),
            "projects": len(projects),
        },
    }
