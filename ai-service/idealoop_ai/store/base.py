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

    @abstractmethod
    async def update_review(self, review_id: str, **fields: Any) -> None: ...

    @abstractmethod
    async def get_review(self, review_id: str) -> Optional[Review]: ...

    @abstractmethod
    async def latest_review(self, idea_id: str) -> Optional[Review]: ...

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
