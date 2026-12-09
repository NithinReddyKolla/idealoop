"""Claude AI: reviews, pre-submit duplicate check, role-specific assistants and reviewer drafts.

Access rules are applied here, before anything reaches the AI service:
* an idea's AI review is visible to its author (submitter view: no overall priority, band or
  recommendation, nothing about other people's ideas beyond title/department/status) and to reviewers (full);
* the reviewer assistant and the reviewer drafts (merge, execution plan, committee summary) need a reviewer;
* the submitter assistant can be scoped only to the user's own ideas.
The AI service enforces the same rules again from X-User-Id.
"""
import os
from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from .. import ai_client as ai
from .. import services as svc
from ..auth import REVIEW_ROLES, admin, current_user, ensure_owner, reviewer
from ..db import get_session
from ..models import Idea, User
from ..schemas import Camel

router = APIRouter(prefix="/ai", tags=["ai"])


class SimilarIn(Camel):
    title: str = Field(default="", max_length=200)
    description: str = Field(default="", max_length=6000)


class DraftIn(Camel):
    title: str = Field(default="", max_length=200)
    department: str = Field(default="", max_length=20)
    description: str = Field(default="", max_length=6000)


class AssistantIn(Camel):
    mode: Literal["submitter", "reviewer", "owner"]
    message: str = Field(min_length=1, max_length=4000)
    session_id: str | None = None
    idea_id: str | None = None
    draft: DraftIn | None = None


class MergeIn(Camel):
    idea_ids: list[str] = Field(min_length=2, max_length=6)


def _readable(s: Session, code: str, user: User) -> Idea:
    idea = svc.get_idea(s, code)
    if idea.status == "Draft" and idea.submitted_by_id != user.id:
        raise HTTPException(404, f"Idea {code} not found.")
    return idea


DAILY_LIMIT = int(os.getenv("AI_DAILY_LIMIT", "10"))
LIMIT_MESSAGES = {
    "check": "You've used today's {n} idea checks. Try again tomorrow, or submit the idea to get a full review.",
    "update": "You've updated your AI review {n} times today. Try again tomorrow; your answers are saved.",
}


def _count_use(s: Session, user: User, action: Literal["check", "update"]) -> None:
    """Per-user daily limit for submitters (A6). Reviewers and the admin are not limited."""
    if user.role in REVIEW_ROLES:
        return
    used = s.execute(text(
        'INSERT INTO "AiUsageCounters" ("UserId", "Day", "Action", "Count") VALUES (:u, :d, :a, 1) '
        'ON CONFLICT ("UserId", "Day", "Action") DO UPDATE SET "Count" = "AiUsageCounters"."Count" + 1 '
        'RETURNING "Count"'
    ), {"u": user.id, "d": date.today(), "a": action}).scalar_one()
    if used > DAILY_LIMIT:
        s.rollback()
        raise HTTPException(429, LIMIT_MESSAGES[action].format(n=DAILY_LIMIT))
    s.commit()


def _comments(idea: Idea) -> list[dict]:
    return [
        {"author": c.author.name, "role": c.role, "text": c.body, "created_at": c.created_at.isoformat()}
        for c in idea.comments
    ]


@router.get("/status")
def status(_: User = Depends(current_user)):
    """Whether Claude is configured and reachable (the UI falls back gracefully when it is not)."""
    if not ai.enabled():
        return {"enabled": False, "ok": False}
    try:
        health = ai.call("GET", "/health", timeout=5.0)
        return {"enabled": True, "ok": True, "model": health.get("model")}
    except HTTPException as exc:
        return {"enabled": True, "ok": False, "detail": exc.detail}


@router.get("/ideas/{code}/review")
def get_review(code: str, s: Session = Depends(get_session), user: User = Depends(current_user)):
    """Latest Claude review: full for reviewers, the submitter view for the author, 403 for anyone else."""
    idea = _readable(s, code, user)
    is_reviewer = user.role in REVIEW_ROLES
    if not is_reviewer and idea.submitted_by_id != user.id:
        raise HTTPException(403, "Only the author and reviewers can see this idea's AI review.")
    view = "full" if is_reviewer else "submitter"
    try:
        review = ai.call("GET", f"/ideas/{idea.code}/reviews/latest", params={"view": view})
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        review = None  # not reviewed yet
    return {"view": view, "review": review}


