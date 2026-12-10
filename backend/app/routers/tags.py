"""Tags (B1-B3): the fixed list, a person's edits on an idea, and the AI service's Triage callback.

Rules:
* Source "ai" rows are Triage's choice and are replaced every time Triage runs.
* Source "author"/"reviewer" rows are a person's choice; the AI never touches them. Removing a tag keeps the
  row with Removed=true, so a later Triage run cannot add it back.
* Proposed tags (status "proposed") are stored but shown to nobody until a reviewer approves them (later).
"""
import hmac
import os
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from .. import services as svc
from ..auth import REVIEW_ROLES, current_user, ensure_owner
from ..db import get_session
from ..models import Idea, IdeaTag, Tag, User
from ..schemas import Camel, IdeaOut

router = APIRouter(tags=["tags"])


class TagListOut(Camel):
    slug: str
    label: str
    facet: str


class TagAdd(Camel):
    slug: str = Field(min_length=1, max_length=60)


@router.get("/tags", response_model=list[TagListOut])
def list_tags(s: Session = Depends(get_session), _: User = Depends(current_user)):
    """The active tag list, for the tag picker and the Library filter."""
    rows = s.scalars(select(Tag).where(Tag.status == "active").order_by(Tag.facet, Tag.label)).all()
    return [TagListOut(slug=t.slug, label=t.label, facet=t.facet) for t in rows]


def _editable(s: Session, code: str, user: User) -> Idea:
    idea = svc.get_idea(s, code)
    if idea.status == "Draft" and idea.submitted_by_id != user.id:
        raise HTTPException(404, f"Idea {code} not found.")
    ensure_owner(user, idea)  # the author, or a reviewer
    return idea


def _active_tag(s: Session, slug: str) -> Tag:
    tag = s.scalar(select(Tag).where(Tag.slug == slug, Tag.status == "active"))
    if tag is None:
        raise HTTPException(404, f"Unknown tag {slug!r}.")
    return tag


@router.post("/ideas/{code}/tags", response_model=list[IdeaOut])
def add_tag(code: str, body: TagAdd, s: Session = Depends(get_session), user: User = Depends(current_user)):
    idea, tag = _editable(s, code, user), _active_tag(s, body.slug)
    source = "reviewer" if user.role in REVIEW_ROLES and idea.submitted_by_id != user.id else "author"
    row = s.get(IdeaTag, (idea.id, tag.id))
    if row is None:
        s.add(IdeaTag(idea_id=idea.id, tag_id=tag.id, source=source, removed=False))
    else:
        row.source, row.removed = source, False
    return svc.respond(s, idea)


@router.delete("/ideas/{code}/tags/{slug}", response_model=list[IdeaOut])
def remove_tag(code: str, slug: str, s: Session = Depends(get_session), user: User = Depends(current_user)):
    idea, tag = _editable(s, code, user), _active_tag(s, slug)
    source = "reviewer" if user.role in REVIEW_ROLES and idea.submitted_by_id != user.id else "author"
    row = s.get(IdeaTag, (idea.id, tag.id))
    if row is None:
        s.add(IdeaTag(idea_id=idea.id, tag_id=tag.id, source=source, removed=True))
    else:
        row.source, row.removed = source, True  # kept, so Triage cannot add it back
    return svc.respond(s, idea)


# ---------- the AI service's callback ----------

class AiEvent(BaseModel):
    event: str
    idea_id: str
    review_id: str | None = None
    tags: dict[str, list[str]] = {}
    proposed_tag: dict[str, Any] | None = None
    suggested_title: str | None = None


def _service_only(request: Request, authorization: str | None = Header(default=None)) -> None:
    token = os.getenv("AI_SERVICE_TOKEN", "").strip()
    if token:
        if not hmac.compare_digest(authorization or "", f"Bearer {token}"):
            raise HTTPException(401, "Invalid service token.")
    elif request.client is None or request.client.host not in ("127.0.0.1", "::1", "localhost"):
        raise HTTPException(401, "Service token required.")


@router.post("/internal/ai-events", include_in_schema=False, dependencies=[Depends(_service_only)])
def ai_event(body: AiEvent, s: Session = Depends(get_session)):
    if body.event != "triage_completed":
        return {"ok": True, "ignored": body.event}
    idea = s.scalar(select(Idea).where(Idea.code == body.idea_id.upper()))
    if idea is None:
        raise HTTPException(404, f"Idea {body.idea_id} not found.")
    applied = apply_ai_tags(s, idea, body.tags, body.proposed_tag)
    if body.suggested_title and idea.title == svc.UNTITLED:  # D1: the title was left blank
        idea.title = body.suggested_title.strip()[:200]
    s.commit()
    return {"ok": True, "applied": applied}


def apply_ai_tags(s: Session, idea: Idea, tags: dict[str, list[str]], proposed: dict[str, Any] | None) -> list[str]:
    """Replace the idea's AI tags with Triage's choice, leaving every person-made row alone."""
    human = set(s.scalars(select(IdeaTag.tag_id).where(IdeaTag.idea_id == idea.id, IdeaTag.source != "ai")))
    s.execute(delete(IdeaTag).where(IdeaTag.idea_id == idea.id, IdeaTag.source == "ai"))
    slugs = list(dict.fromkeys(slug for values in tags.values() for slug in values))
    rows = s.scalars(select(Tag).where(Tag.slug.in_(slugs), Tag.status == "active")).all() if slugs else []
    applied = []
    for t in rows:
        if t.id not in human:
            s.add(IdeaTag(idea_id=idea.id, tag_id=t.id, source="ai"))
            applied.append(t.slug)
    if proposed and proposed.get("slug") and proposed.get("label"):
        tag = s.scalar(select(Tag).where(Tag.slug == proposed["slug"]))
        if tag is None:
            facet = proposed.get("facet") if proposed.get("facet") in ("topic", "tech", "beneficiary") else "topic"
            tag = Tag(slug=proposed["slug"][:60], label=str(proposed["label"])[:100], facet=facet, status="proposed")
            s.add(tag)
            s.flush()
        if tag.id not in human and tag.slug not in applied:
            s.add(IdeaTag(idea_id=idea.id, tag_id=tag.id, source="ai"))  # hidden while the tag is only proposed
    return applied
