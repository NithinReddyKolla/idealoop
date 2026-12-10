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
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from .. import ai_client as ai
from .. import services as svc
from ..auth import REVIEW_ROLES, current_user, ensure_owner, reviewer
from ..db import get_session
from ..models import Idea, IdeaAnswer, User, utcnow
from ..schemas import AnswerOut, Camel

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
DAILY_LIMITS = {"clarify": int(os.getenv("AI_DAILY_CHAT_LIMIT", "40"))}  # chat messages are cheap and short
LIMIT_MESSAGES = {
    "check": "You've used today's {n} idea checks. Try again tomorrow, or submit the idea to get a full review.",
    "update": "You've updated your AI review {n} times today. Try again tomorrow; your answers are saved.",
    "clarify": "You've sent {n} messages to the AI today. Try again tomorrow; your answers so far are saved.",
}


def _count_use(s: Session, user: User, action: Literal["check", "update", "clarify"]) -> None:
    """Per-user daily limit for submitters (A6). Reviewers are not limited."""
    if user.role in REVIEW_ROLES:
        return
    used = s.execute(text(
        'INSERT INTO "AiUsageCounters" ("UserId", "Day", "Action", "Count") VALUES (:u, :d, :a, 1) '
        'ON CONFLICT ("UserId", "Day", "Action") DO UPDATE SET "Count" = "AiUsageCounters"."Count" + 1 '
        'RETURNING "Count"'
    ), {"u": user.id, "d": date.today(), "a": action}).scalar_one()
    limit = DAILY_LIMITS.get(action, DAILY_LIMIT)
    if used > limit:
        s.rollback()
        raise HTTPException(429, LIMIT_MESSAGES[action].format(n=limit))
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
    """Latest Claude review: full for reviewers, the submitter view for the author, 403 for anyone else.
    A reviewer's own idea gets the author's view: no priority score or recommendation on your own idea."""
    idea = _readable(s, code, user)
    is_reviewer = user.role in REVIEW_ROLES and idea.submitted_by_id != user.id
    if not is_reviewer and idea.submitted_by_id != user.id:
        raise HTTPException(403, "Only the author and reviewers can see this idea's AI review.")
    view = "full" if is_reviewer else "submitter"
    params = {"view": view}
    if is_reviewer:
        params["ensure_priority"] = "true"  # C6: a reviewer opening the idea starts the deferred priority step
    try:
        review = ai.call("GET", f"/ideas/{idea.code}/reviews/latest", params=params)
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        review = None  # not reviewed yet
    return {"view": view, "review": review}


@router.get("/scores")
def scores(s: Session = Depends(get_session), user: User = Depends(reviewer)):
    """R2: every idea's one reviewer score (priority 0-100 and band, computed in code from the Assess scores),
    the AI recommendation once it has run, and the closest similar idea. Your own ideas are left out: a
    reviewer does not see the priority of their own idea (R1)."""
    mine = set(s.scalars(select(Idea.code).where(Idea.submitted_by_id == user.id)))
    out = {}
    for code, q in ai.call("GET", "/scores").items():
        if code in mine:
            out[code] = {"state": "own"}
            continue
        top = q.get("top_match")
        out[code] = {
            "state": q["state"],
            "priorityScore": q.get("priority_score"),
            "priorityBand": q.get("priority_band"),
            "average": q.get("average"),
            "recommendation": q.get("recommendation"),
            "topMatch": {"ideaId": top["idea_id"], "similarity": top.get("similarity"), "relation": top.get("relation"),
                         "source": top.get("source", "ai")} if top else None,
        }
    return out


@router.get("/departments")
def department_guides(_: User = Depends(current_user)):
    """What each department's ideas usually aim at, with an example idea (the Submit page hint)."""
    return ai.call("GET", "/departments")


@router.get("/my-scores")
def my_scores(s: Session = Depends(get_session), user: User = Depends(current_user)):
    """The caller's own ideas: the AI review state and the plain average of the criterion scores, as on the idea
    page. Never the priority score, band or recommendation (submitters do not see those)."""
    mine = set(s.scalars(select(Idea.code).where(Idea.submitted_by_id == user.id)))
    if not mine:
        return {}
    return {code: {"state": q["state"], "average": q.get("average")}
            for code, q in ai.call("GET", "/scores").items() if code in mine}


