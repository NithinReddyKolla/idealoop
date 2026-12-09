"""IdeaSphere API. Run from the backend folder:  uvicorn app.main:app --reload --port 8000

When hosted, the same app also serves the built Angular site (STATIC_DIR), so everything runs from one address.
"""
import os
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
from .routers import admin, auth, delivery, ideas, insights, notifications, profile, projects, review


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_database()
    yield


app = FastAPI(title="IdeaSphere API", version="2.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in os.getenv("CORS_ORIGINS", "http://localhost:4200").split(",") if o.strip()],
    allow_methods=["*"],
    allow_headers=["*"],
)

for r in (auth.router, profile.router, admin.router, ideas.router, review.router, delivery.router, projects.router,
          notifications.router, insights.router):
    app.include_router(r, prefix="/api")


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
