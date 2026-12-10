"""Login. Accounts are created with set_user.py (or the starting accounts in setup.py); the profile is in routers/profile.py."""
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..auth import ROLES, make_token, verify_password
from ..db import get_session
from ..models import User
from ..schemas import AuthOut, LoginIn, SessionUser

router = APIRouter(prefix="/auth", tags=["auth"])


def _out(user: User) -> AuthOut:
    return AuthOut(token=make_token(user), user=SessionUser(name=user.name, role=user.role))


@router.post("/login", response_model=AuthOut)
def login(body: LoginIn, s: Session = Depends(get_session)):
    user = s.scalar(select(User).where(func.lower(User.name) == body.name.lower()))
    if user is None or not user.is_active or user.role not in ROLES or not verify_password(body.password, user.password_hash):
        raise HTTPException(401, "Wrong name or password.")
    return _out(user)
