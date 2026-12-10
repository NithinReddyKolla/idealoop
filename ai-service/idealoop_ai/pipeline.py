"""Review orchestration (C1-C8).

    Triage ──► vague (completeness = low)? ──► stop: status needs_clarification (C2), one model call in total
          └──► otherwise, in parallel: Assess (C3) + Improve (C4) + Overlap (C5)
    Priority (score + recommendation) is deferred (C6): it runs when the idea moves to Under Review or a
    reviewer opens it, via start_priority().

What starts a review (C7) is decided by the app: submit, Adjust & reshare and a reviewer's Re-run start a
`full` review; the author's "Update my review" starts an `update` review, which re-uses the previous overlap
result when the idea text did not change. Saving an answer or a draft starts nothing.

Each agent's result is written the moment it finishes (with its legacy mirrors: assess -> evaluation,
feasibility, cost; improve -> improvement; overlap -> duplicate), so the UI can fill in cards one by one.
"""

import asyncio
import hashlib
import logging
import uuid
from typing import Any, Awaitable, Callable, Optional, TypeVar

from pydantic import BaseModel

from idealoop_ai.agents import assess as asx
from idealoop_ai.agents import review_agents as ra
from idealoop_ai.agents.llm import active_model
from idealoop_ai.agents.triage import TriageResult, run_triage
from idealoop_ai.embeddings import idea_text
from idealoop_ai.events import notify_app
from idealoop_ai.llm import router
from idealoop_ai.llm.runner import current_sensitive, current_usage
from idealoop_ai.models import (
    ASSESS_CRITERIA,
    MIRRORS,
    REVIEW_AGENTS,
    AgentRun,
    CostEstimate,
    DuplicateResult,
    EvaluationResult,
    FeasibilityResult,
    Idea,
    ImprovementResult,
    Review,
    utcnow,
)
from idealoop_ai.overlap import get_index, index_idea, run_overlap, text_hash
from idealoop_ai.prompts import version_of
from idealoop_ai.store.base import Store

log = logging.getLogger("idealoop.pipeline")
T = TypeVar("T", bound=BaseModel)

# What a review's result depends on (A4). Priority is deferred and not part of the review's input.
PIPELINE_AGENTS = ("triage", "assess", "improve", "overlap")
DONE = ("completed", "needs_clarification")
# A review still "running" after this long is treated as dead (its process stopped) and is not reused.
STALE_S = 15 * 60


def answers_text(idea: Idea) -> str:
    return "\n".join(f"{a.question_id or ''}|{a.question}|{a.answer}" for a in idea.answers)


def review_key(idea: Idea) -> str:
    """Cache key of a review (A4): idea text + answers, the models routed to each agent, prompt versions."""
    routes = "|".join(router.route(a).signature() for a in PIPELINE_AGENTS)
    versions = "|".join(f"{a}:{version_of(a)}" for a in PIPELINE_AGENTS)
    return hashlib.sha256(f"{idea_text(idea)}\n{answers_text(idea)}\n{routes}\n{versions}".encode("utf-8")).hexdigest()


def answers_seen(idea: Idea) -> dict[str, str]:
    """Answers this review reads, by question id (or question text for answers given before C8)."""
    return {a.question_id or a.question: a.answer for a in idea.answers}


async def create_review(store: Store, idea_id: str, input_hash: Optional[str] = None, kind: str = "full",
                        meta: Optional[dict[str, Any]] = None) -> Review:
    review = Review(
        id=f"rev_{uuid.uuid4().hex[:12]}",
        idea_id=idea_id,
        agents={name: AgentRun(agent=name) for name in REVIEW_AGENTS},
        model=active_model(),
        input_hash=input_hash,
        kind=kind,
        meta=meta or {},
    )
    return await store.create_review(review)


async def _write(store: Store, review_id: str, runs: list[AgentRun]) -> None:
    await store.update_agent_runs(review_id, runs)


def _runs(name: str, status: str, **fields: Any) -> list[AgentRun]:
    """The agent's run plus its legacy mirrors, all with the same status."""
    return [AgentRun(agent=n, status=status, **fields) for n in (name, *MIRRORS.get(name, ()))]


