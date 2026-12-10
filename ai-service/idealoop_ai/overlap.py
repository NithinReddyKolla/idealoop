"""Overlap detection (C5): three vectors per idea, an in-memory index, pair scoring and one judge call.

- Every shared (non-draft) idea has three bge-small vectors: the whole text (for the live Submit-page check),
  Triage's `problem` and Triage's `solution`. Ideas not triaged yet use the whole text for all three.
- The index lives in memory: loaded at startup, updated when a review embeds an idea, and re-read in the
  background when older than `overlap_index_ttl_s`. The live check never waits on the database.
- Pair score = 0.75 x problem similarity + 0.25 x topic-tag Jaccard. The relation comes from
  a table, in code:

      problem similar | solution similar | relation
      high            | high             | duplicate
      high            | low              | overlapping   (same problem, different approach)
      low             | high             | related       (shared technology)
      low             | low              | unrelated

- One judge call (the `overlap` model) explains all candidates together. It writes text only; it never
  changes a relation. No candidates, no call.
"""

import asyncio
import hashlib
import logging
import time
from dataclasses import dataclass, field
from typing import Optional

import numpy as np
from pydantic import BaseModel, Field

from idealoop_ai.agents.llm import run_structured
from idealoop_ai.config import get_settings
from idealoop_ai.embeddings import embed, idea_text
from idealoop_ai.models import DraftCheckResult, DraftDuplicateHit, DuplicateMatch, DuplicateResult, Idea, IdeaInput
from idealoop_ai.safety import wrap_data
from idealoop_ai.store.base import Store

log = logging.getLogger("idealoop.overlap")

JACCARD_FACETS = ("topic",)  # tech tags describe the solution, not the problem
_RANK = {"duplicate": 0, "overlapping": 1, "related": 2, "unrelated": 3}
ACTION = {"duplicate": "merge", "overlapping": "merge", "related": "link", "unrelated": "none"}


# --------------------------------------------------------------------------- scoring (pure)

def cos(a, b) -> float:
    return float(np.dot(np.asarray(a), np.asarray(b)))


def tag_set(tags: Optional[dict[str, list[str]]]) -> set[str]:
    return {slug for facet in JACCARD_FACETS for slug in (tags or {}).get(facet, [])}


def jaccard(a: set[str], b: set[str]) -> float:
    return len(a & b) / len(a | b) if a | b else 0.0


def pair_score(problem_sim: float, tag_jaccard: float) -> float:
    w = get_settings().overlap_problem_weight
    return w * problem_sim + (1 - w) * tag_jaccard


def classify(score: float, solution_sim: float) -> str:
    s = get_settings()
    problem_high, solution_high = score >= s.overlap_problem_high, solution_sim >= s.overlap_solution_high
    if problem_high:
        return "duplicate" if solution_high else "overlapping"
    return "related" if solution_high else "unrelated"


def thresholds() -> dict[str, float]:
    s = get_settings()
    return {"problem_high": s.overlap_problem_high, "solution_high": s.overlap_solution_high,
            "live_text": s.draft_likely_duplicate_similarity, "live_min": s.draft_min_similarity}


def text_hash(idea: IdeaInput) -> str:
    return hashlib.sha256(idea_text(idea).encode("utf-8")).hexdigest()


# --------------------------------------------------------------------------- the index

@dataclass
class Entry:
    id: str
    title: str
    department: str
    status: str
    text_hash: str
    text_vec: list[float]
    problem: str = ""
    solution: str = ""
    problem_vec: Optional[list[float]] = None
    solution_vec: Optional[list[float]] = None
    tags: set[str] = field(default_factory=set)

    @property
    def pv(self) -> list[float]:
        return self.problem_vec or self.text_vec

    @property
    def sv(self) -> list[float]:
        return self.solution_vec or self.text_vec


@dataclass
class Candidate:
    entry: Entry
    problem_sim: float
    solution_sim: float
    tag_overlap: float
    score: float
    relation: str


