"""Model router: every agent gets its model from here, by agent name (A1).

Resolution order for an agent's route:
  1. the active profile's entry for the agent (or its `default`), from conf/models.yaml (AI_PROFILE);
  2. env overrides AI_MODEL_<AGENT>, AI_FALLBACK_<AGENT> (provider/model or "none"), AI_REASONING_<AGENT>;
  3. for ideas Triage tagged sensitive, the profile's `sensitive` entry replaces the route (A5).
"""

import os
from dataclasses import dataclass, field, replace
from functools import lru_cache
from typing import Any, Optional

import yaml

from idealoop_ai.config import get_settings

PROVIDERS = ("openai", "ollama", "anthropic")

# Older agent names map onto the routed roles until Phase C replaces those agents.
ALIASES = {
    "duplicate": "overlap",
    "evaluation": "assess",
    "feasibility": "assess",
    "cost": "assess",
    "improvement": "improve",
    "assistant": "coach",
}

# What gpt-5 style reasoning efforts mean for Claude (which has no "minimal").
_CLAUDE_EFFORT = {"minimal": "low", "low": "low", "medium": "medium", "high": "high"}


@dataclass(frozen=True)
class ModelSpec:
    provider: str
    model: str
    reasoning: Optional[str] = None
    max_output_tokens: int = 4000
    timeout_s: float = 120.0

    @property
    def key(self) -> str:
        return f"{self.provider}/{self.model}"


@dataclass(frozen=True)
class Route:
    agent: str
    primary: ModelSpec
    fallback: Optional[ModelSpec] = None
    sensitive: bool = False
    notes: tuple[str, ...] = field(default_factory=tuple)

    def signature(self) -> str:
        """Stable text describing the models in use (part of the review cache key, A4)."""
        fb = self.fallback.key if self.fallback else "none"
        return f"{self.agent}={self.primary.key}:{self.primary.reasoning or '-'}>{fb}"


def _parse_model(text: str) -> tuple[str, str]:
    provider, _, model = text.strip().partition("/")
    if provider not in PROVIDERS or not model:
        raise ValueError(f"Model must be provider/model with provider in {PROVIDERS}; got {text!r}")
    return provider, model


@lru_cache
def _config() -> dict[str, Any]:
    path = get_settings().models_file
    return yaml.safe_load(path.read_text(encoding="utf-8")) if path.is_file() else {}


def reload_config() -> None:
    """Forget the cached YAML (tests; or after editing models.yaml)."""
    _config.cache_clear()


def profile_name() -> str:
    return os.getenv("AI_PROFILE", get_settings().ai_profile).strip().lower()


def _profile() -> dict[str, Any]:
    cfg = _config()
    profiles = cfg.get("profiles", {})
    name = profile_name()
    if name not in profiles:
        raise ValueError(f"AI_PROFILE={name!r} is not in models.yaml (have: {', '.join(profiles) or 'none'})")
    return profiles[name]


def _spec(model_text: str, reasoning: Optional[str], agent: str) -> ModelSpec:
    cfg = _config()
    defaults = cfg.get("defaults", {})
    provider, model = _parse_model(model_text)
    timeout = defaults.get("local_timeout_s" if provider == "ollama" else "timeout_s", 120)
    max_out = cfg.get("agents", {}).get(agent, {}).get("max_output_tokens", defaults.get("max_output_tokens", 4000))
    return ModelSpec(provider=provider, model=model, reasoning=reasoning, max_output_tokens=max_out, timeout_s=float(timeout))


def route(agent: str, *, sensitive: bool = False) -> Route:
    """The primary and fallback model for an agent under the active profile and overrides."""
    name = ALIASES.get(agent, agent)
    if not _config():  # no models.yaml: one model for everything, from the legacy settings
        s = get_settings()
        text = f"openai/{s.openai_model}" if s.llm_provider == "openai" else f"anthropic/{s.claude_model}"
        return Route(agent=name, primary=_spec(text, "low", name))

    profile = _profile()
    entry = dict(profile.get(name) or profile.get("default") or {})
    if not entry.get("model"):
        raise ValueError(f"Profile {profile_name()!r} has no model for agent {name!r} and no default")

    env = name.upper()
    model_text = os.getenv(f"AI_MODEL_{env}", entry["model"])
    reasoning = os.getenv(f"AI_REASONING_{env}", entry.get("reasoning"))
    fallback_text = os.getenv(f"AI_FALLBACK_{env}", entry.get("fallback"))
    notes: list[str] = []

    if sensitive and profile.get("sensitive"):
        sens = profile["sensitive"]
        model_text, reasoning = sens["model"], sens.get("reasoning")
        fallback_text = sens.get("fallback")
        notes.append("sensitive: routed to the profile's sensitive model")

    primary = _spec(model_text, reasoning, name)
    fallback = None
    if fallback_text and str(fallback_text).lower() != "none":
        fallback = _spec(str(fallback_text), entry.get("fallback_reasoning", reasoning), name)
        if fallback.key == primary.key:
            fallback = None
    return Route(agent=name, primary=primary, fallback=fallback, sensitive=sensitive, notes=tuple(notes))


def describe_profile() -> dict[str, Any]:
    """Routes for the main agents, e.g. for /health and the UI's "reviewed by" notice."""
    agents = ("triage", "overlap", "assess", "improve", "priority", "coach")
    out = {"profile": profile_name(), "agents": {}}
    for a in agents:
        r = route(a)
        out["agents"][a] = {"model": r.primary.key, "fallback": r.fallback.key if r.fallback else None}
    return out


def build_model(spec: ModelSpec, schema_dump: Optional[dict] = None):
    """The Agno model object for a spec. Imported lazily so unused providers need not be installed."""
    s = get_settings()
    if spec.provider == "openai":
        from agno.models.openai import OpenAIChat

        # gpt-5 family: reasoning effort, and never `temperature` (it is rejected).
        return OpenAIChat(
            id=spec.model,
            api_key=s.openai_api_key or None,
            reasoning_effort=spec.reasoning,
            max_completion_tokens=spec.max_output_tokens,
        )
    if spec.provider == "ollama":
        from agno.models.ollama import Ollama

        return Ollama(
            id=spec.model,
            host=s.ollama_base_url,
            # Explicit context size (Ollama's default silently truncates), deterministic output.
            options={"num_ctx": s.ollama_num_ctx, "temperature": 0, "num_predict": spec.max_output_tokens},
            # Thinking off for models that have it (qwen3); the JSON schema goes in `format` (set by Agno).
            request_params={"think": False},
        )
    if spec.provider == "anthropic":
        from agno.models.anthropic import Claude

        kwargs: dict[str, Any] = {
            "id": spec.model,
            "api_key": s.anthropic_api_key or None,
            "max_tokens": spec.max_output_tokens,
            "output_config": {"effort": _CLAUDE_EFFORT.get(spec.reasoning or "medium", "medium")},
            "cache_system_prompt": True,
        }
        if s.enable_refusal_fallback:
            kwargs["betas"] = ["server-side-fallback-2026-07-01"]
            kwargs["request_params"] = {"fallbacks": "default"}
        return Claude(**kwargs)
    raise ValueError(f"Unknown provider {spec.provider!r}")


def with_timeout(spec: ModelSpec, seconds: float) -> ModelSpec:
    return replace(spec, timeout_s=seconds)
