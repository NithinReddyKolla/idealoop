"""IdeaLoop AI service: HTTP API the team's backend calls.

The backend is the only caller. It authenticates users, decides their role, and forwards the user's
id in `X-User-Id`; the shared `AI_SERVICE_TOKEN` is what makes that header trustworthy.
"""

import logging
import re
from contextlib import asynccontextmanager
from typing import Literal, Optional

from fastapi import Depends, FastAPI, Header, HTTPException, Query, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from idealoop_ai import assistants
from idealoop_ai.agents import extra_agents
from idealoop_ai.config import get_settings
from idealoop_ai.embeddings import embed_idea, warm_up
from idealoop_ai.models import (
    ChatResponse,
    CommitteeSummary,
    CommitteeSummaryRequest,
    DraftCheckResult,
    ExecutionPlan,
    Idea,
    IdeaInput,
    IdeaStatus,
    MergedIdea,
    MergeRequest,
    OwnerChatRequest,
    ProgressUpdate,
    Review,
    ReviewAccepted,
    ReviewerChatRequest,
    SubmitterChatRequest,
)
from idealoop_ai.pipeline import start_priority, start_review
from idealoop_ai.scoring import queue_entry, review_scores
from idealoop_ai.store import get_store, seed_sample_ideas
from idealoop_ai.store.base import Store
from idealoop_ai.visibility import submitter_review_view

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("idealoop")


async def startup() -> None:
    """Load the embedding model and open the store. The backend calls this when it mounts this app."""
    warm_up()
    store = get_store()
    await store.init()
    interrupted = await store.fail_interrupted()  # one instance: anything still "running" died with the last process
    if interrupted:
        log.warning("Marked %d review(s) interrupted by the last restart as failed", interrupted)
    from idealoop_ai import prompts, taxonomy

    from idealoop_ai.agents.triage import triage_schema

    db_tags = await store.list_tags()
    if db_tags:
        taxonomy.set_tags(db_tags)
    prompts.reset_prefix()
    triage_schema.cache_clear()
    log.info("Tag list: %d tags (%s)", len(taxonomy.tags()), "database" if db_tags else "tags.yaml")
    if get_settings().seed_sample_data:
        seeded = await seed_sample_ideas(store)
        if seeded:
            log.info("Seeded %d sample ideas", seeded)
    from idealoop_ai.overlap import get_index

    await get_index().load(store)  # C5: every idea's vectors in memory; re-embeds after a model change


async def shutdown() -> None:
    await get_store().close()


@asynccontextmanager
async def lifespan(_: FastAPI):
    # Runs only when this app is served on its own; a parent app that mounts it calls startup()/shutdown().
    await startup()
    yield
    await shutdown()


app = FastAPI(
    title="IdeaLoop AI Service",
    version="0.1.0",
    description="AI review agents, duplicate detection and assistant chat for IdeaLoop.",
    lifespan=lifespan,
)
LOOPBACK = {"127.0.0.1", "::1", "localhost"}


@app.middleware("http")
async def loopback_only(request, call_next):
    """When mounted in the public backend, refuse anything that does not come from this machine."""
    if get_settings().ai_loopback_only and (request.client is None or request.client.host not in LOOPBACK):
        from fastapi.responses import JSONResponse

        return JSONResponse(status_code=404, content={"detail": "Not Found"})
    return await call_next(request)


app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in get_settings().cors_origins.split(",")],
    allow_methods=["*"],
    allow_headers=["*"],
)


def require_token(authorization: Optional[str] = Header(default=None)) -> None:
    expected = get_settings().ai_service_token
    if expected and authorization != f"Bearer {expected}":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or missing service token")


def store_dep() -> Store:
    return get_store()


def user_id_dep(x_user_id: Optional[str] = Header(default=None)) -> str:
    if not x_user_id:
        raise HTTPException(status_code=400, detail="X-User-Id header is required (set by the backend)")
    return x_user_id


async def _idea_or_404(store: Store, idea_id: str) -> Idea:
    idea = await store.get_idea(idea_id)
    if idea is None:
        raise HTTPException(status_code=404, detail=f"Idea {idea_id} not found")
    return idea


@app.get("/health", tags=["meta"])
async def health() -> dict:
    s = get_settings()
    from idealoop_ai.agents.llm import active_model

    from idealoop_ai.llm.router import describe_profile

    return {"status": "ok", "model": active_model(), "routing": describe_profile(), "store": s.store_backend,
            "embedding_model": s.embedding_model}


api = Depends(require_token)


# ---------------------------------------------------------------------------
# Ideas. With Supabase these rows come from the team's `ideas` table; the endpoints stay useful for
# local demos and for telling the AI service about a new/edited idea.
# ---------------------------------------------------------------------------


