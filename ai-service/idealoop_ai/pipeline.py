"""Review orchestration: fan out the five analysis agents, then the priority/decision agent.

Each agent's result is written to the store the moment it finishes, so a UI watching the review
(Supabase Realtime later, polling now) can fill in cards one by one.
"""

import asyncio
import hashlib
import logging
import uuid
from typing import Awaitable, Callable, Optional, TypeVar

from pydantic import BaseModel

from idealoop_ai.agents import review_agents as ra
from idealoop_ai.agents.llm import active_model
from idealoop_ai.config import get_settings
from idealoop_ai.embeddings import embed_idea
from idealoop_ai.llm import router
from idealoop_ai.agents.triage import run_triage
from idealoop_ai.events import notify_app
from idealoop_ai.llm.runner import current_sensitive, current_usage
from idealoop_ai.models import REVIEW_AGENTS, AgentRun, Idea, Review, utcnow
from idealoop_ai.prompts import version_of
from idealoop_ai.store.base import Store

log = logging.getLogger("idealoop.pipeline")
T = TypeVar("T", bound=BaseModel)


PIPELINE_AGENTS = ("triage", "duplicate", "evaluation", "feasibility", "cost", "improvement", "priority")


def review_key(idea: Idea) -> str:
    """Cache key of a review (A4): idea text + answers, the models routed to each agent, prompt versions."""
    from idealoop_ai.embeddings import idea_text

    routes = "|".join(router.route(a).signature() for a in PIPELINE_AGENTS)
    versions = "|".join(f"{a}:{version_of(a)}" for a in PIPELINE_AGENTS)
    return hashlib.sha256(f"{idea_text(idea)}\n{routes}\n{versions}".encode("utf-8")).hexdigest()


async def create_review(store: Store, idea_id: str, input_hash: Optional[str] = None, kind: str = "full") -> Review:
    review = Review(
        id=f"rev_{uuid.uuid4().hex[:12]}",
        idea_id=idea_id,
        agents={name: AgentRun(agent=name) for name in REVIEW_AGENTS},
        model=active_model(),
        input_hash=input_hash,
        kind=kind,
    )
    return await store.create_review(review)


async def _tracked(
    store: Store, review_id: str, name: str, fn: Callable[[], Awaitable[T]]
) -> Optional[T]:
    run = AgentRun(agent=name, status="running", started_at=utcnow())
    await store.update_agent_run(review_id, run)
    usage: list[dict] = []
    token = current_usage.set(usage)  # the runner appends one entry per model call (A3)
    try:
        result = await fn()
    except Exception as exc:  # one failing agent must not sink the others
        log.exception("Agent %s failed for review %s", name, review_id)
        await store.update_agent_run(
            review_id,
            run.model_copy(update={"status": "failed", "error": f"{type(exc).__name__}: {exc}",
                                   "finished_at": utcnow(), "usage": usage}),
        )
        return None
    finally:
        current_usage.reset(token)
    await store.update_agent_run(
        review_id,
        run.model_copy(
            update={"status": "completed", "result": result.model_dump(mode="json"), "finished_at": utcnow(), "usage": usage}
        ),
    )
    return result


_background: set[asyncio.Task] = set()


async def start_review(store: Store, idea_id: str, *, force: bool = False) -> tuple[Review, bool]:
    """Start a review in the background, unless nothing changed since the latest completed one (A4).
    Returns (review, reused)."""
    idea = await store.get_idea(idea_id)
    key = review_key(idea) if idea else None
    if key and not force:
        latest = await store.latest_review(idea_id)
        if latest and latest.status == "completed" and latest.input_hash == key:
            return latest, True
    review = await create_review(store, idea_id, input_hash=key)
    task = asyncio.create_task(execute_review(store, review.id))
    _background.add(task)  # keep a reference so the task is not garbage-collected mid-run
    task.add_done_callback(_background.discard)
    return review, False


async def execute_review(store: Store, review_id: str) -> Review:
    review = await store.get_review(review_id)
    if review is None:
        raise ValueError(f"Unknown review {review_id}")
    idea = await store.get_idea(review.idea_id)
    if idea is None:
        await store.update_review(review_id, status="failed", finished_at=utcnow())
        raise ValueError(f"Unknown idea {review.idea_id}")

    await store.update_review(review_id, status="running")
    # Retrieve the nearest ideas once: the duplicate judge and the other agents all use them (A2: no full portfolio).
    vector = await embed_idea(idea)
    await store.save_embedding(idea.id, vector)
    hits = await store.search_similar(vector, get_settings().duplicate_top_k, exclude_ids=(idea.id,))
    neighbours = [other for other, _ in hits]

    # Triage first: tags (written by the app via a callback) and whether the idea is privacy-sensitive.
    tri = await _tracked(store, review_id, "triage", lambda: run_triage(idea))
    if tri is not None:
        await notify_app("triage_completed", {
            "review_id": review_id,
            "idea_id": idea.id,
            "tags": tri.tags,
            "proposed_tag": tri.proposed_tag.model_dump() if tri.proposed_tag else None,
        })
        if tri.sensitive:
            current_sensitive.set(True)  # A5: the remaining agents use the profile's sensitive (local) model

    duplicate, evaluation, feasibility, cost, improvement = await asyncio.gather(
        _tracked(store, review_id, "duplicate", lambda: ra.run_duplicate(idea, store, hits=hits)),
        _tracked(store, review_id, "evaluation", lambda: ra.run_evaluation(idea)),
        _tracked(store, review_id, "feasibility", lambda: ra.run_feasibility(idea, neighbours)),
        _tracked(store, review_id, "cost", lambda: ra.run_cost(idea)),
        _tracked(store, review_id, "improvement", lambda: ra.run_improvement(idea, neighbours)),
    )

    upstream = (duplicate, evaluation, feasibility, cost, improvement)
    if all(r is not None for r in upstream):
        await _tracked(
            store,
            review_id,
            "priority",
            lambda: ra.run_priority(idea, duplicate, evaluation, feasibility, cost, improvement),
        )
    else:
        await store.update_agent_run(
            review_id,
            AgentRun(agent="priority", status="failed", error="Skipped: an upstream agent failed.", finished_at=utcnow()),
        )

    final = await store.get_review(review_id)
    ok = all(run.status == "completed" for run in final.agents.values() if run.status != "queued")
    await store.update_review(review_id, status="completed" if ok else "failed", finished_at=utcnow())
    return await store.get_review(review_id)
