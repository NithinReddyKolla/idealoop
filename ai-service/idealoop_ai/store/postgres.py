"""Store backed by the IdeaSphere app's PostgreSQL database (Supabase).

- Ideas, users, follow-up answers and implementations are READ from the app's tables
  ("Ideas", "Users", "IdeaAnswers", "Implementations", "Milestones", "ImpactMetrics"). The app's
  backend stays the only writer of those tables.
- The AI's own data lives in the `ai` schema (embeddings, reviews, artefacts). Supabase exposes only
  `public` through its REST API, so these tables are not reachable with the anon key.
- Embeddings are JSON arrays and similarity is computed in Python: fine for hundreds of ideas, and it
  needs no pgvector. Missing or stale embeddings are (re)computed lazily before each search.
- psycopg runs synchronously in worker threads: Supabase's pooler allows few connections, and this
  avoids Windows' Proactor event-loop limitation of async psycopg.
"""

import asyncio
import hashlib
import json
import logging
from typing import Any, Optional

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool

from idealoop_ai.config import get_settings
from idealoop_ai.models import AgentRun, Idea, IdeaAnswer, Review
from idealoop_ai.store.base import Store

log = logging.getLogger("idealoop.store")

AI_SCHEMA_SQL = """
CREATE SCHEMA IF NOT EXISTS ai;
CREATE TABLE IF NOT EXISTS ai.idea_embeddings (
    idea_code  VARCHAR(15)  PRIMARY KEY,
    text_hash  CHAR(64)     NOT NULL,
    model      VARCHAR(100) NOT NULL,
    vector     JSONB        NOT NULL,
    updated_at TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ai.reviews (
    id          VARCHAR(40) PRIMARY KEY,
    idea_code   VARCHAR(15) NOT NULL,
    status      VARCHAR(12) NOT NULL,
    model       VARCHAR(60) NOT NULL,
    agents      JSONB       NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS ix_ai_reviews_idea ON ai.reviews (idea_code, created_at DESC);
ALTER TABLE ai.reviews ADD COLUMN IF NOT EXISTS input_hash CHAR(64) NULL;
ALTER TABLE ai.reviews ADD COLUMN IF NOT EXISTS kind VARCHAR(12) NOT NULL DEFAULT 'full';
CREATE TABLE IF NOT EXISTS ai.overlap_pairs (
    idea_code  VARCHAR(15) NOT NULL,
    other_code VARCHAR(15) NOT NULL,
    idea_hash  CHAR(64)    NOT NULL,
    other_hash CHAR(64)    NOT NULL,
    verdict    JSONB       NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (idea_code, other_code)
);
-- C5: problem and solution vectors (from Triage) next to the whole-text vector.
ALTER TABLE ai.idea_embeddings ADD COLUMN IF NOT EXISTS problem_text TEXT NULL;
ALTER TABLE ai.idea_embeddings ADD COLUMN IF NOT EXISTS solution_text TEXT NULL;
ALTER TABLE ai.idea_embeddings ADD COLUMN IF NOT EXISTS problem_vector JSONB NULL;
ALTER TABLE ai.idea_embeddings ADD COLUMN IF NOT EXISTS solution_vector JSONB NULL;
-- C2/C8: "needs_clarification" status (widened, never narrowed) and review metadata.
ALTER TABLE ai.reviews ALTER COLUMN status TYPE VARCHAR(24);
ALTER TABLE ai.reviews ADD COLUMN IF NOT EXISTS meta JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE TABLE IF NOT EXISTS ai.artifacts (
    idea_code  VARCHAR(15) NOT NULL,
    kind       VARCHAR(40) NOT NULL,
    payload    JSONB       NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (idea_code, kind)
);
"""

IDEAS_SQL = """
SELECT i."Id" AS pk, i."Code" AS code, i."Title" AS title, i."Department" AS department,
       i."Problem" AS problem, i."Solution" AS solution, i."ExpectedImpact" AS expected_impact,
       i."Status" AS status, i."SubmittedAt" AS submitted_at, i."UpdatedAt" AS updated_at,
       u."Name" AS submitter, o."Name" AS owner
FROM "Ideas" i
JOIN "Users" u ON u."Id" = i."SubmittedById"
LEFT JOIN "Implementations" im ON im."IdeaId" = i."Id"
LEFT JOIN "Users" o ON o."Id" = im."OwnerId"
"""

