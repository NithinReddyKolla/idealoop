"""C9: run the 8 sample ideas through the submit pipeline for each profile and check the expected outcomes.

    python scripts/eval_pipeline.py                     # current AI_PROFILE
    python scripts/eval_pipeline.py cloud hybrid local  # one run per profile
    python scripts/eval_pipeline.py cloud --json out.json

Runs the real pipeline (Triage -> stop early if vague, otherwise Assess + Improve + Overlap) on an in-memory
store: no database, nothing written to Supabase. Ideas come from idealoop_ai/data/sample_ideas.json, tags
from backend/app/data/tags.yaml.

Checks per profile:
  - the staging trio (001/002/003) is grouped: each flags the other two as overlapping or duplicate
  - 004/007 are not duplicates (at most "related")
  - nothing else is flagged
  - 006 is a facilities idea with low strategic alignment (<= 3)
  - 008 stops as vague (needs_clarification)
  - Triage tags (B3): staging-environment on the trio, facilities-request on 006, compliance-privacy on 007

Prints a markdown table: correct/total, JSON-valid rate, latency, tokens and cost per agent and profile.
"""

import asyncio
import json
import os
import sys
import time
from pathlib import Path

SERVICE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE_DIR))
os.environ["STORE_BACKEND"] = "memory"
os.environ["SEED_SAMPLE_DATA"] = "false"
os.environ["APP_CALLBACK_URL"] = ""  # never tell the app about these test ideas

from idealoop_ai import overlap, pipeline  # noqa: E402
from idealoop_ai.config import get_settings  # noqa: E402
from idealoop_ai.llm import router  # noqa: E402
from idealoop_ai.models import Idea  # noqa: E402
from idealoop_ai.store.memory import MemoryStore  # noqa: E402

AGENTS = ("triage", "assess", "improve", "overlap")
TRIO = ("IDEA-001", "IDEA-002", "IDEA-003")


def _ideas() -> list[Idea]:
    raw = json.loads((SERVICE_DIR / "idealoop_ai" / "data" / "sample_ideas.json").read_text(encoding="utf-8"))
    return [Idea(id=r["id"], title=r["title"], department=r["department"], description=r["description"],
                 expected_impact=r.get("expected_impact", ""), status="submitted") for r in raw]


async def _wait(store, review_id, timeout_s=3600):  # local reviews on a busy laptop are slow
    end = time.monotonic() + timeout_s
    while time.monotonic() < end:
        r = await store.get_review(review_id)
        if r.status in ("completed", "failed", "needs_clarification"):
            return r
        await asyncio.sleep(0.5)
    raise TimeoutError(review_id)


def _relations(review) -> dict[str, str]:
    run = review.agents.get("overlap")
    if not run or run.status != "completed" or not run.result:
        return {}
    return {m["idea_id"]: m["relation"] for m in run.result.get("matches", [])}


def _tags(review) -> dict[str, list[str]]:
    run = review.agents.get("triage")
    return (run.result or {}).get("tags", {}) if run and run.status == "completed" else {}


def checks(reviews: dict) -> list[tuple[str, bool, str]]:
    rel = {i: _relations(r) for i, r in reviews.items()}
    out = []
    for a in TRIO:
        others = [b for b in TRIO if b != a]
        ok = all(rel[a].get(b) in ("overlapping", "duplicate") for b in others)
        out.append((f"{a} groups the staging trio", ok, str(rel[a])))
    r47 = {rel["IDEA-004"].get("IDEA-007"), rel["IDEA-007"].get("IDEA-004")}
    out.append(("004/007 not duplicates", not (r47 & {"duplicate", "overlapping"}), str(r47 - {None}) or "none"))
    extra = {(a, b, x) for a, m in rel.items() for b, x in m.items()
             if not (a in TRIO and b in TRIO) and x != "related" and {a, b} != {"IDEA-004", "IDEA-007"}}
    out.append(("nothing else flagged", not extra, str(sorted(extra)) if extra else "none"))
    r6 = reviews["IDEA-006"]
    tri6 = (r6.agents["triage"].result or {}) if r6.agents["triage"].status == "completed" else {}
    ass6 = r6.agents.get("assess")
    align = ass6.result["strategic_alignment"]["score"] if ass6 and ass6.status == "completed" else None
    facilities = tri6.get("idea_type") == "facilities" or "facilities-request" in tri6.get("tags", {}).get("type", [])
    out.append(("006 facilities with low alignment", facilities and align is not None and align <= 3,
                f"type={tri6.get('idea_type')} alignment={align}"))
    out.append(("008 stops as vague", reviews["IDEA-008"].status == "needs_clarification", reviews["IDEA-008"].status))
    for idea, facet, slug in [(i, "topic", "staging-environment") for i in TRIO] + [
        ("IDEA-006", "type", "facilities-request"), ("IDEA-007", "priority", "compliance-privacy")]:
        tags = _tags(reviews[idea])
        out.append((f"{idea} tagged {slug}", slug in tags.get(facet, []), ",".join(tags.get(facet, []))))
    return out