class IdeaCreate(IdeaInput):
    id: Optional[str] = None
    submitted_by: Optional[str] = None
    start_review: bool = True


class IdeaPatch(BaseModel):
    title: Optional[str] = None
    department: Optional[str] = None
    description: Optional[str] = None
    expected_impact: Optional[str] = None
    status: Optional[IdeaStatus] = None
    owner_id: Optional[str] = None


def _ideas_writable(store: Store) -> None:
    if not store.ideas_writable:
        raise HTTPException(
            status_code=409,
            detail="Ideas are owned by the IdeaSphere backend in this deployment; create or edit them through its API.",
        )


async def _next_idea_id(store: Store) -> str:
    numbers = [int(m.group(1)) for i in await store.list_ideas() if (m := re.fullmatch(r"IDEA-(\d+)", i.id))]
    return f"IDEA-{(max(numbers) if numbers else 0) + 1:03d}"


@app.get("/ideas", response_model=list[Idea], tags=["ideas"], dependencies=[api])
async def list_ideas(store: Store = Depends(store_dep)):
    return await store.list_ideas()


@app.get("/ideas/{idea_id}", response_model=Idea, tags=["ideas"], dependencies=[api])
async def get_idea(idea_id: str, store: Store = Depends(store_dep)):
    return await _idea_or_404(store, idea_id)


@app.post("/ideas", status_code=201, tags=["ideas"], dependencies=[api])
async def create_idea(body: IdeaCreate, store: Store = Depends(store_dep)) -> dict:
    """Register an idea (embeds it) and, by default, start its AI review. Memory store only."""
    _ideas_writable(store)
    idea = Idea(
        id=body.id or await _next_idea_id(store),
        submitted_by=body.submitted_by,
        **body.model_dump(include={"title", "department", "description", "expected_impact"}),
    )
    await store.upsert_idea(idea)
    await store.save_embedding(idea.id, await embed_idea(idea))
    review = (await start_review(store, idea.id))[0] if body.start_review else None
    return {"idea": idea, "review_id": review.id if review else None}


@app.patch("/ideas/{idea_id}", response_model=Idea, tags=["ideas"], dependencies=[api])
async def patch_idea(idea_id: str, body: IdeaPatch, store: Store = Depends(store_dep)):
    _ideas_writable(store)
    idea = await _idea_or_404(store, idea_id)
    changes = body.model_dump(exclude_none=True)
    updated = idea.model_copy(update=changes)
    await store.upsert_idea(updated)
    if changes.keys() & {"title", "description", "expected_impact"}:
        await store.save_embedding(idea_id, await embed_idea(updated))
    return updated


# ---------------------------------------------------------------------------
# Reviews
# ---------------------------------------------------------------------------


@app.post("/ideas/{idea_id}/reviews", status_code=202, response_model=ReviewAccepted, tags=["reviews"], dependencies=[api])
async def trigger_review(
    idea_id: str,
    force: bool = Query(default=False, description="Run even if nothing changed since the latest completed review."),
    kind: Literal["full", "update", "check"] = Query(
        default="full", description="full: submit, reshare, reviewer re-run. update: the author's 'Update my review' "
        "(overlap is re-used when the idea text did not change). check: 'Check my idea' on a draft (Triage only)."),
    store: Store = Depends(store_dep),
):
    """Start a review in the background and poll GET /reviews/{review_id}. If the idea, its answers, the models
    and the prompts are unchanged since the latest completed review, that review is returned (reused=true)."""
    await _idea_or_404(store, idea_id)
    review, reused = await start_review(store, idea_id, kind=kind, force=force)
    return ReviewAccepted(review_id=review.id, idea_id=idea_id, status=review.status, reused=reused)


@app.post("/ideas/{idea_id}/priority", status_code=202, tags=["reviews"], dependencies=[api])
async def trigger_priority(idea_id: str, store: Store = Depends(store_dep)) -> dict:
    """C6: compute the priority score and recommendation on the latest completed review, if it has none yet.
    Called when an idea moves to Under Review, or when a reviewer opens it."""
    await _idea_or_404(store, idea_id)
    return {"idea_id": idea_id, "priority": await start_priority(store, idea_id)}


class ClarifyIn(BaseModel):
    message: str


@app.get("/ideas/{idea_id}/clarify", tags=["reviews"], dependencies=[api])
async def get_clarify(idea_id: str, store: Store = Depends(store_dep)) -> dict:
    """The author's conversation about the latest review's questions (opening message included)."""
    from idealoop_ai.agents import clarify

    return await clarify.load(store, await _idea_or_404(store, idea_id))