class OverlapIndex:
    def __init__(self) -> None:
        self.entries: dict[str, Entry] = {}
        self.loaded_at = 0.0
        self._reloading: Optional[asyncio.Task] = None

    async def load(self, store: Store) -> None:
        """(Re)build from the store: shared ideas, their stored vectors and tags. Embeds what is missing or stale."""
        model = get_settings().embedding_model
        ideas = await store.list_ideas()
        stored = await store.load_vectors()
        tags = await store.idea_tags()
        entries: dict[str, Entry] = {}
        stale_text: list[Idea] = []
        stale_parts: list[tuple[str, str, str]] = []
        for idea in ideas:
            row = stored.get(idea.id) or {}
            h = text_hash(idea)
            same_model = row.get("model") == model
            e = Entry(id=idea.id, title=idea.title, department=idea.department, status=idea.status, text_hash=h,
                      text_vec=row["vector"] if same_model and row.get("text_hash") == h else [],
                      problem=row.get("problem_text") or "", solution=row.get("solution_text") or "",
                      tags=tag_set(tags.get(idea.id)))
            if not e.text_vec:
                stale_text.append(idea)
            if e.problem and e.solution:
                if same_model and row.get("problem_vector") and row.get("solution_vector"):
                    e.problem_vec, e.solution_vec = row["problem_vector"], row["solution_vector"]
                else:
                    stale_parts.append((idea.id, e.problem, e.solution))
            entries[idea.id] = e
        if stale_text:
            vectors = await embed([idea_text(i) for i in stale_text])
            for idea, vec in zip(stale_text, vectors):
                entries[idea.id].text_vec = vec
        if stale_parts:  # a model change: re-embed the stored problem/solution texts, no Triage needed
            flat = await embed([t for _, p, s in stale_parts for t in (p, s)])
            for n, (code, _, _) in enumerate(stale_parts):
                entries[code].problem_vec, entries[code].solution_vec = flat[2 * n], flat[2 * n + 1]
        for code in {i.id for i in stale_text} | {c for c, _, _ in stale_parts}:
            e = entries[code]
            parts = (e.problem, e.solution, e.problem_vec, e.solution_vec) if e.problem_vec else None
            await store.save_vectors(code, e.text_hash, e.text_vec, parts)
        self.entries, self.loaded_at = entries, time.monotonic()
        log.info("Overlap index: %d ideas (%d re-embedded)", len(entries), len(stale_text) + len(stale_parts))

    def refresh_soon(self, store: Store) -> None:
        """Re-read in the background if the index is old; callers keep using the current entries."""
        if time.monotonic() - self.loaded_at < get_settings().overlap_index_ttl_s:
            return
        if self._reloading and not self._reloading.done():
            return
        self.loaded_at = time.monotonic()  # do not schedule twice

        async def reload():
            try:
                await self.load(store)
            except Exception:
                log.exception("Overlap index reload failed")

        self._reloading = asyncio.create_task(reload())

    def put(self, entry: Entry) -> None:
        old = self.entries.get(entry.id)
        if old and not entry.tags:
            entry.tags = old.tags
        self.entries[entry.id] = entry

    def live(self, vector: list[float], k: int = 5, exclude: tuple[str, ...] = ()) -> list[tuple[Entry, float]]:
        scored = [(e, cos(vector, e.text_vec)) for e in self.entries.values() if e.id not in exclude and e.text_vec]
        scored.sort(key=lambda x: x[1], reverse=True)
        return scored[:k]

    def candidates(self, me: Entry) -> list[Candidate]:
        out = []
        for e in self.entries.values():
            if e.id == me.id or not e.text_vec:
                continue
            p, s, j = cos(me.pv, e.pv), cos(me.sv, e.sv), jaccard(me.tags, e.tags)
            score = pair_score(p, j)
            out.append(Candidate(e, p, s, j, score, classify(score, s)))
        out = [c for c in out if c.relation != "unrelated"]
        out.sort(key=lambda c: (_RANK[c.relation], -c.score))
        return out[: get_settings().overlap_max_candidates]


_index = OverlapIndex()


def get_index() -> OverlapIndex:
    return _index


def index_match(idea_id: str) -> Optional[dict]:
    """The closest duplicate or overlapping idea from the similarity index alone: the same pair score and labels the
    Overlap step uses, without its AI judge. For the reviewer queue when the Overlap step did not run (an idea
    Triage stopped as too vague, or one not reviewed yet). None when nothing is close enough."""
    me = _index.entries.get(idea_id)
    if me is None or not me.text_vec:
        return None
    for c in _index.candidates(me):  # best first: duplicate, then overlapping, by score
        if c.relation in ("duplicate", "overlapping"):
            return {"idea_id": c.entry.id, "similarity": round(c.score, 3), "relation": c.relation, "source": "index"}
    return None


# --------------------------------------------------------------------------- pipeline step

