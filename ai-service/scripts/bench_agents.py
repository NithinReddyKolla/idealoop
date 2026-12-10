"""Per-call benchmark of every pipeline agent, local (qwen3:4b) vs cloud (gpt-5-mini), on the same inputs.

    python scripts/bench_agents.py                    # local then cloud, 4 sample ideas
    python scripts/bench_agents.py local --ideas IDEA-001 IDEA-007

Runs each agent call by call (no parallelism, so latencies are clean): Triage, Assess, Improve, Overlap judge,
Priority, and three Clarify chat turns (a doubt, an answer, a skip). In memory: nothing touches Supabase.
Writes output/bench_<profile>.json and prints a per-agent table plus a local-vs-cloud quality comparison.

Local cost is the electricity the laptop draws while generating (LAPTOP_WATTS x time x INR_PER_KWH, an
estimate); the API cost of a local model is zero.
"""

import asyncio
import json
import os
import statistics
import sys
import time
from pathlib import Path

SERVICE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE_DIR))
os.environ["STORE_BACKEND"] = "memory"
os.environ["SEED_SAMPLE_DATA"] = "false"
os.environ["APP_CALLBACK_URL"] = ""

from idealoop_ai.agents import assess as asx  # noqa: E402
from idealoop_ai.agents import clarify  # noqa: E402
from idealoop_ai.agents import review_agents as ra  # noqa: E402
from idealoop_ai.agents.triage import run_triage  # noqa: E402
from idealoop_ai.config import get_settings  # noqa: E402
from idealoop_ai.llm import router  # noqa: E402
from idealoop_ai.llm.runner import current_usage  # noqa: E402
from idealoop_ai.models import AgentRun, Idea, Review  # noqa: E402
from idealoop_ai import overlap  # noqa: E402
from idealoop_ai.store.memory import MemoryStore  # noqa: E402

LAPTOP_WATTS = 45        # whole laptop while the iGPU generates (estimate; Ryzen 7 + Radeon 780M)
INR_PER_KWH = 8.0        # Indian commercial tariff (estimate)
DEFAULT_IDEAS = ["IDEA-001", "IDEA-004", "IDEA-006", "IDEA-007"]
CHAT = ["What do you mean by that? I'm not sure what you're asking.",
        "About 6 people are affected, roughly 5 hours a week in total.",
        "skip this one"]


def samples() -> dict[str, Idea]:
    raw = json.loads((SERVICE_DIR / "idealoop_ai" / "data" / "sample_ideas.json").read_text(encoding="utf-8"))
    return {r["id"]: Idea(id=r["id"], title=r["title"], department=r["department"], description=r["description"],
                          expected_impact=r.get("expected_impact", "")) for r in raw}


async def timed(rows: list, agent: str, idea_id: str, fn):
    usage: list[dict] = []
    token = current_usage.set(usage)
    start = time.perf_counter()
    try:
        result, error = await fn(), None
    except Exception as exc:  # record failures, keep going
        result, error = None, f"{type(exc).__name__}: {exc}"[:200]
    finally:
        current_usage.reset(token)
    wall = time.perf_counter() - start
    if isinstance(result, dict) and result.get("messages"):  # clarify keeps its usage on the reply message
        usage = result["messages"][-1].get("usage") or usage
    out_tokens = sum(u["output_tokens"] for u in usage)
    rows.append({
        "agent": agent, "idea": idea_id, "wall_s": round(wall, 2), "calls": len(usage),
        "in": sum(u["input_tokens"] for u in usage), "cached": sum(u.get("cached_tokens", 0) for u in usage),
        "out": out_tokens, "tok_s": round(out_tokens / wall, 1) if wall and out_tokens else None,
        "cost_inr": sum(u.get("cost_inr") or 0 for u in usage),
        "ok": error is None and all(u["outcome"] == "ok" for u in usage),
        "fallback": any(u.get("fallback") for u in usage), "error": error,
        "models": sorted({f"{u['provider']}/{u['model']}" for u in usage}),
    })
    print(f"  {agent:<14} {idea_id}  {wall:6.1f}s  out {out_tokens:>5}  {'ok' if rows[-1]['ok'] else 'FAIL ' + str(error)}")
    return result


BENCH_AGENTS = ("triage", "assess", "improve", "overlap", "priority", "clarify", "default")