@app.post("/ideas/{idea_id}/clarify", tags=["reviews"], dependencies=[api])
async def post_clarify(idea_id: str, body: ClarifyIn, store: Store = Depends(store_dep)) -> dict:
    """One conversation turn. Returns the conversation and `saved_answers` for the app to write to IdeaAnswers.
    Starts no review."""
    from idealoop_ai.agents import clarify

    idea = await _idea_or_404(store, idea_id)
    review = await store.latest_review(idea_id)
    tri = review.agents.get("triage") if review else None
    if tri and tri.result and "compliance-privacy" in tri.result.get("tags", {}).get("priority", []):
        from idealoop_ai.llm.runner import current_sensitive

        current_sensitive.set(True)  # A5: hybrid keeps this conversation on the local model
    try:
        return await clarify.send(store, idea, body.message.strip()[:2000], review)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.get("/reviews/{review_id}/usage", tags=["reviews"], dependencies=[api])
async def review_usage(review_id: str, store: Store = Depends(store_dep)) -> dict:
    """Model usage of one review (A3): totals, and per agent."""
    from idealoop_ai.llm.runner import summarise_usage

    review = await store.get_review(review_id)
    if review is None:
        raise HTTPException(status_code=404, detail=f"Review {review_id} not found")
    per_agent = {name: summarise_usage(run.usage) for name, run in review.agents.items() if run.usage}
    everything = [u for run in review.agents.values() for u in run.usage]
    return {"review_id": review.id, "idea_id": review.idea_id, "status": review.status,
            "total": summarise_usage(everything), "agents": per_agent}


@app.get("/reviews/{review_id}", response_model=Review, tags=["reviews"], dependencies=[api])
async def get_review(review_id: str, store: Store = Depends(store_dep)):
    review = await store.get_review(review_id)
    if review is None:
        raise HTTPException(status_code=404, detail=f"Review {review_id} not found")
    return review


@app.get("/ideas/{idea_id}/reviews/latest", tags=["reviews"], dependencies=[api])
async def latest_review(
    idea_id: str,
    view: Literal["full", "submitter"] = Query(
        default="full",
        description="'submitter' strips the overall priority/band/recommendation and other people's idea details.",
    ),
    ensure_priority: bool = Query(default=False, description="Start the deferred priority step if it has not run (C6)."),
    store: Store = Depends(store_dep),
):
    review = await store.latest_review(idea_id)
    if review is None:
        await _idea_or_404(store, idea_id)
        raise HTTPException(status_code=404, detail=f"No review yet for {idea_id}")
    if ensure_priority and review.status == "completed" and review.agents.get("priority") and review.agents["priority"].status in ("queued", "failed"):
        await start_priority(store, idea_id)
        review = await store.latest_review(idea_id)
    if view == "submitter":
        from idealoop_ai.overlap import get_index

        return submitter_review_view(review, get_index().entries)  # cards from memory, no database query
    # R2: the reviewer's one score (priority, band, breakdown), computed in code from the Assess scores.
    return {**review.model_dump(mode="json"), "scores": review_scores(review)}


@app.get("/departments", tags=["ai"], dependencies=[api])
async def department_guides():
    """Each department's focus and example idea (conf/department_questions.yaml), for the Submit page hint."""
    from idealoop_ai import departments

    return departments.public()


@app.get("/scores", tags=["reviews"], dependencies=[api])
async def scores(store: Store = Depends(store_dep)):
    """R2, reviewers only (the backend checks): every idea's priority score, band, AI recommendation and
    closest match, from its newest finished review. One query; no AI call.

    When the Overlap step did not run (Triage stopped the idea as too vague, or it was never reviewed), the closest
    match comes from the similarity index instead (source "index"), so the queue still flags possible duplicates."""
    from idealoop_ai.overlap import get_index, index_match

    get_index().refresh_soon(store)
    out = {idea_id: queue_entry(review) for idea_id, review in (await store.settled_reviews()).items()}
    for idea_id in get_index().entries:
        q = out.setdefault(idea_id, {"state": "none"})
        if "top_match" not in q:
            m = index_match(idea_id)
            if m:
                q["top_match"] = m
    return out


# ---------------------------------------------------------------------------
# Extra AI features
# ---------------------------------------------------------------------------


@app.post("/drafts/similar", response_model=DraftCheckResult, tags=["ai"], dependencies=[api])
async def check_draft(body: IdeaInput, store: Store = Depends(store_dep)):
    """Pre-submit duplicate check. Embeddings only (no LLM), fast enough to call while the user types."""
    from idealoop_ai.overlap import draft_check

    return await draft_check(body, store)


@app.post("/merge", response_model=MergedIdea, tags=["ai"], dependencies=[api])
async def merge(body: MergeRequest, store: Store = Depends(store_dep)):
    """Draft one combined idea from overlapping ideas (e.g. IDEA-001, 002, 003)."""
    ideas = [await _idea_or_404(store, i) for i in dict.fromkeys(body.idea_ids)]
    if len(ideas) < 2:
        raise HTTPException(status_code=422, detail="Give at least two distinct idea IDs")
    merged = await extra_agents.merge_ideas(ideas)
    for idea in ideas:
        await store.save_artifact(idea.id, "merge_proposal", merged.model_dump(mode="json"))
    return merged