@router.post("/ideas/{code}/review", status_code=202)
def rerun_review(code: str, s: Session = Depends(get_session), user: User = Depends(current_user)):
    """The author's "Update my review" (Triage + Assess + Improve; overlap only if the text changed) or a
    reviewer's "Re-run" (full review). Unchanged idea and answers: the latest review is returned, no AI call."""
    idea = _readable(s, code, user)
    ensure_owner(user, idea)
    _count_use(s, user, "update")
    kind = "full" if user.role in REVIEW_ROLES and idea.submitted_by_id != user.id else "update"
    out = ai.call("POST", f"/ideas/{idea.code}/reviews", params={"kind": kind})
    return {"reviewId": out["review_id"], "status": out["status"], "reused": out.get("reused", False)}


class ClarifyMessageIn(Camel):
    message: str = Field(min_length=1, max_length=2000)


def _conversation(out: dict) -> dict:
    return {
        "reviewId": out.get("review_id"),
        "reviewStatus": out.get("review_status"),
        "questions": out.get("questions", []),
        "answered": out.get("answered", {}),
        "done": out.get("done", False),
        "messages": [{k: m[k] for k in ("role", "text", "at", "saved") if k in m} for m in out.get("messages", [])],
    }


@router.get("/ideas/{code}/clarify")
def get_clarify(code: str, s: Session = Depends(get_session), user: User = Depends(current_user)):
    """The AI's questions as a conversation: the author's thread (reviewers can read it)."""
    idea = _readable(s, code, user)
    if user.role not in REVIEW_ROLES and idea.submitted_by_id != user.id:
        raise HTTPException(403, "Only the author and reviewers can see this conversation.")
    return _conversation(ai.call("GET", f"/ideas/{idea.code}/clarify"))


@router.post("/ideas/{code}/clarify")
def post_clarify(code: str, body: ClarifyMessageIn, s: Session = Depends(get_session), user: User = Depends(current_user)):
    """The author answers or asks the AI something. Answers it recognises are saved to the idea (one per question).
    No AI review starts; the author clicks "Update my review" when ready."""
    idea = _readable(s, code, user)
    if idea.submitted_by_id != user.id:
        raise HTTPException(403, "Only the idea's author can answer the AI's questions.")
    _count_use(s, user, "clarify")
    out = ai.call("POST", f"/ideas/{idea.code}/clarify", json={"message": body.message}, timeout=ai.AGENT_TIMEOUT)
    for a in out.get("saved_answers", []):
        existing = s.scalar(select(IdeaAnswer).where(IdeaAnswer.idea_id == idea.id, IdeaAnswer.question_id == a["question_id"]))
        if existing is not None:
            existing.answer, existing.answered_at = a["answer"][:2000], utcnow()
        else:
            seq = (s.scalar(select(func.max(IdeaAnswer.seq)).where(IdeaAnswer.idea_id == idea.id)) or 0) + 1
            s.add(IdeaAnswer(idea_id=idea.id, seq=seq, kind="detail", question_id=a["question_id"],
                             question=a["question"][:500], answer=a["answer"][:2000]))
    s.commit()
    rows = s.scalars(select(IdeaAnswer).where(IdeaAnswer.idea_id == idea.id).order_by(IdeaAnswer.seq)).all()
    # Only the idea's answers (1 query) instead of the whole idea: every query is a round trip to the database.
    answers = [AnswerOut(kind=a.kind, question_id=a.question_id, question=a.question, answer=a.answer,
                         asked_at=svc.fmt(a.asked_at), answered_at=svc.fmt(a.answered_at)).model_dump(by_alias=True)
               for a in rows]
    return {**_conversation(out), "answers": answers}


@router.post("/ideas/{code}/check", status_code=202)
def check_draft(code: str, s: Session = Depends(get_session), user: User = Depends(current_user)):
    """D1 "Check my idea" (option B): Triage only on the author's draft. Its questions open the same conversation
    as on the idea page; answers are saved on the draft and read by the first full review."""
    idea = _readable(s, code, user)
    if idea.submitted_by_id != user.id or idea.status != "Draft":
        raise HTTPException(409, "Check my idea works on your own draft.")
    if not idea.problem.strip() and not idea.solution.strip():
        raise HTTPException(400, "Describe the problem or what you would do first.")
    _count_use(s, user, "check")
    out = ai.call("POST", f"/ideas/{idea.code}/reviews", params={"kind": "check"})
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


# ---------- usage (reviewers) ----------

@router.get("/reviews/{review_id}/usage")
def review_usage(review_id: str, _: User = Depends(reviewer)):
    """Model calls, tokens, cost and time of one review (A3)."""
    return ai.call("GET", f"/reviews/{review_id}/usage")


@router.get("/ideas/{code}/usage")
def idea_usage(code: str, s: Session = Depends(get_session), user: User = Depends(reviewer)):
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
