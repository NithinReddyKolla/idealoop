"""A4: an unchanged idea is not reviewed twice; judged overlap pairs are reused."""

import asyncio

import pytest

from idealoop_ai import pipeline
from idealoop_ai.models import Idea
from idealoop_ai.store.memory import MemoryStore


async def _wait(store, review_id):
    for _ in range(600):  # the first test also loads the embedding model
        r = await store.get_review(review_id)
        if r.status in ("completed", "failed", "needs_clarification"):
            return r
        await asyncio.sleep(0.05)
    raise AssertionError("review did not finish")


@pytest.mark.asyncio
async def test_second_identical_request_makes_no_model_calls(fake_models):
    store = MemoryStore()
    await store.upsert_idea(Idea(id="IDEA-100", title="Lock staging during tests", department="DevOps",
                                 description="Block deploys to staging while automated tests run.",
                                 expected_impact="Fewer broken test runs."))
    fake = fake_models()

    first, reused = await pipeline.start_review(store, "IDEA-100")
    assert not reused
    done = await _wait(store, first.id)
    assert done.status in ("completed", "needs_clarification"), {k: v.error for k, v in done.agents.items()}
    calls_after_first = len(fake.calls)
    assert calls_after_first > 0
    assert done.agents["triage"].usage  # A3: usage recorded

    second, reused = await pipeline.start_review(store, "IDEA-100")
    assert reused and second.id == first.id
    assert len(fake.calls) == calls_after_first  # zero LLM calls

    # Changing the idea makes the key differ again.
    idea = await store.get_idea("IDEA-100")
    await store.upsert_idea(idea.model_copy(update={"description": idea.description + " Also tear down idle envs."}))
    third, reused = await pipeline.start_review(store, "IDEA-100")
    assert not reused and third.id != first.id
    await _wait(store, third.id)


@pytest.mark.asyncio
async def test_force_runs_even_when_unchanged(fake_models):
    store = MemoryStore()
    await store.upsert_idea(Idea(id="IDEA-101", title="T", department="Dev", description="Some idea text here.", expected_impact=""))
    fake_models()
    first, _ = await pipeline.start_review(store, "IDEA-101")
    await _wait(store, first.id)
    again, reused = await pipeline.start_review(store, "IDEA-101", force=True)
    assert not reused and again.id != first.id
    await _wait(store, again.id)