async def run_profile(profile: str) -> dict:
    os.environ["AI_PROFILE"] = profile
    get_settings.cache_clear()
    router.reload_config()
    overlap._index = overlap.OverlapIndex()
    store = MemoryStore()
    ideas = _ideas()
    for idea in ideas:
        await store.upsert_idea(idea)
    await overlap.get_index().load(store)

    started = time.perf_counter()
    reviews = {}
    # One at a time, like real submissions: each later idea sees the earlier ones' problem/solution vectors.
    # A second pass re-runs overlap for the early ideas once every idea has been triaged.
    for idea in ideas:
        review, _ = await pipeline.start_review(store, idea.id, force=True)
        reviews[idea.id] = await _wait(store, review.id)
        r = reviews[idea.id]
        print(f"  {idea.id} {r.status:<20} " + " ".join(f"{a}:{r.agents[a].status[:4]}" for a in AGENTS)
              + f"  {sum(u['latency_s'] for a in AGENTS for u in r.agents[a].usage):5.1f}s")
    first_pass = {i: r for i, r in reviews.items()}
    for idea in ideas:
        if reviews[idea.id].status != "completed":
            continue
        me = overlap.get_index().entries[idea.id]
        sink: list[dict] = []
        from idealoop_ai.llm.runner import current_usage

        token = current_usage.set(sink)
        try:
            result = await overlap.run_overlap(store, me)
        finally:
            current_usage.reset(token)
        r = reviews[idea.id]
        r.agents["overlap"].result = result.model_dump(mode="json")
        r.agents["overlap"].usage = r.agents["overlap"].usage + sink
    wall = time.perf_counter() - started

    usage = [dict(u, agent=a) for r in first_pass.values() for a in AGENTS for u in r.agents[a].usage]
    results = checks(reviews)
    for name, ok, detail in results:
        print(f"    {'PASS' if ok else 'FAIL'}  {name}  ({detail})")

    per_agent = {}
    for a in AGENTS:
        rows = [u for u in usage if u["agent"] == a]
        costs = [u.get("cost_inr") for u in rows]
        per_agent[a] = {
            "calls": len(rows),
            "json_valid": f"{sum(u['outcome'] != 'invalid' for u in rows)}/{len(rows)}",
            "fallbacks": sum(bool(u.get("fallback")) for u in rows),
            "latency_s": round(sum(u["latency_s"] for u in rows), 1),
            "avg_latency_s": round(sum(u["latency_s"] for u in rows) / len(rows), 1) if rows else 0,
            "input_tokens": sum(u["input_tokens"] for u in rows),
            "cached_tokens": sum(u.get("cached_tokens", 0) for u in rows),
            "output_tokens": sum(u["output_tokens"] for u in rows),
            "cost_inr": round(sum(costs), 3) if rows and all(c is not None for c in costs) else None,
            "models": sorted({f"{u['provider']}/{u['model']}" for u in rows}),
        }
    return {"profile": profile, "correct": sum(ok for _, ok, _ in results), "total": len(results),
            "checks": [{"check": n, "ok": ok, "detail": d} for n, ok, d in results],
            "wall_s": round(wall, 1), "agents": per_agent}


def table(rows: list[dict]) -> str:
    lines = ["| profile | correct | agent | model | calls | JSON valid | fallbacks | avg latency (s) | tokens in / cached / out | cost (INR) |",
             "|---|---|---|---|---|---|---|---|---|---|"]
    for r in rows:
        for n, (a, s) in enumerate(r["agents"].items()):
            lines.append(
                f"| {r['profile'] if n == 0 else ''} | {f'{r['correct']}/{r['total']}' if n == 0 else ''} | {a} | "
                f"{', '.join(s['models']) or '-'} | {s['calls']} | {s['json_valid']} | {s['fallbacks']} | {s['avg_latency_s']} | "
                f"{s['input_tokens']} / {s['cached_tokens']} / {s['output_tokens']} | {s['cost_inr'] if s['cost_inr'] is not None else '-'} |")
        tot_cost = [s["cost_inr"] for s in r["agents"].values() if s["calls"]]
        lines.append(f"| | | **total** | | {sum(s['calls'] for s in r['agents'].values())} | | | wall {r['wall_s']} s | "
                     f"{sum(s['input_tokens'] for s in r['agents'].values())} / {sum(s['cached_tokens'] for s in r['agents'].values())} / "
                     f"{sum(s['output_tokens'] for s in r['agents'].values())} | "
                     f"{round(sum(tot_cost), 3) if tot_cost and all(c is not None for c in tot_cost) else '-'} |")
    return "\n".join(lines)


async def main(argv: list[str]) -> None:
    out = None
    if "--json" in argv:
        i = argv.index("--json")
        out = Path(argv[i + 1])
        argv = argv[:i] + argv[i + 2:]
    profiles = argv or [os.getenv("AI_PROFILE", "cloud")]
    rows = []
    for p in profiles:
        print(f"\n== profile: {p}")
        rows.append(await run_profile(p))
        if out:
            out.write_text(json.dumps(rows, indent=2), encoding="utf-8")
    print("\n" + table(rows))


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1:]))
