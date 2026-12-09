"""Login. Accounts are created by the Admin (routers/admin.py); the profile is in routers/profile.py.

Quick Demo logins (the login page's "Quick Demo" buttons) sign in to an existing demo account without a password.
They are off unless DEMO_LOGINS=true, and never reach the Admin account.
"""
import os

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..auth import ROLES, make_token, verify_password
from ..db import get_session
from ..models import User
from ..schemas import AuthOut, DemoLoginIn, LoginIn, SessionUser

router = APIRouter(prefix="/auth", tags=["auth"])


def _out(user: User) -> AuthOut:
    return AuthOut(token=make_token(user), user=SessionUser(name=user.name, role=user.role))


@router.post("/login", response_model=AuthOut)
def login(body: LoginIn, s: Session = Depends(get_session)):
    user = s.scalar(select(User).where(func.lower(User.name) == body.name.lower()))
    if user is None or not user.is_active or user.role not in ROLES or not verify_password(body.password, user.password_hash):
        raise HTTPException(401, "Wrong name or password.")
    return _out(user)


def _demo_enabled() -> bool:
    return os.getenv("DEMO_LOGINS", "").strip().lower() in ("1", "true", "yes", "on")


DEMO_ACCOUNTS = {"Reviewer": ("DEMO_REVIEWER", "Reviewer"), "Submitter": ("DEMO_SUBMITTER", "Submitter")}


@router.get("/demo")
def demo_available():
    """Whether the login page shows the Quick Demo buttons."""
    return {"enabled": _demo_enabled()}


@router.post("/demo", response_model=AuthOut)
def demo_login(body: DemoLoginIn, s: Session = Depends(get_session)):
    if not _demo_enabled():
        raise HTTPException(403, "Quick demo logins are turned off.")
    env, default = DEMO_ACCOUNTS[body.role]
    name = os.getenv(env, default).strip()
    user = s.scalar(select(User).where(func.lower(User.name) == name.lower()))
    if user is None or not user.is_active or user.role != body.role:
        raise HTTPException(404, f"The demo {body.role.lower()} account ({name}) does not exist or is disabled.")
    return _out(user)