async def _tracked(
    store: Store,
    review_id: str,
    name: str,
    fn: Callable[[], Awaitable[T]],
    mirror: Optional[Callable[[T], dict[str, BaseModel]]] = None,
) -> Optional[T]:
    started = utcnow()
    await _write(store, review_id, _runs(name, "running", started_at=started))
    usage: list[dict] = []
    token = current_usage.set(usage)  # the runner appends one entry per model call (A3)
    try:
        result = await fn()
    except Exception as exc:  # one failing agent must not sink the others
        log.exception("Agent %s failed for review %s", name, review_id)
        runs = _runs(name, "failed", started_at=started, finished_at=utcnow(), error=f"{type(exc).__name__}: {exc}")
        runs[0].usage = usage
        await _write(store, review_id, runs)
        return None
    finally:
        current_usage.reset(token)
    done = utcnow()
    runs = [AgentRun(agent=name, status="completed", result=result.model_dump(mode="json"),
                     started_at=started, finished_at=done, usage=usage)]
    for legacy, value in (mirror(result) if mirror else {}).items():
        runs.append(AgentRun(agent=legacy, status="completed", result=value.model_dump(mode="json"),
                             started_at=started, finished_at=done))
    await _write(store, review_id, runs)
    return result


async def _skip(store: Store, review_id: str, names: tuple[str, ...], reason: str) -> None:
    await _write(store, review_id, [r for n in names for r in _runs(n, "skipped", error=reason, finished_at=utcnow())])


# --------------------------------------------------------------------------- scores and changes (C8)

def scores_of(review: Optional[Review]) -> dict[str, int]:
    """Per-criterion scores of a review: the six Assess criteria, or only clarity when it stopped early."""
    if review is None:
        return {}
    run = review.agents.get("assess")
    if run and run.status == "completed" and run.result:
        return {c: int(run.result[c]["score"]) for c in ASSESS_CRITERIA if c in run.result}
    tri = review.agents.get("triage")
    if review.status == "needs_clarification" and tri and tri.result:
        return {"clarity": int(tri.result.get("clarity_score", 0))}
    out: dict[str, int] = {}  # reviews from before Phase C
    legacy = {"evaluation": ("business_impact", "strategic_alignment", "innovation", "clarity"),
              "feasibility": ("feasibility",), "cost": ("cost_effort",)}
    for agent, fields in legacy.items():
        r = review.agents.get(agent)
        if r and r.status == "completed" and r.result:
            for f in fields:
                if f in r.result:
                    out["cost_effectiveness" if f == "cost_effort" else f] = int(r.result[f]["score"])
    return out


def score_changes(before: dict[str, int], after: dict[str, int]) -> dict[str, list[int]]:
    return {c: [before[c], after[c]] for c in after if c in before}


# --------------------------------------------------------------------------- start / run

_background: set[asyncio.Task] = set()


def _launch(coro) -> None:
    task = asyncio.create_task(coro)
    _background.add(task)  # keep a reference so the task is not garbage-collected mid-run
    task.add_done_callback(_background.discard)


async def start_review(store: Store, idea_id: str, *, kind: str = "full", force: bool = False) -> tuple[Review, bool]:
    """Start a review in the background, unless nothing changed since the latest one (A4). Returns (review, reused)."""
    idea = await store.get_idea(idea_id)
    key = review_key(idea) if idea else None
    recent = await store.recent_reviews(idea_id, 10)
    if key and not force and recent:
        latest = recent[0]
        in_flight = latest.status in ("queued", "running") and (utcnow() - latest.created_at).total_seconds() < STALE_S
        same_kind = latest.kind == kind or (latest.kind != "check" and kind != "check")
        if latest.input_hash == key and same_kind and (latest.status in DONE or in_flight):
            return latest, True
    previous = next((r for r in recent if r.status in DONE and r.kind != "check"), None)
    meta = {
        "previous_review_id": previous.id if previous else None,
        "text_hash": text_hash(idea) if idea else None,
        "answers_seen": answers_seen(idea) if idea else {},
    }
    review = await create_review(store, idea_id, input_hash=key, kind=kind, meta=meta)
    _launch(execute_review(store, review.id))
    return review, False


