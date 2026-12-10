"""In-process store for local development and demos before Supabase is wired in."""

import asyncio
from typing import Any, Optional

from idealoop_ai.embeddings import cosine
from idealoop_ai.models import AgentRun, Idea, Review, utcnow
from idealoop_ai.store.base import Store


class MemoryStore(Store):
    def __init__(self) -> None:
        self._ideas: dict[str, Idea] = {}
        self._vectors: dict[str, list[float]] = {}
        self._reviews: dict[str, Review] = {}
        self._artifacts: dict[tuple[str, str], dict[str, Any]] = {}
        self._pairs: dict[tuple[str, str, str, str], dict[str, Any]] = {}
        self._parts: dict[str, dict[str, Any]] = {}
        self._lock = asyncio.Lock()

    async def list_ideas(self) -> list[Idea]:
        return sorted(self._ideas.values(), key=lambda i: i.id)

    async def get_idea(self, idea_id: str) -> Optional[Idea]:
        return self._ideas.get(idea_id)

    async def upsert_idea(self, idea: Idea) -> Idea:
        idea.updated_at = utcnow()
        self._ideas[idea.id] = idea
        return idea

    async def save_embedding(self, idea_id: str, vector: list[float]) -> None:
        self._vectors[idea_id] = vector

    async def search_similar(
        self, vector: list[float], k: int, exclude_ids: tuple[str, ...] = ()
    ) -> list[tuple[Idea, float]]:
        scored = [
            (self._ideas[i], cosine(vector, v))
            for i, v in self._vectors.items()
            if i not in exclude_ids and i in self._ideas
        ]
        scored.sort(key=lambda pair: pair[1], reverse=True)
        return scored[:k]

    async def create_review(self, review: Review) -> Review:
        self._reviews[review.id] = review
        return review

    async def update_agent_run(self, review_id: str, run: AgentRun) -> None:
        async with self._lock:
            self._reviews[review_id].agents[run.agent] = run

    async def update_review(self, review_id: str, **fields: Any) -> None:
        async with self._lock:
            review = self._reviews[review_id]
            for key, value in fields.items():
                setattr(review, key, value)

    async def get_review(self, review_id: str) -> Optional[Review]:
        return self._reviews.get(review_id)

    async def latest_review(self, idea_id: str) -> Optional[Review]:
        reviews = [r for r in self._reviews.values() if r.idea_id == idea_id]
        return max(reviews, key=lambda r: r.created_at) if reviews else None

    async def recent_reviews(self, idea_id: str, limit: int = 5) -> list[Review]:
        reviews = sorted((r for r in self._reviews.values() if r.idea_id == idea_id), key=lambda r: r.created_at, reverse=True)
        return reviews[:limit]

    async def load_vectors(self) -> dict[str, dict[str, Any]]:
        return {k: dict(v) for k, v in self._parts.items()}

    async def save_vectors(self, idea_id: str, text_hash: str, text_vec: list[float],
                           parts: Optional[tuple[str, str, list[float], list[float]]] = None) -> None:
        self._vectors[idea_id] = text_vec
        from idealoop_ai.config import get_settings

        row = self._parts.setdefault(idea_id, {})
        row.update(text_hash=text_hash, model=get_settings().embedding_model, vector=text_vec)
        if parts:
            row.update(problem_text=parts[0], solution_text=parts[1], problem_vector=parts[2], solution_vector=parts[3])

    async def idea_tags(self) -> dict[str, dict[str, list[str]]]:
        out = {}
        for idea_id in self._ideas:
            latest = await self.latest_review(idea_id)
            tri = latest.agents.get("triage") if latest else None
            if tri and tri.result:
                out[idea_id] = tri.result.get("tags", {})
        return out

    async def get_pair(self, idea_id: str, other_id: str, idea_hash: str, other_hash: str) -> Optional[dict[str, Any]]:
        return self._pairs.get((idea_id, other_id, idea_hash, other_hash))

    async def save_pair(self, idea_id: str, other_id: str, idea_hash: str, other_hash: str, verdict: dict[str, Any]) -> None:
        self._pairs[(idea_id, other_id, idea_hash, other_hash)] = verdict

    async def save_artifact(self, idea_id: str, kind: str, payload: dict[str, Any]) -> None:
        self._artifacts[(idea_id, kind)] = payload

    async def get_artifact(self, idea_id: str, kind: str) -> Optional[dict[str, Any]]:
        return self._artifacts.get((idea_id, kind))
