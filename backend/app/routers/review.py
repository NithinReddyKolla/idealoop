"""Review workflow: discussion, submit for final review, decisions."""
from datetime import timedelta
from decimal import Decimal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from sqlalchemy.orm import Session

from ..auth import REVIEW_ROLES, current_user, ensure_owner, reviewer
from ..db import get_session
from ..models import Comment, ImpactMetric, Implementation, Milestone, User, utcnow
from ..schemas import CommentCreate, DecisionCreate, IdeaOut
from .. import ai_client
from .. import services as svc

router = APIRouter(prefix="/ideas", tags=["review"])

DEFAULT_MILESTONES = [("Requirements complete", 14), ("Prototype complete", 28), ("Pilot validation", 42), ("Rollout", 56)]
DEFAULT_METRICS = [("Hours saved / month", "hours", 20), ("Teams onboarded", "count", 4)]

DECISION_VERB = {
    "Approved": "has been approved", "Rejected": "was not approved", "Needs Revision": "needs revision",
    "Parked": "has been parked",
}


@router.post("/{code}/comments", response_model=list[IdeaOut], status_code=201)
def add_comment(code: str, body: CommentCreate, s: Session = Depends(get_session), user: User = Depends(current_user)):
    """Anyone may join the discussion on a shared idea. Drafts have no discussion."""
    idea = svc.get_idea(s, code)
    if idea.status == "Draft":
        raise HTTPException(409 if idea.submitted_by_id == user.id else 404,
                            "Submit the draft first; drafts have no discussion." if idea.submitted_by_id == user.id
                            else f"Idea {code} not found.")
    mine = idea.submitted_by_id == user.id
    role = "reviewer" if user.role in REVIEW_ROLES else "author" if mine else "contributor"
    s.add(Comment(idea_id=idea.id, author_id=user.id, role=role, kind="Comment", body=body.text))
    svc.log(s, idea, "Commented", {"reviewer": "Reviewer", "author": "Idea author", "contributor": "Contributor"}[role]
            + " posted feedback", user)
    if not mine:
        svc.notify(s, "comment", f"New comment on your idea '{idea.title}'.", f"/ideas/{idea.code}", to=idea.submitter)
    if role != "reviewer":
        svc.notify(s, "comment", f"New comment on idea '{idea.title}'.", f"/review/{idea.code}", reviewers=True)
    return svc.respond(s, idea)


@router.post("/{code}/start-review", response_model=list[IdeaOut])
def start_review(code: str, background: BackgroundTasks, s: Session = Depends(get_session), user: User = Depends(current_user)):
    """The author (or a reviewer) submits the idea for final review, or a reviewer starts reviewing it."""
    idea = svc.get_idea(s, code)
    if idea.status == "Draft" and idea.submitted_by_id != user.id:
        raise HTTPException(404, f"Idea {code} not found.")
    if user.role not in REVIEW_ROLES:
        ensure_owner(user, idea)
    if idea.status == "Draft":
        idea.submitted_at = utcnow()  # a draft counts as submitted from now on
        background.add_task(ai_client.start_review_quietly, idea.code)  # first time it is shared
    by_reviewer = user.role in REVIEW_ROLES and idea.submitted_by_id != user.id
    message = "Review started" if by_reviewer else f"Submitted for final review (v{svc.revision(s, idea)})"
    svc.change_status(s, idea, "Under Review", user, message)
    background.add_task(ai_client.start_priority_quietly, idea.code)  # C6: priority runs from Under Review on
    if by_reviewer:
        svc.notify(s, "idea", f"Your idea '{idea.title}' is now under review.", f"/ideas/{idea.code}", to=idea.submitter)
    else:
        svc.notify(s, "idea", f"Idea '{idea.title}' is ready for final review.", f"/review/{idea.code}", reviewers=True)
    return svc.respond(s, idea)


@router.post("/{code}/decision", response_model=list[IdeaOut])
def decide(code: str, body: DecisionCreate, s: Session = Depends(get_session), user: User = Depends(reviewer)):
    idea = svc.get_idea(s, code)
    rationale = body.rationale.strip()
    if idea.status == "Draft":
        raise HTTPException(404, f"Idea {code} not found.")
    if idea.submitted_by_id == user.id:
        raise HTTPException(403, "You can't decide on your own idea. Another reviewer will review it.")
    if body.decision != "Approved" and not rationale:
        raise HTTPException(400, "Add a reviewer comment explaining this decision.")
    if idea.status == body.decision:
        raise HTTPException(409, f"{idea.code} is already {body.decision}.")
    if idea.status == "Approved" and body.decision != "Parked":
        raise HTTPException(409, "An approved idea can only be Parked (this stops delivery).")

    # Reviewers may decide without starting the review first: record both steps.
    if idea.status in ("Submitted", "Needs Revision", "Parked", "Rejected") and body.decision in ("Approved", "Needs Revision"):
        svc.change_status(s, idea, "Under Review", user, "Review started")

    svc.change_status(s, idea, body.decision, user, f"Decision: {body.decision}" + (f" ({rationale})" if rationale else ""),
                      data={"decision": body.decision, "rationale": rationale})
    idea.decision_rationale = rationale
    s.add(Comment(idea_id=idea.id, author_id=user.id, role="reviewer", kind="Decision",
                  body=(f"{body.decision}: {rationale}" if rationale else body.decision)[:2000]))
    svc.notify(s, "idea", f"Your idea '{idea.title}' {DECISION_VERB[body.decision]}.", f"/ideas/{idea.code}", to=idea.submitter)

    if body.decision == "Approved" and s.get(Implementation, idea.id) is None:
        owner = svc.get_user(s, body.owner) if body.owner else idea.submitter
        today = svc.today_local()
        s.add(Implementation(idea_id=idea.id, owner_id=owner.id, status="Not started",
                             target_date=today + timedelta(days=DEFAULT_MILESTONES[-1][1])))
        s.flush()
        for k, (name, days) in enumerate(DEFAULT_MILESTONES, start=1):
            s.add(Milestone(idea_id=idea.id, sort_order=k, name=name, due_date=today + timedelta(days=days)))
        for k, (name, unit, planned) in enumerate(DEFAULT_METRICS, start=1):
            s.add(ImpactMetric(idea_id=idea.id, sort_order=k, name=name, unit=unit,
                               planned_value=Decimal(planned), actual_value=Decimal(0)))

    return svc.respond(s, idea)
