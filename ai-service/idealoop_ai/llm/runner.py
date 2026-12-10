"""Every structured model call goes through run_structured() (A1, A3, A5).

- Masks personal data in the prompt (A5) and optionally logs the masked prompt.
- Calls the agent's primary model with a timeout; validates the reply with Pydantic.
- Invalid JSON -> one retry on the primary -> fallback model. Timeout or provider error -> fallback model.
- Records one usage entry per attempt (provider, model, tokens, latency, fallback, cost) into the
  usage list of the agent run in progress (a ContextVar set by the pipeline), so it lands in ai.reviews.
"""

import asyncio
import contextvars
import json
import logging
import time
from dataclasses import asdict, dataclass
from functools import lru_cache
from typing import Any, Optional, TypeVar

import yaml
from pydantic import BaseModel, ValidationError

from idealoop_ai.config import SERVICE_DIR, get_settings
from idealoop_ai.llm import router
from idealoop_ai.prompts import system_for, version_of
from idealoop_ai.safety import mask_pii

log = logging.getLogger("idealoop.llm")
T = TypeVar("T", bound=BaseModel)


class AgentError(RuntimeError):
    pass


@dataclass
class CallUsage:
    agent: str
    provider: str
    model: str
    prompt_version: str
    input_tokens: int = 0
    output_tokens: int = 0
    cached_tokens: int = 0
    latency_s: float = 0.0
    fallback: bool = False
    outcome: str = "ok"  # ok | invalid | timeout | error
    error: Optional[str] = None
    cost_inr: Optional[float] = None


# The usage list of the agent run in progress; the pipeline sets it per agent (asyncio tasks copy context).
current_usage: contextvars.ContextVar[Optional[list[dict]]] = contextvars.ContextVar("current_usage", default=None)
# Set by the pipeline once Triage tags an idea compliance-privacy (A5 sensitivity routing).
current_sensitive: contextvars.ContextVar[bool] = contextvars.ContextVar("current_sensitive", default=False)


# --------------------------------------------------------------------------- cost (A3)

@lru_cache
def _prices() -> dict[str, Any]:
    path = get_settings().prices_file
    if not path.is_file():
        return {}
    return yaml.safe_load(path.read_text(encoding="utf-8")) or {}


def estimate_cost_inr(model_key: str, input_tokens: int, cached_tokens: int, output_tokens: int) -> Optional[float]:
    prices = _prices()
    rate = prices.get("usd_to_inr")
    p = (prices.get("models") or {}).get(model_key)
    if not p or rate is None or any(p.get(k) is None for k in ("input", "cached_input", "output")):
        return None
    uncached = max(0, input_tokens - cached_tokens)
    usd = (uncached * p["input"] + cached_tokens * p["cached_input"] + output_tokens * p["output"]) / 1_000_000
    return round(usd * rate, 4)


# --------------------------------------------------------------------------- the model call

@dataclass
class _Reply:
    content: Any
    input_tokens: int = 0
    output_tokens: int = 0
    cached_tokens: int = 0
    error: Optional[str] = None


async def _invoke(spec: router.ModelSpec, system: str, prompt: str, schema: type[BaseModel]) -> _Reply:
    """One call to a model through Agno. Tests replace this function."""
    from agno.agent import Agent
    from agno.run.base import RunStatus

    agent = Agent(model=router.build_model(spec), system_message=system, output_schema=schema, telemetry=False)
    out = await agent.arun(prompt)
    m = out.metrics
    reply = _Reply(
        content=out.content,
        input_tokens=getattr(m, "input_tokens", 0) or 0,
        output_tokens=getattr(m, "output_tokens", 0) or 0,
        cached_tokens=getattr(m, "cache_read_tokens", 0) or 0,
    )
    if out.status == RunStatus.error:
        reply.error = str(out.content)[:300]
    return reply


def _parse(content: Any, schema: type[T]) -> T:
    if isinstance(content, schema):
        return content
    if isinstance(content, dict):
        return schema.model_validate(content)
    if isinstance(content, str):
        text = content.strip()
        if text.startswith("```"):  # some local models fence their JSON
            text = text.strip("`").removeprefix("json").strip()
        return schema.model_validate_json(text)
    raise ValueError(f"no structured output (got {type(content).__name__})")


