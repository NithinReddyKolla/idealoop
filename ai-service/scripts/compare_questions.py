"""Triage's questions with and without the department question menu (conf/department_questions.yaml).

    python scripts/compare_questions.py cloud local      # one run per profile; writes output/questions_compare.json
    VARIANTS=after python scripts/compare_questions.py local   # only the current Triage

"before" = the previous Triage instructions with no menu; "after" = the current Triage (menu + rules).
Measures per run: questions asked, how many come from the menu (embedding similarity >= 0.80 to a menu question),
how many are yes/no questions, and the eval_triage checks (completeness and tags) so nothing else regressed.
"""

import asyncio
import json
import os
import re
import sys
import time
from pathlib import Path

SERVICE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE_DIR))
sys.path.insert(0, str(SERVICE_DIR / "scripts"))

from eval_triage import EXPECTED  # noqa: E402
from idealoop_ai import departments  # noqa: E402
from idealoop_ai.agents import triage  # noqa: E402
from idealoop_ai.config import get_settings  # noqa: E402
from idealoop_ai.embeddings import cosine, embed  # noqa: E402
from idealoop_ai.llm import router  # noqa: E402
from idealoop_ai.models import IdeaInput  # noqa: E402

NEW_RULES = triage.INSTRUCTIONS
OLD_RULES = NEW_RULES[: NEW_RULES.index("  Start from <question_menu>")].rstrip() + "\n"
EXTRA = [  # one idea each for the banks the sample set does not cover
    {"id": "X-HR", "department": "HR", "title": "Onboarding buddy app",
     "description": "New joiners feel lost in their first weeks. An app could help them.", "expected_impact": ""},
    {"id": "X-FIN", "department": "Finance", "title": "Invoice checks",
     "description": "We check vendor invoices against purchase orders by hand every month. Automate the matching.",
     "expected_impact": "Fewer payment errors."},
    {"id": "X-UX", "department": "Product", "title": "Simpler navigation",
     "description": "Users get lost in our portal menus. Redesign the navigation.", "expected_impact": ""},
]
YES_NO = re.compile(r"^(can|will|is|are|does|do|would|should|has|have)\b", re.I)


async def run(profile: str, variant: str, ideas: list[dict]) -> dict:
    os.environ["AI_PROFILE"] = profile
    get_settings.cache_clear()
    router.reload_config()
    triage.INSTRUCTIONS = NEW_RULES if variant == "after" else OLD_RULES
    real_menu = departments.question_menu
    if variant == "before":
        departments.question_menu = lambda d: "(none)"
    out, took = {}, 0.0
    try:
        for raw in ideas:
            t = time.perf_counter()
            r = await triage.run_triage(IdeaInput(**{k: raw[k] for k in ("title", "department", "description", "expected_impact")}))
            took += time.perf_counter() - t
            out[raw["id"]] = {"department": raw["department"], "completeness": r.completeness,
                              "tags": r.tags, "questions": [q.text for q in r.questions]}
            print(f"  [{profile}/{variant}] {raw['id']:9} {r.completeness:6} {len(r.questions)} q")
    finally:
        departments.question_menu = real_menu
        triage.INSTRUCTIONS = NEW_RULES
    return {"profile": profile, "variant": variant, "seconds": round(took, 1), "ideas": out}


async def measure(run_: dict) -> dict:
    qs = [(i, q) for i, v in run_["ideas"].items() for q in v["questions"]]
    from_menu = 0
    for idea_id, q in qs:
        menu = [line[line.index("] ") + 2:] for line in departments.question_menu(run_["ideas"][idea_id]["department"]).splitlines() if line.startswith("- [")]
        vecs = await embed([q] + menu)
        from_menu += max(cosine(vecs[0], v) for v in vecs[1:]) >= 0.80
    correct = 0
    for idea, facet, slug, want in EXPECTED:
        r = run_["ideas"].get(idea)
        if r is None:
            continue
        ok = (r["completeness"] == slug) == want if facet == "completeness" else (slug in r["tags"].get(facet, [])) == want
        correct += ok
    return {"questions": len(qs), "from_menu": from_menu, "yes_no": sum(bool(YES_NO.match(q)) for _, q in qs),
            "eval_correct": f"{correct}/{len(EXPECTED)}", "seconds": run_["seconds"]}


async def main(profiles: list[str]) -> None:
    ideas = json.loads((SERVICE_DIR / "idealoop_ai" / "data" / "sample_ideas.json").read_text(encoding="utf-8")) + EXTRA
    runs = []
    for p in profiles:
        for variant in os.getenv("VARIANTS", "before,after").split(","):
            r = await run(p, variant, ideas)
            r["summary"] = await measure(r)
            runs.append(r)
    path = SERVICE_DIR / "output" / "questions_compare.json"
    path.write_text(json.dumps(runs, indent=2), encoding="utf-8")
    print("\n| profile | variant | questions | from the menu | yes/no | eval checks | model time (s) |")
    print("|---|---|---|---|---|---|---|")
    for r in runs:
        s = r["summary"]
        print(f"| {r['profile']} | {r['variant']} | {s['questions']} | {s['from_menu']} | {s['yes_no']} | {s['eval_correct']} | {s['seconds']} |")
    print(f"\nQuestions per idea: {path}")


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1:] or ["cloud"]))