@app.post("/ideas/{idea_id}/execution-plan", response_model=ExecutionPlan, tags=["ai"], dependencies=[api])
async def make_execution_plan(idea_id: str, store: Store = Depends(store_dep)):
    """Milestones, owner and KPIs (planned impact) for an approved idea."""
    idea = await _idea_or_404(store, idea_id)
    plan = await extra_agents.execution_plan(idea, await store.latest_review(idea_id))
    await store.save_artifact(idea_id, "execution_plan", plan.model_dump(mode="json"))
    return plan


@app.post("/ideas/{idea_id}/committee-summary", response_model=CommitteeSummary, tags=["ai"], dependencies=[api])
async def make_committee_summary(idea_id: str, body: CommitteeSummaryRequest, store: Store = Depends(store_dep)):
    """Condense the reviewer discussion (comments sent by the backend) into a decision brief."""
    idea = await _idea_or_404(store, idea_id)
    if not body.comments:
        raise HTTPException(status_code=422, detail="No comments to summarise")
    summary = await extra_agents.committee_summary(idea, body.comments, await store.latest_review(idea_id))
    await store.save_artifact(idea_id, "committee_summary", summary.model_dump(mode="json"))
    return summary


@app.put("/ideas/{idea_id}/execution-plan", response_model=ExecutionPlan, tags=["tracking"], dependencies=[api])
async def save_execution_plan(idea_id: str, body: ExecutionPlan, store: Store = Depends(store_dep)):
    """Store the plan a human accepted (possibly edited from an assistant draft)."""
    await _idea_or_404(store, idea_id)
    await store.save_artifact(idea_id, "execution_plan", body.model_dump(mode="json"))
    return body


@app.get("/ideas/{idea_id}/progress", response_model=list[ProgressUpdate], tags=["tracking"], dependencies=[api])
async def list_progress(idea_id: str, store: Store = Depends(store_dep)):
    await _idea_or_404(store, idea_id)
    record = await store.get_artifact(idea_id, "progress_updates")
    return (record or {}).get("items", [])


@app.post("/ideas/{idea_id}/progress", response_model=ProgressUpdate, status_code=201, tags=["tracking"], dependencies=[api])
async def post_progress(idea_id: str, body: ProgressUpdate, store: Store = Depends(store_dep)):
    """Record a progress update the owner posted (often accepted from an owner-assistant draft)."""
    await _idea_or_404(store, idea_id)
    record = await store.get_artifact(idea_id, "progress_updates") or {"items": []}
    record["items"].append(body.model_dump(mode="json"))
    await store.save_artifact(idea_id, "progress_updates", record)
    return body


# ---------------------------------------------------------------------------
# Role-specific assistants. The backend picks the endpoint from the user's role and passes X-User-Id.
# Reuse the returned session_id to continue a conversation; drafts in the response are never applied.
# ---------------------------------------------------------------------------


async def _run_chat(coro):
    try:
        return await coro
    except assistants.AccessDenied as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except assistants.NotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except assistants.AssistantFailed as exc:
        log.error("Assistant failed: %s", exc)
        raise HTTPException(status_code=502, detail=f"Claude could not answer: {exc}") from exc


@app.post("/assistants/submitter/chat", response_model=ChatResponse, tags=["assistants"], dependencies=[api])
async def submitter_chat(
    body: SubmitterChatRequest, user_id: str = Depends(user_id_dep), store: Store = Depends(store_dep)
):
    """Coach for the idea's author: refine drafts, explain their own feedback, edit and resubmit their own idea."""
    return await _run_chat(assistants.submitter.chat(store, user_id, body))


@app.post("/assistants/reviewer/chat", response_model=ChatResponse, tags=["assistants"], dependencies=[api])
async def reviewer_chat(
    body: ReviewerChatRequest, user_id: str = Depends(user_id_dep), store: Store = Depends(store_dep)
):
    """Analyst for reviewers: full portfolio, second opinions, merge/plan/summary drafts. Attach the idea's comments."""
    return await _run_chat(assistants.reviewer.chat(store, user_id, body))


@app.post("/assistants/owner/chat", response_model=ChatResponse, tags=["assistants"], dependencies=[api])
async def owner_chat(body: OwnerChatRequest, user_id: str = Depends(user_id_dep), store: Store = Depends(store_dep)):
    """Delivery assistant for implementation owners: plan vs progress, planned vs realised impact, update drafts."""
    return await _run_chat(assistants.owner.chat(store, user_id, body))