def _log_prompt(agent: str, spec: router.ModelSpec, system: str, prompt: str) -> None:
    if not get_settings().log_prompts:
        return
    path = SERVICE_DIR / "output" / "prompts.log"
    path.parent.mkdir(exist_ok=True)
    with path.open("a", encoding="utf-8") as f:
        f.write(json.dumps({"agent": agent, "model": spec.key, "system": system, "prompt": prompt}) + "\n")


async def _attempt(agent: str, spec: router.ModelSpec, system: str, prompt: str, schema: type[T], fallback: bool):
    usage = CallUsage(agent=agent, provider=spec.provider, model=spec.model, prompt_version=version_of(agent), fallback=fallback)
    _log_prompt(agent, spec, system, prompt)
    start = time.perf_counter()
    result: Optional[T] = None
    try:
        reply = await asyncio.wait_for(_invoke(spec, system, prompt, schema), timeout=spec.timeout_s)
        usage.input_tokens, usage.output_tokens, usage.cached_tokens = reply.input_tokens, reply.output_tokens, reply.cached_tokens
        if reply.error:
            usage.outcome, usage.error = "error", reply.error
        else:
            try:
                result = _parse(reply.content, schema)
            except (ValidationError, ValueError) as exc:
                usage.outcome, usage.error = "invalid", str(exc)[:300]
    except asyncio.TimeoutError:
        usage.outcome, usage.error = "timeout", f"no reply within {spec.timeout_s:.0f}s"
    except Exception as exc:  # provider down, bad key, network...
        usage.outcome, usage.error = "error", f"{type(exc).__name__}: {exc}"[:300]
    usage.latency_s = round(time.perf_counter() - start, 2)
    usage.cost_inr = estimate_cost_inr(spec.key, usage.input_tokens, usage.cached_tokens, usage.output_tokens)
    sink = current_usage.get()
    if sink is not None:
        sink.append(asdict(usage))
    if usage.outcome != "ok":
        log.warning("%s on %s: %s (%s)", agent, spec.key, usage.outcome, usage.error)
    return result, usage


async def run_structured(
    agent: str, instructions: str, prompt: str, schema: type[T], reasoning: Optional[str] = None
) -> T:
    """Run `agent` and return a validated `schema` instance, using the fallback model when needed.
    `reasoning` overrides the primary model's reasoning effort for this call (e.g. a second opinion)."""
    route = router.route(agent, sensitive=current_sensitive.get())
    if reasoning and route.primary.provider != "ollama":
        from dataclasses import replace

        route = replace(route, primary=replace(route.primary, reasoning=reasoning))
    system = system_for(instructions)
    masked = mask_pii(prompt)

    result, usage = await _attempt(agent, route.primary, system, masked, schema, fallback=False)
    if result is None and usage.outcome == "invalid":
        result, usage = await _attempt(agent, route.primary, system, masked, schema, fallback=False)
    if result is None and route.fallback is not None:
        result, usage = await _attempt(agent, route.fallback, system, masked, schema, fallback=True)
    if result is None:
        raise AgentError(f"{agent} failed on {usage.provider}/{usage.model}: {usage.outcome}: {usage.error}")
    return result


def summarise_usage(entries: list[dict]) -> dict[str, Any]:
    """Totals across usage entries: calls, tokens, cost (None if any call's price is unknown), latency."""
    costs = [e.get("cost_inr") for e in entries]
    return {
        "calls": len(entries),
        "input_tokens": sum(e.get("input_tokens", 0) for e in entries),
        "output_tokens": sum(e.get("output_tokens", 0) for e in entries),
        "cached_tokens": sum(e.get("cached_tokens", 0) for e in entries),
        "cost_inr": round(sum(costs), 4) if entries and all(c is not None for c in costs) else None,
        "latency_s": round(sum(e.get("latency_s", 0.0) for e in entries), 2),
        "fallbacks": sum(1 for e in entries if e.get("fallback")),
        "failures": sum(1 for e in entries if e.get("outcome") != "ok"),
        "models": sorted({f"{e['provider']}/{e['model']}" for e in entries}),
    }


def chat_models(agent: str = "coach") -> list[tuple[router.ModelSpec, bool]]:
    """[(spec, is_fallback)] for a chat agent, primary first."""
    r = router.route(agent, sensitive=current_sensitive.get())
    return [(r.primary, False)] + ([(r.fallback, True)] if r.fallback else [])

