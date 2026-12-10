"""IdeaSphere API. Run from the backend folder:  uvicorn app.main:app --reload --port 8000

When hosted, the same app also serves the built Angular site (STATIC_DIR), so everything runs from one address.
"""
import os
import sys
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.orm import Session

from .db import get_session
from .setup import init_database
from .routers import ai, auth, delivery, ideas, insights, notifications, profile, projects, review, tags

# ---------- the AI service, mounted in this process (AI_EMBEDDED=true) ----------
# It stays a separate FastAPI app (idealoop/ai-service, package idealoop_ai) and is still called over HTTP
# (AI_SERVICE_URL, by default this server's own /ai-svc), so it can be split into its own service later.
AI_EMBEDDED = os.getenv("AI_EMBEDDED", "").strip().lower() in ("1", "true", "yes")
ai_app = None
if AI_EMBEDDED:
    _ai_src = Path(__file__).resolve().parents[2] / "ai-service"  # repo layout; in Docker the package is on the path
    if _ai_src.is_dir() and str(_ai_src) not in sys.path:
        sys.path.insert(0, str(_ai_src))
    os.environ.setdefault("AI_LOOPBACK_ONLY", "true")  # the mounted routes answer only this machine
    from . import ai_client as _ai_client

    # Triage tells this backend which tags to write (the AI service never writes app tables).
    os.environ.setdefault("APP_CALLBACK_URL", _ai_client.AI_URL.removesuffix("/ai-svc") + "/api/internal/ai-events")
    from idealoop_ai import main as ai_main  # noqa: E402

    ai_app = ai_main.app


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_database()
    _monthly_impact_reminders()
    if ai_app is not None:
        await ai_main.startup()  # Starlette does not run a mounted app's own lifespan
    yield
    if ai_app is not None:
        await ai_main.shutdown()


def _monthly_impact_reminders() -> None:
    """D10: on the 1st of the month, ask implementation owners for last month's figures (each once)."""
    from datetime import date

    if date.today().day != 1:
        return
    from . import services as svc
    from .db import SessionLocal
    from .routers.delivery import last_month

    try:
        with SessionLocal() as s:
            svc.remind_impact(s, last_month())
    except Exception:  # a reminder must never stop the server from starting
        import logging

        logging.getLogger("uvicorn.error").exception("Impact reminders failed")


app = FastAPI(title="IdeaSphere API", version="2.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in os.getenv("CORS_ORIGINS", "http://localhost:4200").split(",") if o.strip()],
    allow_methods=["*"],
    allow_headers=["*"],
)

for r in (auth.router, profile.router, ideas.router, review.router, delivery.router, projects.router,
          notifications.router, insights.router, ai.router, tags.router):
    app.include_router(r, prefix="/api")


if ai_app is not None:
    app.mount("/ai-svc", ai_app)


@app.get("/api/health", tags=["meta"])
def health(s: Session = Depends(get_session)):
    s.execute(text("SELECT 1"))
    return {"status": "ok", "database": "PostgreSQL"}


@app.exception_handler(IntegrityError)
async def integrity_error(_: Request, exc: IntegrityError):
    # A CHECK / UNIQUE / FOREIGN KEY constraint refused the change; nothing was saved.
    return JSONResponse(status_code=400, content={"detail": "The database rejected this change: " + _short(exc)})


@app.exception_handler(DBAPIError)
async def db_error(_: Request, exc: DBAPIError):
    return JSONResponse(status_code=503, content={"detail": "Database error: " + _short(exc)})


def _short(exc: DBAPIError) -> str:
    msg = (str(exc.orig) if exc.orig else str(exc)).strip()
    # psycopg messages: the first line is the reason, the rest is detail
    return msg.splitlines()[0][:300] if msg else "unknown error"


# ---------- the Angular site (hosted build only) ----------
# STATIC_DIR holds the output of `ng build` (index.html + assets). Any path that is not /api/... and not a
# real file gets index.html, so Angular's own routes (/login, /ideas, ...) work on refresh.
STATIC_DIR = Path(os.getenv("STATIC_DIR", Path(__file__).resolve().parent.parent / "static"))

if (STATIC_DIR / "index.html").is_file():
    _root = STATIC_DIR.resolve()

    @app.get("/{path:path}", include_in_schema=False)
    def site(path: str):
        if path == "api" or path.startswith("api/"):
            return JSONResponse(status_code=404, content={"detail": "Not Found"})
        file = (_root / path).resolve()
        if path and file.is_file() and file.is_relative_to(_root):
            return FileResponse(file)
        return FileResponse(_root / "index.html")
