"""Run Triage on the 8 sample ideas and check the expected tags (B3 acceptance; the base of C9).

    python scripts/eval_triage.py                 # current AI_PROFILE
    python scripts/eval_triage.py cloud hybrid    # one run per profile

No database: ideas come from idealoop_ai/data/sample_ideas.json, tags from backend/app/data/tags.yaml.
"""

import asyncio
import json
import os
import sys
import time
from pathlib import Path

SERVICE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE_DIR))
os.environ.setdefault("STORE_BACKEND", "memory")

from idealoop_ai.agents.triage import run_triage  # noqa: E402
from idealoop_ai.config import get_settings  # noqa: E402
from idealoop_ai.llm import router, runner  # noqa: E402
from idealoop_ai.models import IdeaInput  # noqa: E402

# (idea, facet, slug, should_have)
EXPECTED = [
    ("IDEA-001", "topic", "staging-environment", True),
    ("IDEA-002", "topic", "staging-environment", True),
    ("IDEA-003", "topic", "staging-environment", True),
    ("IDEA-006", "type", "facilities-request", True),
    ("IDEA-007", "priority", "compliance-privacy", True),
    ("IDEA-008", "completeness", "low", True),
    ("IDEA-006", "completeness", "low", False),  # a concrete facilities request is assessed, not stopped
]


async def run_profile(profile: str) -> dict:
    os.environ["AI_PROFILE"] = profile
    get_settings.cache_clear()
    router.reload_config()
    ideas = json.loads((SERVICE_DIR / "idealoop_ai" / "data" / "sample_ideas.json").read_text(encoding="utf-8"))
    results, usage = {}, []
    for raw in ideas:
        sink: list[dict] = []
        token = runner.current_usage.set(sink)
        start = time.perf_counter()
        try:
            results[raw["id"]] = await run_triage(IdeaInput(**{k: raw[k] for k in ("title", "department", "description", "expected_impact")}))
        except Exception as exc:
            results[raw["id"]] = exc
        finally:
            runner.current_usage.reset(token)
        for u in sink:
            u["idea"] = raw["id"]
        usage += sink
        r = results[raw["id"]]
        took = time.perf_counter() - start
        if isinstance(r, Exception):
            print(f"  {raw['id']}: FAILED {r}"[:200])
        else:
            tags = ", ".join(f"{f}:{'/'.join(v)}" for f, v in r.tags.items() if v)
            print(f"  {raw['id']} [{r.completeness:<6}] {took:5.1f}s  {tags}")

    correct = 0
    for idea, facet, slug, want in EXPECTED:
        r = results.get(idea)
        if isinstance(r, Exception) or r is None:
            ok = False
        elif facet == "completeness":
            ok = (r.completeness == slug) == want
        else:
            ok = (slug in r.tags.get(facet, [])) == want
        correct += ok
        if not ok:
            print(f"  MISS: {idea} expected {facet}={slug}")
    calls = len(usage)
    return {
        "profile": profile,
        "correct": f"{correct}/{len(EXPECTED)}",
        "json_valid": f"{sum(u['outcome'] != 'invalid' for u in usage)}/{calls}",
        "fallbacks": sum(u["fallback"] for u in usage),
        "latency_s": round(sum(u["latency_s"] for u in usage), 1),
        "tokens": sum(u["input_tokens"] + u["output_tokens"] for u in usage),
        "cost_inr": runner.summarise_usage(usage)["cost_inr"],
    }


async def main(profiles: list[str]) -> None:
    rows = []
    for p in profiles:
        print(f"\n== profile: {p}")
        rows.append(await run_profile(p))
    print("\n| profile | correct | JSON valid | fallbacks | model time (s) | tokens | cost (INR) |")
    print("|---|---|---|---|---|---|---|")
    for r in rows:
        print(f"| {r['profile']} | {r['correct']} | {r['json_valid']} | {r['fallbacks']} | {r['latency_s']} | {r['tokens']} | {r['cost_inr']} |")


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1:] or [os.getenv("AI_PROFILE", "cloud")]))
