r"""Create a user or reset a password.  Run from the backend folder:

    .venv\Scripts\python.exe set_user.py "Name" "password" Reviewer
    .venv\Scripts\python.exe set_user.py "Name" "password"            (Submitter)
    .venv\Scripts\python.exe set_user.py "Admin" "password" Admin        (the account manager)
"""
import sys

from sqlalchemy import func, select

from app.auth import ROLES, hash_password
from app.db import SessionLocal
from app.models import User

if len(sys.argv) < 3:
    sys.exit(__doc__)
name, password = sys.argv[1], sys.argv[2]
role = sys.argv[3] if len(sys.argv) > 3 else "Submitter"
if role not in ROLES:
    sys.exit(f"Role must be one of {ROLES}.")
if len(password) < 6:
    sys.exit("Password must be at least 6 characters.")
with SessionLocal() as s:
    user = s.scalar(select(User).where(func.lower(User.name) == name.lower()))
    if user is None:
        user = User(name=name, role=role)
        s.add(user)
    user.role, user.password_hash, user.is_active = role, hash_password(password), True
    s.commit()
    print(f"{user.name}: {user.role}, password set.")
