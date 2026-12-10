"""Local text embeddings via fastembed (ONNX, no torch, no API key).

Everything else calls `embed()` / `embed_idea()`, so the model can be swapped from config.
BAAI/bge-small-en-v1.5 -> 384 dimensions. Vectors are normalised, so cosine similarity is a dot product.
"""

import asyncio
from functools import lru_cache

import numpy as np

from idealoop_ai.config import get_settings
from idealoop_ai.models import IdeaInput


@lru_cache
def _model():
    from fastembed import TextEmbedding

    return TextEmbedding(model_name=get_settings().embedding_model)


def idea_text(idea: IdeaInput) -> str:
    """The idea as written (title, description, impact), without answers: what overlap detection compares."""
    parts = [idea.title.strip(), idea.description.strip()]
    if idea.expected_impact:
        parts.append(f"Expected impact: {idea.expected_impact.strip()}")
    return ". ".join(p.rstrip(".") for p in parts if p) + "."


def _embed_sync(texts: list[str]) -> list[list[float]]:
    vectors = list(_model().embed(texts))
    # Normalise so cosine similarity is a plain dot product (pgvector `<#>` / `<=>` friendly).
    return [(v / (np.linalg.norm(v) or 1.0)).astype(float).tolist() for v in vectors]


async def embed(texts: list[str]) -> list[list[float]]:
    return await asyncio.to_thread(_embed_sync, texts)


async def embed_idea(idea: IdeaInput) -> list[float]:
    return (await embed([idea_text(idea)]))[0]


def cosine(a: list[float], b: list[float]) -> float:
    return float(np.dot(np.asarray(a), np.asarray(b)))


def warm_up() -> None:
    """Load the model once at startup (the first load downloads it, ~70 MB)."""
    _embed_sync(["warm up"])
