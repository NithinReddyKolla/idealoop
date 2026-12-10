"""Phase C pipeline: early stop (C2), legacy mirrors (C3/C4), deferred priority (C6), update reviews (C7),
score changes (C8). No real model calls: runner._invoke is faked."""

import asyncio

import pytest

from idealoop_ai import pipeline
from idealoop_ai.models import Idea, IdeaAnswer
from idealoop_ai.overlap import get_index
from idealoop_ai.store.memory import MemoryStore

CLEAR = {"has_clear_problem": True, "has_concrete_solution": True, "has_measurable_outcome": True}
VAGUE = {"has_clear_problem": False, "has_concrete_solution": False, "has_measurable_outcome": False}
LONG = ("QA engineers overwrite each other's staging deployments during regression runs, which wastes "
        "about six hours a week; a booking bot would reserve environments and release idle ones automatically.")


async def _wait(store, review_id):
    for _ in range(1500):
        r = await store.get_review(review_id)
        if r.status in ("completed", "failed", "needs_clarification"):
            return r
        await asyncio.sleep(0.02)
    raise AssertionError("review did not finish")


async def _idea(store, code="IDEA-200", description=LONG, **extra):
    idea = Idea(id=code, title="Staging booking bot", department="QA", description=description, expected_impact="", **extra)
    await store.upsert_idea(idea)
    return idea


def _agents_called(fake):
    return [prompt for _, prompt in fake.calls]


@pytest.mark.asyncio
async def test_vague_idea_stops_after_triage_with_one_call(fake_models):
    store = MemoryStore()
    await _idea(store, description="Use AI to write unit tests for old code.")
    fake = fake_models(fields=VAGUE)
    review, _ = await pipeline.start_review(store, "IDEA-200")
    done = await _wait(store, review.id)
    assert done.status == "needs_clarification"
    assert len(fake.calls) == 1  # Triage only
    for name in ("assess", "improve", "overlap", "priority", "evaluation", "feasibility", "cost", "improvement", "duplicate"):
        assert done.agents[name].status == "skipped", name
    assert done.agents["triage"].result["clarity_score"] <= 3


@pytest.mark.asyncio
async def test_clear_idea_runs_assess_improve_overlap_and_defers_priority(fake_models):
    store = MemoryStore()
    await _idea(store)
    fake = fake_models(fields=CLEAR)
    review, _ = await pipeline.start_review(store, "IDEA-200")
    done = await _wait(store, review.id)
    assert done.status == "completed", {k: (v.status, v.error) for k, v in done.agents.items()}
    # Triage + Assess + Improve; no overlap candidates -> no judge call.
    assert len(fake.calls) == 3
    for legacy in ("evaluation", "feasibility", "cost", "improvement", "duplicate"):
        assert done.agents[legacy].status == "completed" and done.agents[legacy].result, legacy
    assert set(done.agents["evaluation"].result) >= {"business_impact", "strategic_alignment", "innovation", "clarity"}
    assert "cost_effort" in done.agents["cost"].result
    assert done.agents["priority"].status == "queued"  # C6: not on submit

    status = await pipeline.start_priority(store, "IDEA-200")
    assert status == "running"
    for _ in range(100):
        run = (await store.get_review(review.id)).agents["priority"]
        if run.status == "completed":
            break
        await asyncio.sleep(0.02)
    assert run.status == "completed" and "priority_score" in run.result
    assert await pipeline.start_priority(store, "IDEA-200") == "completed"  # not run twice


@pytest.mark.asyncio
async def test_update_reuses_overlap_when_text_unchanged_and_reports_score_changes(fake_models):
    store = MemoryStore()
    idea = await _idea(store)
    await _idea(store, code="IDEA-201")  # identical text: an overlap candidate, so a judge call happens
    await get_index().load(store)  # what startup does
    fake = fake_models(fields={**CLEAR, "problem": LONG, "solution": LONG})
    first, _ = await pipeline.start_review(store, "IDEA-200")
    await _wait(store, first.id)
    assert len(fake.calls) == 4  # triage, assess, improve, overlap judge

    # An answer changes the review key but not the idea text.
    await store.upsert_idea(idea.model_copy(update={"answers": [IdeaAnswer(question_id="q_1", question="Baseline?", answer="6 h/week")]}))
    fake.calls.clear()
    second, reused = await pipeline.start_review(store, "IDEA-200", kind="update")
    assert not reused
    done = await _wait(store, second.id)
    assert len(fake.calls) == 3  # overlap re-used
    assert done.agents["overlap"].error.startswith("Reused")
    assert done.meta["previous_review_id"] == first.id
    assert done.meta["answers_seen"] == {"q_1": "6 h/week"}
    assert set(done.meta["score_changes"]) == {"business_impact", "strategic_alignment", "feasibility",
                                               "cost_effectiveness", "innovation", "clarity"}


@pytest.mark.asyncio
async def test_saving_answers_alone_starts_nothing_and_update_is_reused_when_nothing_new(fake_models):
    store = MemoryStore()
    await _idea(store)
    fake = fake_models(fields=CLEAR)
    first, _ = await pipeline.start_review(store, "IDEA-200", kind="update")
    await _wait(store, first.id)
    n = len(fake.calls)
    again, reused = await pipeline.start_review(store, "IDEA-200", kind="update")
    assert reused and again.id == first.id and len(fake.calls) == n


@pytest.mark.asyncio
async def test_answers_count_towards_the_vagueness_word_rule(fake_models):
    store = MemoryStore()
    await _idea(store, description="Use AI to write unit tests for old code.")  # 9 words: vague on its own
    fake_models(fields=CLEAR)
    first, _ = await pipeline.start_review(store, "IDEA-200")
    assert (await _wait(store, first.id)).status == "needs_clarification"
    q = (await store.get_review(first.id)).agents["triage"].result["questions"]
    assert q, "a stopped review always asks at least one question"
    idea = await store.get_idea("IDEA-200")
    answer = IdeaAnswer(question_id=q[0]["id"], question=q[0]["text"],
                        answer="Start with the billing module and raise coverage from 12% to 60% this quarter.")
    await store.upsert_idea(idea.model_copy(update={"answers": [answer]}))
    second, _ = await pipeline.start_review(store, "IDEA-200", kind="update")
    done = await _wait(store, second.id)
    assert done.status == "completed"
    assert done.meta["score_changes"]["clarity"][0] <= 3


@pytest.mark.asyncio
async def test_check_runs_triage_only_and_is_not_reused_by_the_real_review(fake_models):
    store = MemoryStore()
    await _idea(store, status="draft")
    fake = fake_models(fields=CLEAR)
    check, _ = await pipeline.start_review(store, "IDEA-200", kind="check")
    done = await _wait(store, check.id)
    assert done.status == "completed" and len(fake.calls) == 1  # Triage only
    assert done.agents["assess"].status == "skipped"
    full, reused = await pipeline.start_review(store, "IDEA-200", kind="full")  # same text: still a new review
    assert not reused and full.id != check.id
    finished = await _wait(store, full.id)
    assert finished.agents["assess"].status == "completed"
    assert finished.meta["previous_review_id"] is None  # a check is never the baseline for score changes
