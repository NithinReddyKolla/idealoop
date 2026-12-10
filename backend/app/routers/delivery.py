"""Implementation tracking on the reviewer Dashboard: the Delivery tracker and the impact metrics."""
from decimal import Decimal

from datetime import date, timedelta

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import REVIEW_ROLES, current_user, reviewer
from ..db import get_session
from ..models import ImpactMetric, ImpactReading, Milestone, User, utcnow
from ..schemas import DeliveryUpdate, IdeaOut, ImpactCheckIn, MetricsUpdate
from .. import services as svc

router = APIRouter(tags=["delivery"])


def _milestones(s: Session, idea_id: int) -> list[Milestone]:
    return list(s.scalars(select(Milestone).where(Milestone.idea_id == idea_id).order_by(Milestone.sort_order)))


@router.put("/ideas/{code}/delivery", response_model=list[IdeaOut])
def save_delivery_update(code: str, body: DeliveryUpdate, s: Session = Depends(get_session), user: User = Depends(reviewer)):
    """"Save update": owner, status, resources, duration and the milestone ticks, in one go."""
    idea = svc.get_idea(s, code)
    impl = svc.get_implementation(s, idea)
    ms = _milestones(s, idea.id)
    by_id = {m.id: m for m in ms}
    for item in body.milestones:
        m = by_id.get(item.id)
        if m is None:
            raise HTTPException(404, f"Milestone {item.id} is not part of {idea.code}.")
        if m.is_done != item.done:
            m.is_done = item.done
            m.completed_at = utcnow() if item.done else None
            if item.done:
                svc.log(s, idea, "MilestoneDone", f"Milestone done: {m.name}", user)

    owner = svc.get_user(s, body.owner) if body.owner else impl.owner
    impl.owner_id = owner.id
    impl.status = body.status
    impl.resources = body.resources
    impl.duration = body.duration
    impl.completed_at = (impl.completed_at or utcnow()) if body.status == "Completed" else None
    impl.updated_at = utcnow()
    done = sum(1 for m in ms if m.is_done)
    pct = round(done * 100 / len(ms)) if ms else 0
    svc.log(s, idea, "DeliveryUpdate", f"Delivery updated ({body.status}, {pct}%)", owner,
            data={"resources": body.resources, "duration": body.duration, "done": done, "milestones": len(ms)})
    return svc.respond(s, idea)


@router.put("/ideas/{code}/metrics", response_model=list[IdeaOut])
def save_metrics(code: str, body: MetricsUpdate, s: Session = Depends(get_session), user: User = Depends(reviewer)):
    """"Save metrics": planned and actual for each metric, and the period they cover."""
    idea = svc.get_idea(s, code)
    impl = svc.get_implementation(s, idea)
    metrics = {m.id: m for m in s.scalars(select(ImpactMetric).where(ImpactMetric.idea_id == idea.id))}
    changes = []
    for item in body.metrics:
        m = metrics.get(item.id)
        if m is None:
            raise HTTPException(404, f"Metric {item.id} is not part of {idea.code}.")
        planned, actual = Decimal(str(round(item.planned, 2))), Decimal(str(round(item.actual, 2)))
        if (planned, actual) != (m.planned_value, m.actual_value):
            changes.append(f"{m.name}: planned {planned:g}, actual {actual:g}")
            m.planned_value, m.actual_value, m.updated_at = planned, actual, utcnow()
    impl.period = body.period
    impl.updated_at = utcnow()
    if changes:
        svc.log(s, idea, "MetricUpdated", "Impact metrics updated", user, data={"changes": changes, "period": body.period})
    return svc.respond(s, idea)



def last_month() -> str:
    return (date.today().replace(day=1) - timedelta(days=1)).strftime("%Y-%m")


@router.post("/ideas/{code}/impact", response_model=list[IdeaOut])
def report_impact(code: str, body: ImpactCheckIn, s: Session = Depends(get_session), user: User = Depends(current_user)):
    """D10: the implementation owner (or a reviewer) reports one month's figures. Reporting a month again replaces it.
    The newest month also becomes each metric's "actual", which the delivery tracker shows."""
    idea = svc.get_idea(s, code)
    impl = svc.get_implementation(s, idea)
    if user.role not in REVIEW_ROLES and impl.owner_id != user.id:
        raise HTTPException(403, "Only the implementation owner or a reviewer can report impact.")
    if body.period > date.today().strftime("%Y-%m"):
        raise HTTPException(400, "Impact can only be reported for this month or earlier.")
    metrics = {m.id: m for m in s.scalars(select(ImpactMetric).where(ImpactMetric.idea_id == idea.id))}
    changes = []
    for v in body.values:
        m = metrics.get(v.metric_id)
        if m is None:
            raise HTTPException(404, f"Metric {v.metric_id} is not part of {idea.code}.")
        value = Decimal(str(round(v.value, 2)))
        r = s.scalar(select(ImpactReading).where(ImpactReading.metric_id == m.id, ImpactReading.period == body.period))
        if r is None:
            s.add(ImpactReading(metric_id=m.id, period=body.period, value=value, note=body.note.strip(), reported_by_id=user.id))
        else:
            r.value, r.note, r.reported_by_id = value, body.note.strip(), user.id
        newest = s.scalar(select(ImpactReading.period).where(ImpactReading.metric_id == m.id).order_by(ImpactReading.period.desc()).limit(1))
        if newest is None or body.period >= newest:
            m.actual_value, m.updated_at = value, utcnow()
        changes.append(f"{m.name}: {value:g}")
    svc.log(s, idea, "MetricUpdated", f"Impact reported for {body.period}", user,
            data={"period": body.period, "changes": changes, "note": body.note.strip()})
    return svc.respond(s, idea)


@router.post("/impact/remind")
def remind(s: Session = Depends(get_session), _: User = Depends(reviewer)):
    """D10: ask every implementation owner for last month's figures now (also runs on the 1st of each month)."""
    period = last_month()
    return {"period": period, "sent": svc.remind_impact(s, period)}
