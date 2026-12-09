"""Ideas: list, detail, submit (or save a draft), follow-up answers, saved evaluations, support, links and merges.

No AI runs here: scoring and similarity are computed by the Angular app and sent in as data.
Every write returns the affected ideas in the same shape as GET /ideas.
"""
import json

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..auth import current_user, ensure_owner, reviewer
from ..db import get_session
from ..models import Comment, Idea, IdeaAnswer, IdeaEvent, IdeaLike, User
from ..schemas import AnswerCreate, EvaluationIn, IdeaCreate, IdeaOut, IdeaRevise, LikeOut, RelationCreate
from .. import ai_client
from .. import services as svc

router = APIRouter(prefix="/ideas", tags=["ideas"])


def _readable(s: Session, code: str, user: User) -> Idea:
    """The idea, unless it is someone else's draft (then it does not exist for this user)."""
    idea = svc.get_idea(s, code)
    if idea.status == "Draft" and idea.submitted_by_id != user.id:
        raise HTTPException(404, f"Idea {code} not found.")
    return idea


@router.get("", response_model=list[IdeaOut])
def list_ideas(s: Session = Depends(get_session), user: User = Depends(current_user)):
    svc.flag_overdue_deliveries(s)
    return svc.serialize(s, svc.visible(svc.load_ideas(s), user))


@router.get("/{code}", response_model=IdeaOut)
def get_idea(code: str, s: Session = Depends(get_session), user: User = Depends(current_user)):
    svc.flag_overdue_deliveries(s)
    idea = _readable(s, code, user)
    return svc.serialize(s, svc.load_ideas(s, [idea.id]))[0]


@router.post("", response_model=list[IdeaOut], status_code=201)
def submit_idea(body: IdeaCreate, background: BackgroundTasks, s: Session = Depends(get_session),
                user: User = Depends(current_user)):
    """Share for AI review (status Submitted), or "Save draft" (status Draft, visible only to the author)."""
    status = "Draft" if body.draft else "Submitted"
    idea = Idea(
        title=body.title, department=body.department, problem=body.problem, solution=body.solution,
        expected_impact=body.expected_impact, status=status, submitted_by_id=user.id,
    )
    s.add(idea)
    s.flush()
    s.refresh(idea)  # the database computes Code (IDEA-001)
    if body.draft:
        svc.log(s, idea, "Drafted", "Draft saved", user, to_status="Draft")
    else:
        svc.log(s, idea, "Submitted", "Idea shared for AI review (v1)", user, to_status="Submitted")
        svc.notify(s, "idea", f"New idea submitted: {idea.title}.", f"/review/{idea.code}", reviewers=True)

    if body.evaluation:
        svc.save_evaluation(s, idea, body.evaluation)

    other = None
    if body.overlap and not body.draft:
        other = svc.get_idea(s, body.overlap.idea_id)
        system = svc.get_user(s, svc.SYSTEM, "System")
        rel = svc.upsert_relation(s, idea, other, "Linked", system)
        new_is_a = idea.id < other.id
        rel.similarity = round(body.overlap.similarity, 3)
        rel.overlap_label = body.overlap.label
        rel.shared_concepts = json.dumps(body.overlap.shared)
        rel.only_a_concepts = json.dumps(body.overlap.only_this if new_is_a else body.overlap.only_other)
        rel.only_b_concepts = json.dumps(body.overlap.only_other if new_is_a else body.overlap.only_this)
        rel.computed_at = rel.updated_at
        s.flush()
        svc.log(s, idea, "OverlapFlagged", f"AI flagged overlap with {other.code}", system)
        svc.log(s, other, "OverlapFlagged", f"AI flagged overlap with {idea.code}", system)

    if not body.draft:
        background.add_task(ai_client.start_review_quietly, idea.code)  # runs after the commit
    return svc.respond(s, idea, other)  # the new idea is always first


EDITABLE = ("Draft", "Submitted", "Needs Revision", "Under Review", "Parked")


@router.put("/{code}", response_model=list[IdeaOut])
def revise_idea(code: str, body: IdeaRevise, background: BackgroundTasks, s: Session = Depends(get_session),
                user: User = Depends(current_user)):
    """Adjust & reshare with AI: saves the new text as the next revision and stores the new scorecard.
    An idea sent back for revision returns to Submitted."""
    idea = _readable(s, code, user)
    ensure_owner(user, idea)
    if idea.status not in EDITABLE:
        raise HTTPException(409, f"{idea.code} is {idea.status} and can no longer be edited.")
    edits = s.scalar(select(func.count()).select_from(IdeaEvent).where(
        IdeaEvent.idea_id == idea.id, IdeaEvent.event_type == "Edited")) or 0
    idea.title, idea.problem, idea.solution = body.title, body.problem, body.solution
    idea.expected_impact = body.expected_impact
    if body.department:
        idea.department = body.department
    svc.log(s, idea, "Edited", f"Adjusted & reshared with AI (v{edits + 2})", user)
    if idea.status == "Needs Revision":
        svc.change_status(s, idea, "Submitted", user, "Revised idea resubmitted")
    if body.evaluation:
        answers = s.scalar(select(func.count()).select_from(IdeaAnswer).where(IdeaAnswer.idea_id == idea.id)) or 0
        if body.evaluation.answer_count > answers:
            raise HTTPException(400, f"answerCount {body.evaluation.answer_count} is more than the {answers} answers saved.")
        svc.save_evaluation(s, idea, body.evaluation)
    background.add_task(ai_client.start_review_quietly, idea.code)
    return svc.respond(s, idea)


