import json
from functools import lru_cache

from idealoop_ai.config import get_settings
from idealoop_ai.store.base import Store


@lru_cache
def get_store() -> Store:
    backend = get_settings().store_backend
    if backend == "memory":
        from idealoop_ai.store.memory import MemoryStore

        return MemoryStore()
    if backend == "postgres":
        from idealoop_ai.store.postgres import PostgresStore

        return PostgresStore(get_settings().database_url)
    raise ValueError(f"Unknown STORE_BACKEND={backend!r}; use 'memory' or 'postgres'.")


async def seed_sample_ideas(store: Store) -> int:
    """Load the organiser's sample ideas (with embeddings) if the store is empty. Memory store only."""
    from idealoop_ai.embeddings import embed, idea_text
    from idealoop_ai.models import Idea

    if not store.ideas_writable or await store.list_ideas():
        return 0
    raw = json.loads(get_settings().sample_data_path.read_text(encoding="utf-8"))
    # The sample data has no submitters; give each a demo user per department (e.g. "demo-dba"
    # owns IDEA-004 and IDEA-007) so the submitter assistant can be tried out.
    ideas = [Idea(**item, submitted_by=f"demo-{item['department'].lower()}") for item in raw]
    vectors = await embed([idea_text(i) for i in ideas])
    for idea, vector in zip(ideas, vectors):
        await store.upsert_idea(idea)
        await store.save_embedding(idea.id, vector)
    return len(ideas)
