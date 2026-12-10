"""Print the overlap similarity matrices for the 8 sample ideas (+ the staging probe idea), to tune C5 thresholds.

    python scripts/tune_overlap.py            # uses output/triage_cache.json, running Triage only for missing ideas
    python scripts/tune_overlap.py --fresh    # re-run Triage for every idea (current AI_PROFILE)

Shows: whole-text similarity (live Submit-page check), problem similarity, solution similarity,
tag Jaccard and the pair score (0.75 x problem + 0.25 x Jaccard), then the verdict under the current config.
"""

import asyncio
import json
import os
import sys
from itertools import combinations
from pathlib import Path

SERVICE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE_DIR))
os.environ.setdefault("STORE_BACKEND", "memory")

from idealoop_ai import overlap  # noqa: E402
from idealoop_ai.agents.triage import run_triage  # noqa: E402
from idealoop_ai.embeddings import embed, idea_text  # noqa: E402
from idealoop_ai.models import IdeaInput  # noqa: E402

PROBE = {
    "id": "PROBE",
    "title": "Shared staging environment scheduler",
    "department": "Engineering",
    "description": "Teams overwrite staging deployments during testing; reserve shared environments with automatic release.",
    "expected_impact": "",
}
# One cache per profile, so cloud and local Triage readings can be compared.
CACHE = SERVICE_DIR / "output" / f"triage_cache_{os.getenv('AI_PROFILE', 'cloud')}.json"


async def main(fresh: bool) -> None:
    ideas = json.loads((SERVICE_DIR / "idealoop_ai" / "data" / "sample_ideas.json").read_text(encoding="utf-8"))
    cache = {} if fresh or not CACHE.exists() else json.loads(CACHE.read_text(encoding="utf-8"))
    for raw in ideas:
        if raw["id"] not in cache:
            tri = await run_triage(IdeaInput(**{k: raw[k] for k in ("title", "department", "description", "expected_impact")}))
            cache[raw["id"]] = tri.model_dump(mode="json")
            print(f"triaged {raw['id']}")
    CACHE.parent.mkdir(exist_ok=True)
    CACHE.write_text(json.dumps(cache, indent=2), encoding="utf-8")

    ids = [r["id"] for r in ideas]
    texts = [idea_text(IdeaInput(**{k: r[k] for k in ("title", "department", "description", "expected_impact")})) for r in ideas]
    problems = [cache[i]["problem"] or texts[n] for n, i in enumerate(ids)]
    solutions = [cache[i]["solution"] or texts[n] for n, i in enumerate(ids)]
    tags = [overlap.tag_set(cache[i]["tags"]) for i in ids]
    tv, pv, sv = await embed(texts), await embed(problems), await embed(solutions)

    cfg = overlap.thresholds()
    print(f"\nThresholds: {cfg}\n")
    print("pair      text  prob  sol   jacc  score  verdict")
    rows = []
    for a, b in combinations(range(len(ids)), 2):
        p = overlap.cos(pv[a], pv[b])
        s = overlap.cos(sv[a], sv[b])
        j = overlap.jaccard(tags[a], tags[b])
        score = overlap.pair_score(p, j)
        rows.append((score, ids[a], ids[b], overlap.cos(tv[a], tv[b]), p, s, j, overlap.classify(score, s)))
    for score, a, b, t, p, s, j, verdict in sorted(rows, reverse=True):
        mark = "  <--" if verdict != "unrelated" else ""
        print(f"{a[-3:]}-{b[-3:]}   {t:.2f}  {p:.2f}  {s:.2f}  {j:.2f}  {score:.2f}   {verdict}{mark}")

    probe_vec = (await embed([idea_text(IdeaInput(**{k: PROBE[k] for k in ("title", "department", "description", "expected_impact")}))]))[0]
    print(f"\nLive check (whole text), probe vs samples; flag at >= {cfg['live_text']}:")
    for n, i in sorted(enumerate(ids), key=lambda x: -overlap.cos(probe_vec, tv[x[0]])):
        sim = overlap.cos(probe_vec, tv[n])
        print(f"  {i}  {sim:.2f}{'  FLAG' if sim >= cfg['live_text'] else ''}")


if __name__ == "__main__":
    asyncio.run(main("--fresh" in sys.argv))
