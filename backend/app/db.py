"""Database engine and per-request session: PostgreSQL (Supabase), from DATABASE_URL in backend/.env."""
import os
from collections.abc import Iterator
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

load_dotenv(Path(__file__).resolve().parent.parent / ".env")


def _postgres_url(raw: str) -> str:
    """Supabase gives postgresql://...; SQLAlchemy needs the driver named (psycopg 3)."""
    for prefix in ("postgresql+psycopg://", "postgresql://", "postgres://"):
        if raw.startswith(prefix):
            return "postgresql+psycopg://" + raw[len(prefix):]
    raise RuntimeError("DATABASE_URL must start with postgresql:// (copy it from Supabase > Connect > Session pooler).")


DATABASE_URL = os.getenv("DATABASE_URL", "").strip()
if not DATABASE_URL:
    raise RuntimeError("DATABASE_URL is not set. Put the Supabase Session pooler connection string in backend/.env.")

# Supabase's free session pooler allows only a few connections, so keep the pool small.
engine = create_engine(_postgres_url(DATABASE_URL), pool_pre_ping=True, pool_size=3, max_overflow=2, pool_recycle=300)
SessionLocal = sessionmaker(engine, expire_on_commit=False)


def get_session() -> Iterator[Session]:
    """One session per request. Endpoints call session.commit(); anything not committed is rolled back on close."""
    with SessionLocal() as session:
        yield session