@router.post("/ideas/{code}/review", status_code=202)
def rerun_review(code: str, s: Session = Depends(get_session), user: User = Depends(current_user)):
    """Re-run the Claude review (the author or a reviewer)."""
    idea = _readable(s, code, user)
    ensure_owner(user, idea)
    _count_use(s, user, "update")
    out = ai.call("POST", f"/ideas/{idea.code}/reviews")
    return {"reviewId": out["review_id"], "status": out["status"], "reused": out.get("reused", False)}


@router.post("/similar")
def similar(body: SimilarIn, _: User = Depends(current_user)):
    """Pre-submit duplicate check (embeddings only, no Claude call): title, department, status and similarity."""
    if len(body.title.strip()) + len(body.description.strip()) < 15:
        return {"similarIdeas": [], "likelyDuplicate": False, "hint": None}
    out = ai.call("POST", "/drafts/similar", json={
        "title": body.title, "department": "", "description": body.description, "expected_impact": "",
    })
    return {"similarIdeas": out["similar_ideas"], "likelyDuplicate": out["likely_duplicate"], "hint": out.get("hint")}


@router.post("/assistant")
def assistant(body: AssistantIn, s: Session = Depends(get_session), user: User = Depends(current_user)):
    """Chat with the assistant for the user's role. The reviewer assistant gets the idea's discussion thread."""
    payload: dict = {"message": body.message, "session_id": body.session_id}
    idea = _readable(s, body.idea_id, user) if body.idea_id else None

    if body.mode == "reviewer":
        if user.role not in REVIEW_ROLES:
            raise HTTPException(403, "The reviewer assistant is for reviewers.")
        if idea:
            payload.update(idea_id=idea.code, comments=_comments(idea))
    elif body.mode == "submitter":
        if idea:
            if idea.submitted_by_id != user.id:
                raise HTTPException(403, "The coach can discuss only your own ideas.")
            payload["idea_id"] = idea.code
        elif body.draft and (body.draft.title.strip() or body.draft.description.strip()):
            payload["draft"] = {
                "title": body.draft.title, "department": body.draft.department,
                "description": body.draft.description, "expected_impact": "",
            }
    elif idea:  # owner: the AI service checks the user owns the implementation
        payload["idea_id"] = idea.code

    out = ai.call("POST", f"/assistants/{body.mode}/chat", user_name=user.name, json=payload, timeout=ai.CHAT_TIMEOUT)
    return {
        "sessionId": out["session_id"], "role": out["role"], "reply": out["reply"],
        "reviewTriggered": out.get("review_triggered"), "drafts": out.get("drafts", []),
    }


# ---------- usage (admin) ----------

@router.get("/reviews/{review_id}/usage")
def review_usage(review_id: str, _: User = Depends(admin)):
    """Model calls, tokens, cost and time of one review (A3)."""
    return ai.call("GET", f"/reviews/{review_id}/usage")


@router.get("/ideas/{code}/usage")
def idea_usage(code: str, s: Session = Depends(get_session), user: User = Depends(admin)):
    """Usage of the latest review of an idea."""
    idea = _readable(s, code, user)
    latest = ai.call("GET", f"/ideas/{idea.code}/reviews/latest")
    return ai.call("GET", f"/reviews/{latest['id']}/usage")


# ---------- reviewer drafts (nothing is applied; the reviewer decides) ----------

@router.post("/merge")
def merge_draft(body: MergeIn, s: Session = Depends(get_session), user: User = Depends(reviewer)):
    codes = [_readable(s, c, user).code for c in dict.fromkeys(body.idea_ids)]
    return ai.call("POST", "/merge", json={"idea_ids": codes}, timeout=ai.AGENT_TIMEOUT)


@router.post("/ideas/{code}/execution-plan")
def execution_plan_draft(code: str, s: Session = Depends(get_session), user: User = Depends(reviewer)):
    idea = _readable(s, code, user)
    return ai.call("POST", f"/ideas/{idea.code}/execution-plan", timeout=ai.AGENT_TIMEOUT)


@router.post("/ideas/{code}/committee-summary")
def committee_summary(code: str, s: Session = Depends(get_session), user: User = Depends(reviewer)):
    idea = _readable(s, code, user)
    comments = _comments(idea)
    if not comments:
        raise HTTPException(409, "There is no discussion to summarise yet.")
    return ai.call("POST", f"/ideas/{idea.code}/committee-summary", json={"comments": comments}, timeout=ai.AGENT_TIMEOUT)
