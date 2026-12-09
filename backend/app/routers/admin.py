"""Admin: create Submitter and Reviewer accounts, reset passwords, disable or enable accounts."""
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..auth import admin, hash_password
from ..db import get_session
from ..models import Idea, IdeaEvent, User
from ..schemas import AccountCreate, AccountOut, ActiveSet, PasswordReset, UserType
from .. import services as svc

router = APIRouter(prefix="/admin/users", tags=["admin"], dependencies=[Depends(admin)])


def _accounts(s: Session, users: list[User]) -> list[AccountOut]:
    ids = [u.id for u in users]
    submitted = dict(s.execute(select(Idea.submitted_by_id, func.count()).where(Idea.submitted_by_id.in_(ids))
                               .group_by(Idea.submitted_by_id)).all()) if ids else {}
    decided = dict(s.execute(select(IdeaEvent.actor_id, func.count()).where(
        IdeaEvent.actor_id.in_(ids), IdeaEvent.event_type == "StatusChanged",
        IdeaEvent.to_status.in_(("Approved", "Needs Revision", "Rejected", "Parked"))).group_by(IdeaEvent.actor_id)).all()) if ids else {}
    return [AccountOut(id=u.id, name=u.name, role=u.role, active=u.is_active, created_at=svc.fmt(u.created_at),
                       ideas=(submitted if u.role == "Submitter" else decided).get(u.id, 0)) for u in users]


def _get(s: Session, user_id: int) -> User:
    u = s.get(User, user_id)
    if u is None or u.role not in ("Submitter", "Reviewer"):
        raise HTTPException(404, f"User {user_id} not found.")
    return u


@router.get("", response_model=list[AccountOut])
def list_accounts(role: UserType, s: Session = Depends(get_session)):
    return _accounts(s, list(s.scalars(select(User).where(User.role == role).order_by(User.name))))


@router.post("", response_model=AccountOut, status_code=201)
def create_account(body: AccountCreate, s: Session = Depends(get_session)):
    existing = s.scalar(select(User).where(func.lower(User.name) == body.name.lower()))
    if existing is not None:
        raise HTTPException(409, f"A user named {existing.name} already exists ({existing.role}).")
    u = User(name=body.name, role=body.role, password_hash=hash_password(body.password), is_active=True)
    s.add(u)
    s.commit()
    return _accounts(s, [u])[0]


@router.put("/{user_id}/password", response_model=AccountOut)
def reset_password(user_id: int, body: PasswordReset, s: Session = Depends(get_session)):
    u = _get(s, user_id)
    u.password_hash = hash_password(body.password)
    s.commit()
    return _accounts(s, [u])[0]


@router.put("/{user_id}/active", response_model=AccountOut)
def set_active(user_id: int, body: ActiveSet, s: Session = Depends(get_session)):
    """A disabled user cannot log in; their ideas, comments and history stay."""
    u = _get(s, user_id)
    u.is_active = body.active
    s.commit()
    return _accounts(s, [u])[0]