async def execute_review(store: Store, review_id: str) -> Review:
    review = await store.get_review(review_id)
    if review is None:
        raise ValueError(f"Unknown review {review_id}")
    idea = await store.get_idea(review.idea_id)
    if idea is None:
        await store.update_review(review_id, status="failed", finished_at=utcnow())
        raise ValueError(f"Unknown idea {review.idea_id}")
    previous = await store.get_review(review.meta["previous_review_id"]) if review.meta.get("previous_review_id") else None

    await store.update_review(review_id, status="running")

    # 1. Triage: structure, tags (written by the app via a callback), completeness, questions.
    tri: Optional[TriageResult] = await _tracked(store, review_id, "triage", lambda: run_triage(idea))
    if tri is not None:
        await notify_app("triage_completed", {
            "review_id": review_id,
            "idea_id": idea.id,
            "tags": tri.tags,
            "proposed_tag": tri.proposed_tag.model_dump() if tri.proposed_tag else None,
            "suggested_title": tri.suggested_title,
        })
        if tri.sensitive:
            current_sensitive.set(True)  # A5: the remaining agents use the profile's sensitive (local) model

    # 2. Embed whole text + problem + solution, and update the in-memory overlap index.
    me = await index_idea(store, idea, tri)

    # D1 "Check my idea" on a draft: Triage only (tags, what is missing, questions for the conversation).
    if review.kind == "check":
        await _skip(store, review_id, ("assess", "improve", "overlap", "priority"), "Check only: the full review runs on submit.")
        status = "needs_clarification" if tri is not None and tri.completeness == "low" else ("completed" if tri else "failed")
    # 3. Vague idea: stop here (C2).
    elif tri is not None and tri.completeness == "low":
        await _skip(store, review_id, ("assess", "improve", "overlap", "priority"), "Waiting for the author's answers.")
        status = "needs_clarification"
    else:
        neighbours = [e for e, _ in get_index().live(me.text_vec, 5, exclude=(idea.id,))]
        reuse_overlap = (
            review.kind == "update" and previous is not None
            and previous.meta.get("text_hash") == review.meta.get("text_hash")
            and previous.agents.get("overlap") is not None and previous.agents["overlap"].status == "completed"
        )

        async def overlap_step():
            if reuse_overlap:  # C7: "Update my review" re-checks overlap only when the idea text changed
                old = previous.agents["overlap"]
                await _write(store, review_id, [
                    AgentRun(agent=n, status="completed", result=old.result, started_at=old.started_at,
                             finished_at=old.finished_at, error="Reused: the idea text did not change.")
                    for n in ("overlap", "duplicate")
                ])
                return DuplicateResult.model_validate(old.result)
            return await _tracked(store, review_id, "overlap", lambda: run_overlap(store, me),
                                  lambda r: {"duplicate": r})

        await asyncio.gather(
            _tracked(store, review_id, "assess", lambda: asx.run_assess(idea, tri, neighbours),
                     lambda a: {"evaluation": asx.to_evaluation(a), "feasibility": asx.to_feasibility(a),
                                "cost": asx.to_cost(a, tri)}),
            _tracked(store, review_id, "improve", lambda: asx.run_improve(idea, tri, neighbours),
                     lambda i: {"improvement": asx.to_improvement(i, tri)}),
            overlap_step(),
        )
        status = None  # decided below

    final = await store.get_review(review_id)
    if status is None:
        ok = all(final.agents[n].status == "completed" for n in PIPELINE_AGENTS if n in final.agents)
        status = "completed" if ok else "failed"
    meta = dict(final.meta)
    final.status = status
    meta["score_changes"] = score_changes(scores_of(previous), scores_of(final))
    await store.update_review(review_id, status=status, finished_at=utcnow(), meta=meta)
    return await store.get_review(review_id)


# --------------------------------------------------------------------------- deferred priority (C6)

_priority_running: set[str] = set()


def _result(review: Review, name: str, model: type[T]) -> Optional[T]:
    run = review.agents.get(name)
    return model.model_validate(run.result) if run and run.status == "completed" and run.result else None


async def start_priority(store: Store, idea_id: str) -> Optional[str]:
    """Run the priority step on the latest completed review if it has none yet. Returns the priority status,
    or None when there is nothing to prioritise (no review, still running, or stopped early)."""
    review = await store.latest_review(idea_id)
    if review is None or review.status != "completed":
        return None
    run = review.agents.get("priority")
    if run and run.status in ("running", "completed"):
        return run.status
    if review.id in _priority_running:
        return "running"
    idea = await store.get_idea(idea_id)
    parts = (
        _result(review, "duplicate", DuplicateResult), _result(review, "evaluation", EvaluationResult),
        _result(review, "feasibility", FeasibilityResult), _result(review, "cost", CostEstimate),
        _result(review, "improvement", ImprovementResult),
    )
    if idea is None or any(p is None for p in parts):
        return None
    sensitive = "compliance-privacy" in ((review.agents.get("triage") or AgentRun(agent="t")).result or {}).get("tags", {}).get("priority", [])
    _priority_running.add(review.id)
    await store.update_agent_run(review.id, AgentRun(agent="priority", status="running", started_at=utcnow()))

    async def go():
        try:
            if sensitive:
                current_sensitive.set(True)
            await _tracked(store, review.id, "priority", lambda: ra.run_priority(idea, *parts))
        finally:
            _priority_running.discard(review.id)

    _launch(go())
    return "running"
