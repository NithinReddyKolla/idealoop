"""Test setup: in-memory store, no seed data, no real model calls (runner._invoke is replaced per test)."""

import os
import sys
import typing
from pathlib import Path

import pytest

SERVICE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE_DIR))

# Real env vars beat ai-service/.env, so tests never touch Supabase or a paid model.
os.environ["STORE_BACKEND"] = "memory"
os.environ["SEED_SAMPLE_DATA"] = "false"
os.environ["AI_PROFILE"] = "cloud"
os.environ.setdefault("OPENAI_API_KEY", "test-key")

from pydantic import BaseModel  # noqa: E402

from idealoop_ai.config import get_settings  # noqa: E402
from idealoop_ai.llm import router, runner  # noqa: E402


def fake_instance(schema: type[BaseModel]) -> BaseModel:
    """A valid instance of any agent output schema, built from its field types."""

    def value(tp):
        origin = typing.get_origin(tp)
        args = typing.get_args(tp)
        if origin is typing.Literal:
            return args[0]
        if origin in (list, typing.List):
            return []
        if origin is dict:
            return {}
        if origin is typing.Union:
            return value(next(a for a in args if a is not type(None)))
        if isinstance(tp, type) and issubclass(tp, BaseModel):
            return build(tp)
        return {str: "x", int: 5, float: 1.0, bool: False}.get(tp, "x")

    def build(model: type[BaseModel]) -> BaseModel:
        return model(**{name: value(f.annotation) for name, f in model.model_fields.items()})

    return build(schema)


@pytest.fixture(autouse=True)
def _fresh_config(monkeypatch):
    """Each test starts from the cloud profile, with caches cleared."""
    monkeypatch.setenv("AI_PROFILE", "cloud")
    for name in list(os.environ):
        if name.startswith(("AI_MODEL_", "AI_FALLBACK_", "AI_REASONING_")):
            monkeypatch.delenv(name)
    get_settings.cache_clear()
    router.reload_config()
    runner._prices.cache_clear()
    from idealoop_ai import overlap

    monkeypatch.setattr(overlap, "_index", overlap.OverlapIndex())  # no index state shared between tests
    yield
    get_settings.cache_clear()
    router.reload_config()


class FakeModels:
    """Replaces runner._invoke. `script` maps provider -> list of behaviours: 'ok' | 'invalid' | 'timeout' | 'error'."""

    def __init__(self, script: dict[str, list[str]] | None = None, default: str = "ok", fields: dict | None = None):
        self.script = {k: list(v) for k, v in (script or {}).items()}
        self.default = default
        self.fields = fields or {}  # field values to set on any schema that has them (e.g. Triage's checks)
        self.calls: list[tuple[str, str]] = []  # (model key, prompt)

    async def __call__(self, spec, system, prompt, schema):
        import asyncio

        self.calls.append((spec.key, prompt))
        queue = self.script.get(spec.provider)
        behaviour = queue.pop(0) if queue else self.default
        if behaviour == "timeout":
            await asyncio.sleep(spec.timeout_s + 1)
        if behaviour == "error":
            raise ConnectionError(f"{spec.provider} is not reachable")
        content = "{not json"
        if behaviour != "invalid":
            content = fake_instance(schema)
            for name, val in self.fields.items():
                if name in type(content).model_fields:
                    setattr(content, name, val(schema) if callable(val) else val)
        return runner._Reply(content=content, input_tokens=1000, output_tokens=200, cached_tokens=800)


@pytest.fixture
def fake_models(monkeypatch):
    def install(script=None, default="ok", fields=None):
        fake = FakeModels(script, default, fields)
        monkeypatch.setattr(runner, "_invoke", fake)
        return fake

    return install