async def index_idea(store: Store, idea: Idea, tri=None) -> Entry:
    """Embed the idea (whole text; plus problem and solution once Triage ran), save and index it."""
    h = text_hash(idea)
    texts = [idea_text(idea)]
    problem = solution = ""
    if tri is not None:
        problem, solution = tri.problem or idea_text(idea), tri.solution or idea_text(idea)
        texts += [problem, solution]
    vectors = await embed(texts)
    entry = Entry(id=idea.id, title=idea.title, department=idea.department, status=idea.status, text_hash=h,
                  text_vec=vectors[0], problem=problem, solution=solution,
                  problem_vec=vectors[1] if tri else None, solution_vec=vectors[2] if tri else None,
                  tags=tag_set(tri.tags) if tri else set())
    parts = (problem, solution, vectors[1], vectors[2]) if tri else None
    await store.save_vectors(idea.id, h, vectors[0], parts)
    if idea.status != "draft":
        get_index().put(entry)
    return entry


JUDGE_INSTRUCTIONS = """
You are the Overlap agent. The relation of each candidate to the new idea is already decided; do not
change it. For each candidate, write:
- overlap_explanation: one sentence on what the two ideas share (problem, users, mechanism).
- key_differences: one sentence on what each covers that the other does not.
Then a summary of at most two sentences for a reviewer. Use each candidate's id exactly as given.
"""


class JudgeItem(BaseModel):
    idea_id: str
    overlap_explanation: str
    key_differences: str


class OverlapJudgement(BaseModel):
    items: list[JudgeItem]
    summary: str = Field(description="At most two sentences.")


def _describe(e: Entry, label: str) -> str:
    return wrap_data(label, f"Title: {e.title}\nProblem: {e.problem or '(see title)'}\nSolution: {e.solution or '(see title)'}")


async def run_overlap(store: Store, me: Entry) -> DuplicateResult:
    cands = get_index().candidates(me)
    if not cands:
        return DuplicateResult(verdict="unique", matches=[], summary="No existing idea overlaps with this one.")

    texts: dict[str, dict] = {}
    todo = []
    for c in cands:
        hit = await store.get_pair(me.id, c.entry.id, me.text_hash, c.entry.text_hash)
        if hit and hit.get("overlap_explanation"):
            texts[c.entry.id] = hit
        else:
            todo.append(c)
    summary = None
    if todo:
        prompt = _describe(me, "new_idea") + "\n\nCandidates:\n" + "\n\n".join(
            f"ID: {c.entry.id}\nRelation: {c.relation}\n{_describe(c.entry, 'candidate')}" for c in todo
        )
        judged = await run_structured("overlap", JUDGE_INSTRUCTIONS, prompt, OverlapJudgement)
        summary = judged.summary.strip()
        for item in judged.items:
            match = next((c for c in todo if c.entry.id == item.idea_id), None)
            if match:
                texts[item.idea_id] = item.model_dump(mode="json")
                await store.save_pair(me.id, item.idea_id, me.text_hash, match.entry.text_hash, texts[item.idea_id])

    matches = [
        DuplicateMatch(
            idea_id=c.entry.id,
            relation=c.relation,
            overlap_explanation=texts.get(c.entry.id, {}).get("overlap_explanation", ""),
            key_differences=texts.get(c.entry.id, {}).get("key_differences", ""),
            recommended_action=ACTION[c.relation],
            title=c.entry.title,
            department=c.entry.department,
            similarity=round(c.score, 3),
            problem_similarity=round(c.problem_sim, 3),
            solution_similarity=round(c.solution_sim, 3),
            tag_overlap=round(c.tag_overlap, 3),
        )
        for c in cands
    ]
    relations = {m.relation for m in matches}
    verdict = "duplicate" if "duplicate" in relations else "overlapping" if "overlapping" in relations else "unique"
    if not summary or len(todo) < len(cands):
        summary = "Overlaps with " + ", ".join(f"{m.idea_id} ({m.relation})" for m in matches) + "."
    return DuplicateResult(verdict=verdict, matches=matches, summary=summary)


# --------------------------------------------------------------------------- live Submit-page check

async def draft_check(draft: IdeaInput, store: Store, k: int = 5, exclude: tuple[str, ...] = ()) -> DraftCheckResult:
    """Embeddings only, against the in-memory index: no model call and no database query."""
    s = get_settings()
    index = get_index()
    index.refresh_soon(store)
    vector = (await embed([idea_text(draft)]))[0]
    hits = [(e, sim) for e, sim in index.live(vector, k, exclude) if sim >= s.draft_min_similarity]
    similar = [DraftDuplicateHit(idea_id=e.id, title=e.title, department=e.department, status=e.status,
                                 similarity=round(sim, 3)) for e, sim in hits]
    likely = bool(similar) and similar[0].similarity >= s.draft_likely_duplicate_similarity
    hint = (f"This looks close to {similar[0].idea_id} ({similar[0].title}). "
            "Consider adding your input to it instead of submitting a new idea.") if likely else None
    return DraftCheckResult(similar_ideas=similar, likely_duplicate=likely, hint=hint)
