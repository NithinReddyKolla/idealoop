"""Notifications: the bell in the top bar and the Notifications page."""
from fastapi import APIRouter, Depends
from sqlalchemy import and_, exists, false, or_, select, true
from sqlalchemy.orm import Session

from ..auth import REVIEW_ROLES, current_user
from ..db import get_session
from ..models import Notification, NotificationRead, User
from ..schemas import NotificationOut, NotificationsOut
from .. import services as svc

router = APIRouter(prefix="/notifications", tags=["notifications"])

LIMIT = 100


def _mine(user: User):
    """Notifications meant for this user, sent since their account was created."""
    to_me = or_(
        Notification.audience == "all",
        and_(Notification.audience == "reviewers", true() if user.role in REVIEW_ROLES else false()),
        Notification.user_id == user.id,
    )
    return and_(to_me, Notification.created_at >= user.created_at)


@router.get("", response_model=NotificationsOut)
def list_notifications(s: Session = Depends(get_session), user: User = Depends(current_user)):
    read = exists().where(NotificationRead.notification_id == Notification.id, NotificationRead.user_id == user.id)
    rows = s.execute(select(Notification, read).where(_mine(user))
                     .order_by(Notification.created_at.desc(), Notification.id.desc()).limit(LIMIT)).all()
    items = [NotificationOut(id=n.id, kind=n.kind, text=n.text, link=n.link, at=svc.fmt(n.created_at), read=r) for n, r in rows]
    return NotificationsOut(items=items, unread=sum(1 for i in items if not i.read))


@router.post("/read-all", response_model=NotificationsOut)
def read_all(s: Session = Depends(get_session), user: User = Depends(current_user)):
    already = select(NotificationRead.notification_id).where(NotificationRead.user_id == user.id)
    for nid in s.scalars(select(Notification.id).where(_mine(user), Notification.id.not_in(already))):
        s.add(NotificationRead(notification_id=nid, user_id=user.id))
    s.commit()
    return list_notifications(s, user)


@router.post("/{notification_id}/read", response_model=NotificationsOut)
def read_one(notification_id: int, s: Session = Depends(get_session), user: User = Depends(current_user)):
    n = s.scalar(select(Notification).where(Notification.id == notification_id, _mine(user)))
    if n is not None and s.get(NotificationRead, (n.id, user.id)) is None:
        s.add(NotificationRead(notification_id=n.id, user_id=user.id))
        s.commit()
    return list_notifications(s, user)
