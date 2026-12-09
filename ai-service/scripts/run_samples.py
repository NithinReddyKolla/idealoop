"""Run the full AI review over the organiser's sample ideas and print a scorecard.

    python -m scripts.run_samples                 # all 8 ideas
    python -m scripts.run_samples IDEA-006 IDEA-008
    python -m scripts.run_samples --similarity    # embeddings only, no API calls

Full results are written to output/reviews.json.
"""

import asyncio
import json
import sys
from pathlib import Path

from dotenv import load_dotenv

load_dotenv()

from idealoop_ai.embeddings import cosine, embed, idea_text, warm_up  # noqa: E402
from idealoop_ai.pipeline import create_review, execute_review  # noqa: E402
from idealoop_ai.store import get_store, seed_sample_ideas  # noqa: E402

EXPECTED = {
    "IDEA-001": "overlaps 002/003 -> merge",
    "IDEA-002": "overlaps 001/003 -> merge",
    "IDEA-003": "overlaps 001/002 -> merge",
    "IDEA-006": "parked / route elsewhere",
    "IDEA-008": "needs revision (vague)",
}


async def similarity_matrix() -> None:
    store = get_store()
    ideas = await store.list_ideas()
    vectors = await embed([idea_text(i) for i in ideas])
    ids = [i.id[-3:] for i in ideas]
    print("Cosine similarity (MiniLM):\n      " + "  ".join(f"{x:>4}" for x in ids))
    for i, row in enumerate(vectors):
        print(f"{ids[i]:>4}  " + "  ".join(f"{cosine(row, col):4.2f}" for col in vectors))


async def review_all(only: list[str]) -> None:
    store = get_store()
    ideas = [i for i in await store.list_ideas() if not only or i.id in only]
    reviews = []
    sem = asyncio.Semaphore(3)  # keep API concurrency modest: each review already fans out 5 calls

    async def one(idea):
        async with sem:
            review = await create_review(store, idea.id)
            print(f"  reviewing {idea.id} ...", flush=True)
            return await execute_review(store, review.id)

    reviews = await asyncio.gather(*(one(i) for i in ideas))

    print(f"\n{'idea':<9}{'score':>6} {'band':<5}{'dup verdict':<13}{'AI recommends':<16}{'action':<22}expected")
    for idea, review in zip(ideas, reviews):
        agents = review.agents
        p = agents["priority"].result or {}
        d = agents["duplicate"].result or {}
        failed = [n for n, r in agents.items() if r.status != "completed"]
        print(
            f"{idea.id:<9}{p.get('priority_score', '-'):>6} {p.get('priority_band', '-'):<5}"
            f"{d.get('verdict', '-'):<13}{p.get('recommended_status', '-'):<16}{p.get('recommended_action', '-'):<22}"
            f"{EXPECTED.get(idea.id, '')}" + (f"  FAILED: {failed}" if failed else "")
        )
        for m in d.get("matches", [])[:3]:
            print(f"{'':<9}  ~ {m['idea_id']} {m['relation']} ({m['similarity']}) -> {m['recommended_action']}")

    out = Path("output")
    out.mkdir(exist_ok=True)
    (out / "reviews.json").write_text(
        json.dumps([r.model_dump(mode="json") for r in reviews], indent=2), encoding="utf-8"
    )
    errors = {r.idea_id: {n: a.error for n, a in r.agents.items() if a.error} for r in reviews}
    errors = {k: v for k, v in errors.items() if v}
    if errors:
        print("\nErrors:", json.dumps(errors, indent=2))
    print("\nFull results: output/reviews.json")


async def main() -> None:
    args = sys.argv[1:]
    warm_up()
    await seed_sample_ideas(get_store())
    if "--similarity" in args:
        await similarity_matrix()
        return
    await review_all([a for a in args if a.startswith("IDEA-")])


if __name__ == "__main__":
    asyncio.run(main())
