"""Storage interface. The pipeline and agents only talk to this.

`MemoryStore` implements it now. A `SupabaseStore` will implement the same methods once the team's
schema is final; the per-agent `update_agent_run` writes are what the frontend will watch via
Supabase Realtime.
"""

from abc import ABC, abstractmethod
from typing import Any, Optional

from idealoop_ai.models import AgentRun, Idea, Review


class Store(ABC):
    # False when ideas live in another system (the app's database): edits then come back as drafts
    # for the user to apply through the app, instead of being written here.
    ideas_writable: bool = True

    async def init(self) -> None:
        """Create whatever the store needs (tables, connections). Called once at startup."""

    async def close(self) -> None:
        """Release resources at shutdown."""

    async def list_tags(self) -> Optional[list[dict[str, Any]]]:
        """Active tags (slug, label, facet), or None to use the YAML file."""
        return None

    async def get_delivery(self, idea_id: str) -> Optional[dict[str, Any]]:
        """Implementation details tracked by the app (owner, milestones, planned vs actual metrics), if any."""
        return None

    # --- ideas (owned by the team's backend; the AI service mostly reads) ---
    @abstractmethod
    async def list_ideas(self) -> list[Idea]: ...

    @abstractmethod
    async def get_idea(self, idea_id: str) -> Optional[Idea]: ...

    @abstractmethod
    async def upsert_idea(self, idea: Idea) -> Idea: ...

    # --- embeddings ---
    @abstractmethod
    async def save_embedding(self, idea_id: str, vector: list[float]) -> None: ...

    @abstractmethod
    async def search_similar(
        self, vector: list[float], k: int, exclude_ids: tuple[str, ...] = ()
    ) -> list[tuple[Idea, float]]:
        """Return up to k (idea, cosine similarity) pairs, most similar first."""

    # --- reviews ---
    @abstractmethod
    async def create_review(self, review: Review) -> Review: ...

    @abstractmethod
    async def update_agent_run(self, review_id: str, run: AgentRun) -> None: ...

    async def update_agent_runs(self, review_id: str, runs: list[AgentRun]) -> None:
        """Write several runs at once (an agent and its legacy mirrors)."""
        for run in runs:
            await self.update_agent_run(review_id, run)

    @abstractmethod
    async def update_review(self, review_id: str, **fields: Any) -> None: ...

    @abstractmethod
    async def get_review(self, review_id: str) -> Optional[Review]: ...

    @abstractmethod
    async def latest_review(self, idea_id: str) -> Optional[Review]: ...

    async def fail_interrupted(self) -> int:
        """At startup: reviews still queued/running were cut off by a restart. Mark them failed; returns how many."""
        return 0

    async def recent_reviews(self, idea_id: str, limit: int = 5) -> list[Review]:
        """Newest first."""
        latest = await self.latest_review(idea_id)
        return [latest] if latest else []

    async def settled_reviews(self) -> dict[str, Review]:
        """R2: per idea, the newest review that has finished (completed or needs_clarification), drafts' checks
        excluded. A re-run in progress keeps showing the previous score until it finishes."""
        out: dict[str, Review] = {}
        for idea in await self.list_ideas():
            for r in await self.recent_reviews(idea.id, limit=10):
                if r.kind != "check" and r.status in ("completed", "needs_clarification"):
                    out[idea.id] = r
                    break
        return out

    # --- overlap vectors (C5): whole text + Triage's problem and solution, per idea ---
    async def load_vectors(self) -> dict[str, dict[str, Any]]:
        """idea_code -> {text_hash, model, vector, problem_text, solution_text, problem_vector, solution_vector}."""
        return {}

    async def save_vectors(self, idea_id: str, text_hash: str, text_vec: list[float],
                           parts: Optional[tuple[str, str, list[float], list[float]]] = None) -> None:
        """Save the whole-text vector and, when given, (problem_text, solution_text, problem_vec, solution_vec)."""
        await self.save_embedding(idea_id, text_vec)

    async def idea_tags(self) -> dict[str, dict[str, list[str]]]:
        """idea_code -> facet -> tag slugs (what people see, after their edits)."""
        return {}

    # --- overlap verdict cache (A4): one judged pair, valid while both ideas' text is unchanged ---
    async def get_pair(self, idea_id: str, other_id: str, idea_hash: str, other_hash: str) -> Optional[dict[str, Any]]:
        return None

    async def save_pair(self, idea_id: str, other_id: str, idea_hash: str, other_hash: str, verdict: dict[str, Any]) -> None:
        return None

    # --- generated artefacts (execution plans, merges, committee summaries) ---
    @abstractmethod
    async def save_artifact(self, idea_id: str, kind: str, payload: dict[str, Any]) -> None: ...

    @abstractmethod
    async def get_artifact(self, idea_id: str, kind: str) -> Optional[dict[str, Any]]: ...
