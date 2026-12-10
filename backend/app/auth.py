"""Login for Submitters, Reviewers and the Admin who manages their accounts, using only the standard library.

Passwords: PBKDF2-SHA256 with a random salt, stored in Users.PasswordHash.
Tokens: "<payload>.<signature>", payload = base64url JSON {uid, exp}, signed with HMAC-SHA256 and AUTH_SECRET (.env).
Every API call except login and health sends "Authorization: Bearer <token>".
"""
import base64
import hashlib
import hmac
import json
import os
import secrets
import time

from fastapi import Depends, Header, HTTPException
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import set_committed_value

from .db import get_session  # also loads .env
from .models import Idea, User

ROLES = ("Submitter", "Reviewer", "Admin")
TOKEN_SECONDS = 12 * 3600
_ITER = 200_000
_SECRET = (os.getenv("AUTH_SECRET") or "").encode()
if not _SECRET:
    # No secret configured: tokens stay valid only until the server restarts.
    _SECRET = secrets.token_bytes(32)


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, _ITER)
    return f"pbkdf2_sha256${_ITER}${_b64(salt)}${_b64(dk)}"


def verify_password(password: str, stored: str | None) -> bool:
    try:
        algo, iters, salt, dk = (stored or "").split("$")
        if algo != "pbkdf2_sha256":
            return False
        test = hashlib.pbkdf2_hmac("sha256", password.encode(), _unb64(salt), int(iters))
        return hmac.compare_digest(test, _unb64(dk))
    except ValueError:
        return False


def make_token(user: User) -> str:
    payload = _b64(json.dumps({"uid": user.id, "exp": int(time.time()) + TOKEN_SECONDS}).encode())
    sig = _b64(hmac.new(_SECRET, payload.encode(), hashlib.sha256).digest())
    return f"{payload}.{sig}"


def _user_id(token: str) -> int | None:
    try:
        payload, sig = token.split(".")
        good = _b64(hmac.new(_SECRET, payload.encode(), hashlib.sha256).digest())
        if not hmac.compare_digest(sig, good):
            return None
        data = json.loads(_unb64(payload))
        return int(data["uid"]) if data.get("exp", 0) > time.time() else None
    except (ValueError, KeyError, TypeError):
        return None


def current_user(authorization: str | None = Header(default=None), x_acting_as: str | None = Header(default=None),
                 s: Session = Depends(get_session)) -> User:
    """The logged-in user (401 if the token is missing, wrong or expired).

    "X-Acting-As: submitter" is sent by a reviewer account in My ideas mode: for this request it is treated as a
    Submitter, so it gets the submitter's views and permissions. The header can only lower access, never raise it.
    The role is changed in memory only (set_committed_value does not mark the row dirty, so it is never saved).
    """
    token = (authorization or "").removeprefix("Bearer ").strip()
    uid = _user_id(token) if token else None
    user = s.get(User, uid) if uid else None
    if user is None or not user.is_active or user.role not in ROLES:
        raise HTTPException(401, "Please log in.", headers={"WWW-Authenticate": "Bearer"})
    if (x_acting_as or "").strip().lower() == "submitter" and user.role != "Submitter":
        set_committed_value(user, "role", "Submitter")
    return user


REVIEW_ROLES = ("Reviewer", "Admin")  # the Admin reviews like a reviewer and also manages accounts


def reviewer(user: User = Depends(current_user)) -> User:
    if user.role not in REVIEW_ROLES:
        raise HTTPException(403, "Only reviewers can do this.")
    return user


def admin(user: User = Depends(current_user)) -> User:
    if user.role != "Admin":
        raise HTTPException(403, "Only the admin can do this.")
    return user


def ensure_owner(user: User, idea: Idea) -> None:
    """Submitters may change only their own ideas; reviewers and the admin may refine any idea."""
    if user.role not in REVIEW_ROLES and idea.submitted_by_id != user.id:
        raise HTTPException(403, f"Only the submitter of {idea.code} or a reviewer can do this.")