@router.post("/{code}/answers", response_model=list[IdeaOut], status_code=201)
def answer_follow_up(code: str, body: AnswerCreate, background: BackgroundTasks, s: Session = Depends(get_session),
                     user: User = Depends(current_user)):
    idea = _readable(s, code, user)
    ensure_owner(user, idea)
    seq = (s.scalar(select(func.max(IdeaAnswer.seq)).where(IdeaAnswer.idea_id == idea.id)) or 0) + 1
    s.add(IdeaAnswer(idea_id=idea.id, seq=seq, kind=body.kind, question=body.question, answer=body.answer))
    background.add_task(ai_client.start_review_quietly, idea.code)  # Claude reads the answers too
    return svc.respond(s, idea)


@router.post("/{code}/evaluations", response_model=list[IdeaOut], status_code=201)
def save_evaluation(code: str, body: EvaluationIn, s: Session = Depends(get_session), user: User = Depends(current_user)):
    """Stores a scorecard the Angular engine computed ("Re-run" / after a follow-up answer)."""
    idea = _readable(s, code, user)
    ensure_owner(user, idea)
    answers = s.scalar(select(func.count()).select_from(IdeaAnswer).where(IdeaAnswer.idea_id == idea.id)) or 0
    if body.answer_count > answers:
        raise HTTPException(400, f"answerCount {body.answer_count} is more than the {answers} answers saved.")
    svc.save_evaluation(s, idea, body)
    return svc.respond(s, idea)


@router.post("/{code}/like", response_model=LikeOut)
def toggle_support(code: str, s: Session = Depends(get_session), user: User = Depends(current_user)):
    """Support (like) an idea, or take the support back."""
    idea = _readable(s, code, user)
    like = s.get(IdeaLike, (idea.id, user.id))
    if like is None:
        s.add(IdeaLike(idea_id=idea.id, user_id=user.id))
    else:
        s.delete(like)
    s.flush()
    count = s.scalar(select(func.count()).select_from(IdeaLike).where(IdeaLike.idea_id == idea.id)) or 0
    s.commit()
    return LikeOut(likes=count, liked=like is None)


@router.post("/{code}/links", response_model=list[IdeaOut])
def link_ideas(code: str, body: RelationCreate, s: Session = Depends(get_session), user: User = Depends(reviewer)):
    idea, other = _readable(s, code, user), _readable(s, body.other_id, user)
    if idea.id == other.id:
        raise HTTPException(400, "An idea cannot be linked to itself.")
    rel = svc.get_relation(s, idea, other)
    if rel is not None and rel.status in svc.LINKED_STATUSES:
        return svc.respond(s, idea, other)  # already linked: nothing to do
    svc.upsert_relation(s, idea, other, "Linked", user)
    svc.log(s, idea, "Linked", f"Linked to {other.code}", user)
    svc.log(s, other, "Linked", f"Linked to {idea.code}", user)
    return svc.respond(s, idea, other)


@router.post("/{code}/merge", response_model=list[IdeaOut])
def merge_into(code: str, body: RelationCreate, s: Session = Depends(get_session), user: User = Depends(reviewer)):
    """Merges this idea into another: this one is parked and points to the other; both stay linked."""
    idea, other = _readable(s, code, user), _readable(s, body.other_id, user)
    if idea.id == other.id:
        raise HTTPException(400, "An idea cannot be merged into itself.")
    if "Draft" in (idea.status, other.status):
        raise HTTPException(409, "Drafts cannot be merged.")
    if idea.merged_into_id is not None:
        raise HTTPException(409, f"{idea.code} is already merged.")
    if other.merged_into_id == idea.id:
        raise HTTPException(409, f"{other.code} is already merged into {idea.code}.")
    svc.upsert_relation(s, idea, other, "Merged", user)
    idea.merged_into_id = other.id
    if idea.status != "Parked":
        svc.change_status(s, idea, "Parked", user, f"Merged into {other.code}")
    svc.log(s, idea, "Merged", f"Merged into {other.code}", user)
    svc.log(s, other, "Merged", f"{idea.code} was merged into this idea", user)
    s.add(Comment(idea_id=other.id, author_id=svc.get_user(s, svc.AI, "System").id, role="ai", kind="System",
                  body=f"{idea.code} ({idea.title}) was merged into this idea."[:2000]))
    if idea.submitted_by_id != user.id:
        svc.notify(s, "idea", f"Your idea '{idea.title}' was merged into {other.code}.", f"/ideas/{idea.code}", to=idea.submitter)
    return svc.respond(s, idea, other)
