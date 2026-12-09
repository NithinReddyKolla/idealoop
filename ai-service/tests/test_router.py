"""A1: model router and fallback."""

import pytest
from pydantic import BaseModel

from idealoop_ai.llm import router, runner


class Out(BaseModel):
    verdict: str
    score: int


def test_profile_switch_changes_models_without_code(monkeypatch):
    assert router.route("triage").primary.key == "openai/gpt-5-mini"
    monkeypatch.setenv("AI_PROFILE", "hybrid")
    r = router.route("triage")
    assert r.primary.key == "ollama/qwen3:4b"
    assert r.fallback and r.fallback.key == "openai/gpt-5-mini"
    monkeypatch.setenv("AI_PROFILE", "local")
    assert router.route("assess").primary.key == "ollama/qwen3:4b"
    assert router.route("assess").fallback is None


def test_env_overrides_per_agent(monkeypatch):
    monkeypatch.setenv("AI_MODEL_ASSESS", "anthropic/claude-opus-5-5")
    monkeypatch.setenv("AI_REASONING_ASSESS", "high")
    monkeypatch.setenv("AI_FALLBACK_ASSESS", "openai/gpt-5-mini")
    r = router.route("assess")
    assert r.primary.key == "anthropic/claude-opus-5-5" and r.primary.reasoning == "high"
    assert r.fallback.key == "openai/gpt-5-mini"
    monkeypatch.setenv("AI_FALLBACK_ASSESS", "none")
    assert router.route("assess").fallback is None


def test_unknown_agent_uses_default_and_legacy_names_alias():
    assert router.route("merge").primary.key == "openai/gpt-5-mini"
    assert router.route("evaluation").agent == "assess"
    assert router.route("duplicate").agent == "overlap"


def test_sensitive_ideas_route_to_local_without_cloud_fallback(monkeypatch):
    monkeypatch.setenv("AI_PROFILE", "hybrid")
    r = router.route("assess", sensitive=True)
    assert r.primary.key == "ollama/qwen3:4b"
    assert r.fallback is None


def test_bad_profile_or_model_is_a_clear_error(monkeypatch):
    monkeypatch.setenv("AI_PROFILE", "nope")
    with pytest.raises(ValueError, match="AI_PROFILE"):
        router.route("triage")
    monkeypatch.setenv("AI_PROFILE", "cloud")
    monkeypatch.setenv("AI_MODEL_TRIAGE", "gpt-5-mini")
    with pytest.raises(ValueError, match="provider/model"):
        router.route("triage")


def test_ollama_model_settings():
    spec = router.ModelSpec(provider="ollama", model="qwen3:4b", max_output_tokens=1500)
    m = router.build_model(spec)
    assert m.options["num_ctx"] == 8192 and m.options["temperature"] == 0
    assert m.request_params == {"think": False}


def test_openai_gpt5_gets_reasoning_and_no_temperature():
    m = router.build_model(router.ModelSpec(provider="openai", model="gpt-5-mini", reasoning="minimal"))
    assert m.reasoning_effort == "minimal"
    assert m.temperature is None


# ------------------------------------------------------------------ fallback

async def _run(usage_sink):
    token = runner.current_usage.set(usage_sink)
    try:
        return await runner.run_structured("triage", "Judge it.", "<idea_data>x</idea_data>", Out)
    finally:
        runner.current_usage.reset(token)


@pytest.mark.asyncio
async def test_invalid_json_retries_once_then_falls_back(monkeypatch, fake_models):
    monkeypatch.setenv("AI_PROFILE", "hybrid")
    fake = fake_models({"ollama": ["invalid", "invalid"]})
    usage: list[dict] = []
    out = await _run(usage)
    assert isinstance(out, Out)
    assert [c[0] for c in fake.calls] == ["ollama/qwen3:4b", "ollama/qwen3:4b", "openai/gpt-5-mini"]
    assert [u["outcome"] for u in usage] == ["invalid", "invalid", "ok"]
    assert usage[-1]["fallback"] is True


@pytest.mark.asyncio
async def test_ollama_down_falls_back_without_retry(monkeypatch, fake_models):
    monkeypatch.setenv("AI_PROFILE", "hybrid")
    fake = fake_models({"ollama": ["error"]})
    usage: list[dict] = []
    await _run(usage)
    assert [c[0] for c in fake.calls] == ["ollama/qwen3:4b", "openai/gpt-5-mini"]
    assert usage[0]["outcome"] == "error" and usage[1]["fallback"] is True


@pytest.mark.asyncio
async def test_timeout_falls_back(monkeypatch, fake_models):
    monkeypatch.setenv("AI_PROFILE", "hybrid")
    monkeypatch.setattr(
        router, "_spec",
        lambda text, reasoning, agent, _orig=router._spec: router.with_timeout(_orig(text, reasoning, agent), 0.05),
    )
    fake_models({"ollama": ["timeout"]})
    usage: list[dict] = []
    await _run(usage)
    assert usage[0]["outcome"] == "timeout" and usage[1]["outcome"] == "ok" and usage[1]["fallback"] is True


@pytest.mark.asyncio
async def test_no_fallback_raises(monkeypatch, fake_models):
    monkeypatch.setenv("AI_PROFILE", "local")
    fake_models({"ollama": ["error"]})
    with pytest.raises(runner.AgentError, match="error"):
        await _run([])


@pytest.mark.asyncio
async def test_usage_has_tokens_latency_and_cost(monkeypatch, fake_models, tmp_path):
    prices = tmp_path / "prices.yaml"
    prices.write_text(
        "usd_to_inr: 85\nmodels:\n  openai/gpt-5-mini: { input: 1.0, cached_input: 0.1, output: 4.0 }\n", encoding="utf-8"
    )
    monkeypatch.setenv("PRICES_FILE", str(prices))
    from idealoop_ai.config import get_settings

    get_settings.cache_clear()
    runner._prices.cache_clear()
    fake_models()
    usage: list[dict] = []
    await _run(usage)
    u = usage[0]
    assert (u["input_tokens"], u["cached_tokens"], u["output_tokens"]) == (1000, 800, 200)
    # (200 uncached * 1.0 + 800 cached * 0.1 + 200 out * 4.0) / 1e6 USD * 85
    assert u["cost_inr"] == pytest.approx((200 * 1.0 + 800 * 0.1 + 200 * 4.0) / 1e6 * 85, rel=1e-6)
    totals = runner.summarise_usage(usage)
    assert totals["calls"] == 1 and totals["cost_inr"] is not None
