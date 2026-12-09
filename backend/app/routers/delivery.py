"""Implementation tracking on the reviewer Dashboard: the Delivery tracker and the impact metrics."""
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import reviewer
from ..db import get_session
from ..models import ImpactMetric, Milestone, User, utcnow
from ..schemas import DeliveryUpdate, IdeaOut, MetricsUpdate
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
