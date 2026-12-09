"""The logged-in user's own profile (Settings page): department, email and password."""
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..auth import current_user, hash_password, verify_password
from ..db import get_session
from ..models import User
from ..schemas import PasswordChange, ProfileOut, ProfileUpdate

router = APIRouter(prefix="/me", tags=["profile"])


def _out(u: User) -> ProfileOut:
    return ProfileOut(name=u.name, role=u.role, department=u.department or "", email=u.email or "")


@router.get("", response_model=ProfileOut)
def me(user: User = Depends(current_user)):
    return _out(user)


@router.put("", response_model=ProfileOut)
def update_me(body: ProfileUpdate, s: Session = Depends(get_session), user: User = Depends(current_user)):
    if body.department is not None:
        user.department = body.department
    if body.email is not None:
        email = body.email.strip().lower() or None
        if email and s.scalar(select(User).where(func.lower(User.email) == email, User.id != user.id)):
            raise HTTPException(409, "Another account already uses this email.")
        user.email = email
    s.commit()
    return _out(user)


@router.put("/password", status_code=204)
def change_password(body: PasswordChange, s: Session = Depends(get_session), user: User = Depends(current_user)):
    if not verify_password(body.current, user.password_hash):
        raise HTTPException(400, "Your current password is not right.")
    user.password_hash = hash_password(body.new)
    s.commit()