async def run_profile(profile: str, idea_ids: list[str]) -> dict:
    """profile: cloud | hybrid | local | local@<ollama model> (every agent on that model, e.g. local@qwen3:1.7b)."""
    base, _, model = profile.partition("@")
    os.environ["AI_PROFILE"] = base
    for agent in BENCH_AGENTS:
        os.environ.pop(f"AI_MODEL_{agent.upper()}", None)
        if model:
            os.environ[f"AI_MODEL_{agent.upper()}"] = f"ollama/{model}"
    get_settings.cache_clear()
    router.reload_config()
    overlap._index = overlap.OverlapIndex()
    ideas = samples()
    store = MemoryStore()
    for i in ideas.values():
        await store.upsert_idea(i)
    await overlap.get_index().load(store)
    rows: list[dict] = []
    quality: dict[str, dict] = {}
    print(f"\n== {profile}")
    for iid in idea_ids:
        idea = ideas[iid]
        tri = await timed(rows, "triage", iid, lambda: run_triage(idea))
        me = await overlap.index_idea(store, idea, tri)
        neighbours = [e for e, _ in overlap.get_index().live(me.text_vec, 5, exclude=(iid,))]
        a = await timed(rows, "assess", iid, lambda: asx.run_assess(idea, tri, neighbours))
        imp = await timed(rows, "improve", iid, lambda: asx.run_improve(idea, tri, neighbours))
        # Overlap judge: force candidates (the most similar ideas) so the judge call is always measured.
        cands = [overlap.Candidate(e, s, s, 0.0, s, "related") for e, s in overlap.get_index().live(me.text_vec, 2, exclude=(iid,))]
        orig = overlap.OverlapIndex.candidates
        overlap.OverlapIndex.candidates = lambda self, m: cands
        try:
            dup = await timed(rows, "overlap_judge", iid, lambda: overlap.run_overlap(store, me))
        finally:
            overlap.OverlapIndex.candidates = orig
        if a and imp and dup:
            await timed(rows, "priority", iid, lambda: ra.run_priority(
                idea, dup, asx.to_evaluation(a), asx.to_feasibility(a), asx.to_cost(a, tri), asx.to_improvement(imp, tri)))
        # Clarify: three chat turns against Triage's questions (or a fixed set if Triage asked none).
        qs = [q.model_dump() for q in tri.questions] if tri and tri.questions else [
            {"id": "q_x1", "text": "How many people are affected, and how often?", "area": "scope"},
            {"id": "q_x2", "text": "What would success look like in numbers?", "area": "metrics"}]
        rid = f"rev_{profile}_{iid}"
        await store.create_review(Review(id=rid, idea_id=iid, status="needs_clarification", agents={
            "triage": AgentRun(agent="triage", status="completed", result={"questions": qs, "tags": {}})}))
        kinds = []
        for msg in CHAT:
            out = await timed(rows, "clarify", iid, lambda: clarify.send(store, idea, msg))
            kinds.append(out["messages"][-1].get("kind") if out else None)
        await store.save_artifact(iid, f"clarify:{rid}", {"messages": []})
        quality[iid] = {
            "completeness": tri.completeness if tri else None,
            "tags": tri.tags if tri else None,
            "scores": {c: getattr(a, c).score for c in ("business_impact", "strategic_alignment", "feasibility",
                                                         "cost_effectiveness", "innovation", "clarity")} if a else None,
            "effort": a.effort_size if a else None,
            "clarify_kinds": kinds,
        }
    return {"profile": profile, "rows": rows, "quality": quality}


def summary(rows: list[dict], profile: str) -> list[dict]:
    out = []
    for agent in ("triage", "assess", "improve", "overlap_judge", "priority", "clarify"):
        rs = [r for r in rows if r["agent"] == agent]
        if not rs:
            continue
        walls = [r["wall_s"] for r in rs]
        energy_inr = statistics.mean(walls) * LAPTOP_WATTS / 3600 / 1000 * INR_PER_KWH
        out.append({
            "agent": agent, "n": len(rs), "ok": f"{sum(r['ok'] for r in rs)}/{len(rs)}",
            "avg_s": round(statistics.mean(walls), 1), "min_s": min(walls), "max_s": max(walls),
            "avg_in": round(statistics.mean(r["in"] for r in rs)), "avg_out": round(statistics.mean(r["out"] for r in rs)),
            "tok_s": round(statistics.mean(r["tok_s"] for r in rs if r["tok_s"]), 1) if any(r["tok_s"] for r in rs) else None,
            "api_inr": round(statistics.mean(r["cost_inr"] for r in rs), 3),
            "energy_inr": round(energy_inr, 4) if not profile.startswith("cloud") else 0.0,
            "fallbacks": sum(r["fallback"] for r in rs),
        })
    return out


async def main(argv: list[str]) -> None:
    idea_ids = DEFAULT_IDEAS
    if "--ideas" in argv:
        i = argv.index("--ideas")
        idea_ids, argv = argv[i + 1:], argv[:i]
    profiles = argv or ["local", "cloud"]
    results = {}
    for p in profiles:
        results[p] = await run_profile(p, idea_ids)
        results[p]["summary"] = summary(results[p]["rows"], p)
        (SERVICE_DIR / "output" / f"bench_{p.replace('@', '_').replace(':', '-')}.json").write_text(json.dumps(results[p], indent=2), encoding="utf-8")
    for p, r in results.items():
        print(f"\n### {p}\n| agent | calls | valid | avg s | min-max s | in tok | out tok | out tok/s | API ₹ | energy ₹ |")
        print("|---|---|---|---|---|---|---|---|---|---|")
        for s in r["summary"]:
            print(f"| {s['agent']} | {s['n']} | {s['ok']} | {s['avg_s']} | {s['min_s']}-{s['max_s']} | {s['avg_in']} | "
                  f"{s['avg_out']} | {s['tok_s']} | {s['api_inr']} | {s['energy_inr']} |")
    for lp in [p for p in results if p.startswith("local") and "cloud" in results]:
        print(f"\n### {lp} vs cloud, same ideas")
        for iid in idea_ids:
            lq, cq = results[lp]["quality"][iid], results["cloud"]["quality"][iid]
            diff = {k: lq["scores"][k] - cq["scores"][k] for k in cq["scores"]} if lq["scores"] and cq["scores"] else None
            print(f"- {iid}: completeness {lq['completeness']} vs {cq['completeness']}; effort {lq['effort']} vs {cq['effort']}; "
                  f"tags {lq['tags']} vs {cq['tags']}; score diff (local-cloud) {diff}; "
                  f"clarify kinds {lq['clarify_kinds']} vs {cq['clarify_kinds']}")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    asyncio.run(main(sys.argv[1:]))