STATUS_MAP = {
    "Draft": "draft",
    "Submitted": "submitted",
    "Under Review": "under_review",
    "Approved": "approved",
    "Needs Revision": "needs_revision",
    "Rejected": "rejected",
    "Parked": "parked",
}


class IdeasReadOnly(RuntimeError):
    """Ideas are owned by the app backend; change them through its API."""


def description_of(problem: str, solution: str) -> str:
    """Same rule as the Angular app's descriptionOf(): one Description field is stored in both columns."""
    p, s = (problem or "").strip(), (solution or "").strip()
    if not p or s.startswith(p[:1990]):
        return s
    return f"{p}\n\n{s}"


class PostgresStore(Store):
    ideas_writable = False

    def __init__(self, url: str) -> None:
        if not url:
            raise RuntimeError("STORE_BACKEND=postgres needs DATABASE_URL")
        url = url.replace("postgresql+psycopg://", "postgresql://", 1)
        # Small pool: Supabase's session pooler allows only a few connections per project.
        # Supabase's pooler drops idle connections: recycle ours before that (max_idle) and retry a query once
        # on a dropped one (_retrying) instead of checking every connection (+1 round trip per query).
        self._pool = ConnectionPool(
            url, min_size=1, max_size=3, open=False, max_idle=60, max_lifetime=900,
            kwargs={"row_factory": dict_row, "autocommit": True},
        )

    # ------------------------------------------------------------------ plumbing

    async def _run(self, fn, *args):
        return await asyncio.to_thread(fn, *args)

    def _retrying(self, fn):
        """Run fn(conn); once more on a fresh connection if the server dropped the first (the pool discards it)."""
        for attempt in (1, 2):
            conn = None
            try:
                with self._pool.connection() as conn:
                    return fn(conn)
            except psycopg.OperationalError as exc:
                if attempt == 2 or (conn is not None and not conn.closed):
                    raise
                log.warning("Database connection was dropped (%s); retrying once", str(exc).splitlines()[0])

    def _query(self, sql: str, params: Any = None) -> list[dict]:
        return self._retrying(lambda conn: conn.execute(sql, params).fetchall())

    def _exec(self, sql: str, params: Any = None) -> None:
        self._retrying(lambda conn: conn.execute(sql, params))

    async def init(self) -> None:
        def setup():
            self._pool.open(wait=True, timeout=30)
            self._exec(AI_SCHEMA_SQL)

        await self._run(setup)
        log.info("Postgres store ready (ai schema ensured)")

    async def close(self) -> None:
        await self._run(self._pool.close)

    # ------------------------------------------------------------------ ideas

    def _load_ideas(self, where: str = "", params: Any = None) -> list[Idea]:
        rows = self._query(IDEAS_SQL + where + ' ORDER BY i."Id"', params)
        if not rows:
            return []
        answers: dict[int, list[IdeaAnswer]] = {}
        for a in self._answers([r["pk"] for r in rows]):
            answers.setdefault(a["idea"], []).append(IdeaAnswer(question_id=a.get("qid"), question=a["q"], answer=a["a"]))
        ideas = []
        for r in rows:
            description = description_of(r["problem"], r["solution"])
            ideas.append(
                Idea(
                    id=r["code"],
                    title=r["title"],
                    department=r["department"],
                    description=description,
                    expected_impact=r["expected_impact"] or "",
                    status=STATUS_MAP.get(r["status"], "submitted"),
                    submitted_by=r["submitter"],
                    owner_id=r["owner"],
                    created_at=r["submitted_at"],
                    updated_at=r["updated_at"],
                    answers=answers.get(r["pk"], []),
                )
            )
        return ideas

    def _answers(self, pks: list[int]) -> list[dict]:
        base = 'SELECT "IdeaId" AS idea, {qid}"Question" AS q, "Answer" AS a FROM "IdeaAnswers" WHERE "IdeaId" = ANY(%s) ORDER BY "IdeaId", "Seq"'
        try:
            return self._query(base.format(qid='"QuestionId" AS qid, '), (pks,))
        except Exception:  # the app has not added QuestionId yet (schema < 5)
            return self._query(base.format(qid=""), (pks,))

    async def list_ideas(self) -> list[Idea]:
        # Drafts are private to their author and never part of the shared portfolio.
        return await self._run(self._load_ideas, """ WHERE i."Status" <> 'Draft'""")

    async def get_idea(self, idea_id: str) -> Optional[Idea]:
        found = await self._run(self._load_ideas, ' WHERE i."Code" = %s', (idea_id.upper(),))
        return found[0] if found else None

    async def upsert_idea(self, idea: Idea) -> Idea:
        raise IdeasReadOnly("Ideas are owned by the IdeaSphere backend; change them through its API.")

    # ------------------------------------------------------------------ embeddings

    @staticmethod
    def _hash(text: str) -> str:
        return hashlib.sha256(text.encode("utf-8")).hexdigest()

    def _upsert_embeddings(self, rows: list[tuple[str, str, list[float]]]) -> None:
        model = get_settings().embedding_model
        def write(conn):
            with conn.cursor() as cur:
                cur.executemany(
                    "INSERT INTO ai.idea_embeddings (idea_code, text_hash, model, vector) VALUES (%s, %s, %s, %s) "
                    "ON CONFLICT (idea_code) DO UPDATE SET text_hash = EXCLUDED.text_hash, model = EXCLUDED.model, "
                    "vector = EXCLUDED.vector, updated_at = now()",
                    [(code, h, model, Jsonb(vec)) for code, h, vec in rows],
                )

        self._retrying(write)

    async def save_embedding(self, idea_id: str, vector: list[float]) -> None:
        from idealoop_ai.embeddings import idea_text

        idea = await self.get_idea(idea_id)
        if idea is not None:
            await self._run(self._upsert_embeddings, [(idea.id, self._hash(idea_text(idea)), vector)])

    async def _fresh_vectors(self, ideas: list[Idea]) -> dict[str, list[float]]:
        """Embeddings for these ideas, computing any that are missing, stale, or from another model."""
        from idealoop_ai.embeddings import embed, idea_text

        model = get_settings().embedding_model
        stored = {
            r["idea_code"]: r
            for r in await self._run(
                self._query,
                "SELECT idea_code, text_hash, model, vector FROM ai.idea_embeddings WHERE idea_code = ANY(%s)",
                ([i.id for i in ideas],),
            )
        }
        texts = {i.id: idea_text(i) for i in ideas}
        stale = [
            i.id
            for i in ideas
            if i.id not in stored or stored[i.id]["text_hash"] != self._hash(texts[i.id]) or stored[i.id]["model"] != model
        ]
        vectors = {code: row["vector"] for code, row in stored.items() if code not in stale}
        if stale:
            fresh = await embed([texts[c] for c in stale])
            await self._run(self._upsert_embeddings, [(c, self._hash(texts[c]), v) for c, v in zip(stale, fresh)])
            vectors.update(zip(stale, fresh))
        return vectors

    async def search_similar(
        self, vector: list[float], k: int, exclude_ids: tuple[str, ...] = ()
    ) -> list[tuple[Idea, float]]:
        from idealoop_ai.embeddings import cosine

        ideas = [i for i in await self.list_ideas() if i.id not in exclude_ids]
        if not ideas:
            return []
        vectors = await self._fresh_vectors(ideas)
        scored = [(i, cosine(vector, vectors[i.id])) for i in ideas if i.id in vectors]
        scored.sort(key=lambda pair: pair[1], reverse=True)
        return scored[:k]

    # ------------------------------------------------------------------ reviews

    @staticmethod
    def _to_review(row: dict) -> Review:
        return Review(
            id=row["id"],
            idea_id=row["idea_code"],
            status=row["status"],
            model=row["model"],
            agents={name: AgentRun(**run) for name, run in row["agents"].items()},
            created_at=row["created_at"],
            finished_at=row["finished_at"],
            input_hash=(row.get("input_hash") or "").strip() or None,
            kind=row.get("kind") or "full",
            meta=row.get("meta") or {},
        )

    async def create_review(self, review: Review) -> Review:
        agents = {k: v.model_dump(mode="json") for k, v in review.agents.items()}
        await self._run(
            self._exec,
            "INSERT INTO ai.reviews (id, idea_code, status, model, agents, created_at, input_hash, kind, meta) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (review.id, review.idea_id, review.status, review.model, Jsonb(agents), review.created_at,
             review.input_hash, review.kind, Jsonb(review.meta)),
        )
        return review

    async def update_agent_run(self, review_id: str, run: AgentRun) -> None:
        # jsonb_set updates one agent atomically, so parallel agents never overwrite each other.
        await self._run(
            self._exec,
            "UPDATE ai.reviews SET agents = jsonb_set(agents, %s, %s) WHERE id = %s",
            ([run.agent], Jsonb(run.model_dump(mode="json")), review_id),
        )

    async def update_agent_runs(self, review_id: str, runs: list[AgentRun]) -> None:
        # `||` merges the given agents into the JSON object in one statement; other agents are untouched.
        if runs:
            await self._run(
                self._exec,
                "UPDATE ai.reviews SET agents = agents || %s WHERE id = %s",
                (Jsonb({r.agent: r.model_dump(mode="json") for r in runs}), review_id),
            )

    async def update_review(self, review_id: str, **fields: Any) -> None:
        allowed = {k: (Jsonb(v) if k == "meta" else v) for k, v in fields.items() if k in ("status", "finished_at", "meta")}
        if not allowed:
            return
        sets = ", ".join(f"{k} = %s" for k in allowed)
        await self._run(self._exec, f"UPDATE ai.reviews SET {sets} WHERE id = %s", (*allowed.values(), review_id))

    async def get_review(self, review_id: str) -> Optional[Review]:
        rows = await self._run(self._query, "SELECT * FROM ai.reviews WHERE id = %s", (review_id,))
        return self._to_review(rows[0]) if rows else None

    async def latest_review(self, idea_id: str) -> Optional[Review]:
        rows = await self._run(
            self._query,
            "SELECT * FROM ai.reviews WHERE idea_code = %s ORDER BY created_at DESC LIMIT 1",
            (idea_id.upper(),),
        )
        return self._to_review(rows[0]) if rows else None

    async def fail_interrupted(self) -> int:
        rows = await self._run(
            self._query,
            "UPDATE ai.reviews SET status = 'failed', finished_at = now() "
            "WHERE status IN ('queued', 'running') RETURNING id",
        )
        return len(rows)

    async def recent_reviews(self, idea_id: str, limit: int = 5) -> list[Review]:
        rows = await self._run(
            self._query,
            "SELECT * FROM ai.reviews WHERE idea_code = %s ORDER BY created_at DESC LIMIT %s",
            (idea_id.upper(), limit),
        )
        return [self._to_review(r) for r in rows]

    async def settled_reviews(self) -> dict[str, Review]:
        # Only the agents the score, recommendation and closest match need, without their usage logs:
        # the full rows are several times larger, and every byte crosses to Sydney.
        rows = await self._run(
            self._query,
            "WITH latest AS ("
            "  SELECT DISTINCT ON (idea_code) id FROM ai.reviews"
            "  WHERE kind <> 'check' AND status IN ('completed', 'needs_clarification')"
            "  ORDER BY idea_code, created_at DESC) "
            "SELECT r.id, r.idea_code, r.status, r.model, r.created_at, r.finished_at, r.input_hash, r.kind, "
            "  '{}'::jsonb AS meta, "
            "  COALESCE((SELECT jsonb_object_agg(k, v - 'usage') FROM jsonb_each(r.agents) AS e(k, v)"
            "    WHERE k IN ('assess', 'evaluation', 'feasibility', 'cost', 'priority', 'overlap', 'duplicate')), '{}'::jsonb) AS agents "
            "FROM ai.reviews r JOIN latest USING (id)",
        )
        return {r["idea_code"]: self._to_review(r) for r in rows}

    # ------------------------------------------------------------------ overlap vectors (C5)

    async def load_vectors(self) -> dict[str, dict[str, Any]]:
        rows = await self._run(
            self._query,
            "SELECT idea_code, text_hash, model, vector, problem_text, solution_text, problem_vector, solution_vector "
            "FROM ai.idea_embeddings",
        )
        return {r["idea_code"]: {**r, "text_hash": (r["text_hash"] or "").strip()} for r in rows}

    def _save_parts(self, code: str, problem: str, solution: str, pv: list[float], sv: list[float]) -> None:
        self._exec(
            "UPDATE ai.idea_embeddings SET problem_text = %s, solution_text = %s, problem_vector = %s, "
            "solution_vector = %s, updated_at = now() WHERE idea_code = %s",
            (problem, solution, Jsonb(pv), Jsonb(sv), code.upper()),
        )

    async def save_vectors(self, idea_id: str, text_hash: str, text_vec: list[float],
                           parts: Optional[tuple[str, str, list[float], list[float]]] = None) -> None:
        await self._run(self._upsert_embeddings, [(idea_id.upper(), text_hash, text_vec)])
        if parts:
            await self._run(self._save_parts, idea_id, *parts)

    async def idea_tags(self) -> dict[str, dict[str, list[str]]]:
        try:
            rows = await self._run(
                self._query,
                'SELECT i."Code" AS code, t."Facet" AS facet, t."Slug" AS slug FROM "IdeaTags" it '
                'JOIN "Ideas" i ON i."Id" = it."IdeaId" JOIN "Tags" t ON t."Id" = it."TagId" '
                """WHERE NOT it."Removed" AND t."Status" = 'active'""",
            )
        except Exception:  # tags not created yet
            return {}
        out: dict[str, dict[str, list[str]]] = {}
        for r in rows:
            out.setdefault(r["code"], {}).setdefault(r["facet"], []).append(r["slug"])
        return out

    # ------------------------------------------------------------------ overlap pair cache (A4)

    async def get_pair(self, idea_id: str, other_id: str, idea_hash: str, other_hash: str) -> Optional[dict[str, Any]]:
        rows = await self._run(
            self._query,
            "SELECT verdict FROM ai.overlap_pairs WHERE idea_code = %s AND other_code = %s AND idea_hash = %s AND other_hash = %s",
            (idea_id.upper(), other_id.upper(), idea_hash, other_hash),
        )
        return rows[0]["verdict"] if rows else None

    async def save_pair(self, idea_id: str, other_id: str, idea_hash: str, other_hash: str, verdict: dict[str, Any]) -> None:
        await self._run(
            self._exec,
            "INSERT INTO ai.overlap_pairs (idea_code, other_code, idea_hash, other_hash, verdict) VALUES (%s, %s, %s, %s, %s) "
            "ON CONFLICT (idea_code, other_code) DO UPDATE SET idea_hash = EXCLUDED.idea_hash, "
            "other_hash = EXCLUDED.other_hash, verdict = EXCLUDED.verdict, created_at = now()",
            (idea_id.upper(), other_id.upper(), idea_hash, other_hash, Jsonb(verdict)),
        )

    # ------------------------------------------------------------------ artefacts

    async def save_artifact(self, idea_id: str, kind: str, payload: dict[str, Any]) -> None:
        await self._run(
            self._exec,
            "INSERT INTO ai.artifacts (idea_code, kind, payload) VALUES (%s, %s, %s) "
            "ON CONFLICT (idea_code, kind) DO UPDATE SET payload = EXCLUDED.payload, updated_at = now()",
            (idea_id.upper(), kind, Jsonb(payload)),
        )

    async def get_artifact(self, idea_id: str, kind: str) -> Optional[dict[str, Any]]:
        rows = await self._run(
            self._query, "SELECT payload FROM ai.artifacts WHERE idea_code = %s AND kind = %s", (idea_id.upper(), kind)
        )
        return rows[0]["payload"] if rows else None

    # ------------------------------------------------------------------ tags (read from the app)

    async def list_tags(self) -> Optional[list[dict[str, Any]]]:
        try:
            rows = await self._run(
                self._query,
                """SELECT "Slug" AS slug, "Label" AS label, "Facet" AS facet FROM "Tags" WHERE "Status" = 'active' ORDER BY "Id\"""",
            )
        except Exception:  # the app has not created the table yet
            return None
        return rows or None

    # ------------------------------------------------------------------ delivery (read from the app)

    def _delivery(self, code: str) -> Optional[dict[str, Any]]:
        impl = self._query(
            'SELECT im."IdeaId" AS pk, im."Status" AS status, im."Resources" AS resources, im."Duration" AS duration, '
            'im."Period" AS period, im."TargetDate" AS target_date, o."Name" AS owner '
            'FROM "Implementations" im JOIN "Ideas" i ON i."Id" = im."IdeaId" JOIN "Users" o ON o."Id" = im."OwnerId" '
            'WHERE i."Code" = %s',
            (code,),
        )
        if not impl:
            return None
        d = impl[0]
        milestones = self._query(
            'SELECT "Name" AS name, "DueDate" AS due, "IsDone" AS done FROM "Milestones" WHERE "IdeaId" = %s ORDER BY "SortOrder"',
            (d["pk"],),
        )
        metrics = self._query(
            'SELECT "Name" AS name, "Unit" AS unit, "PlannedValue" AS planned, "ActualValue" AS actual '
            'FROM "ImpactMetrics" WHERE "IdeaId" = %s ORDER BY "SortOrder"',
            (d["pk"],),
        )
        d.pop("pk")
        d["milestones"] = milestones
        d["metrics"] = [{**m, "planned": float(m["planned"]), "actual": float(m["actual"])} for m in metrics]
        return json.loads(json.dumps(d, default=str))

    async def get_delivery(self, idea_id: str) -> Optional[dict[str, Any]]:
        return await self._run(self._delivery, idea_id.upper())
