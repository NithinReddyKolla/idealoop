# IdeaLoop AI Service

The AI part of IdeaLoop: review agents, duplicate detection, improvement suggestions, a merge
assistant, execution plans, committee summaries and an assistant chat. It is a standalone FastAPI
service that the team's backend calls over HTTP.

**Stack:** Python 3.12 · FastAPI · [Agno](https://docs.agno.com) agents · Claude (`claude-opus-5-5`) or OpenAI
(`gpt-5-mini`), chosen with `LLM_PROVIDER`, with structured outputs · local embeddings with fastembed (`all-MiniLM-L6-v2`, 384 dimensions).

## What happens when an idea is submitted

```
POST /ideas/{id}/reviews  ->  202 {review_id}
        |
        |  in parallel, each result saved as soon as it finishes
        +-- duplicate    embeddings top-5 -> Claude judges duplicate / overlapping / related, explains how, merge or link
        +-- evaluation   business impact, strategic alignment, innovation, clarity (0-10, each with a rationale)
        +-- feasibility  0-10 in the current scenario: dependencies, risks, blockers, portfolio conflicts
        +-- cost         S/M/L/XL, person-weeks, INR lakh range, recurring cost, cost/effort score 0-10
        +-- improvement  MVP scope, suggestions, success metrics, clarifying questions, refined rewrite
        |
        +-- priority     weighted 0-100 score computed in code (P1-P4), then Claude recommends
                         approved / needs_revision / parked plus an action; a human decides
```

The weights are in `.env` (`WEIGHT_*`). The score is calculated in code from the agents' scores,
not produced by the model, so every number can be traced back to a criterion and its rationale.

"Current scenario" means [idealoop_ai/context/company_profile.md](idealoop_ai/context/company_profile.md), a
**fictional** company profile, because the brief bans real company data. Edit it to change what the
agents treat as strategy, tech stack, budget and constraints.

## Run locally

```bash
python -m venv .venv
.venv\Scripts\activate            # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
copy .env.example .env            # then set ANTHROPIC_API_KEY
uvicorn idealoop_ai.main:app --reload --port 8000
```

- API docs: http://localhost:8000/docs
- The 8 sample ideas are loaded at startup (`SEED_SAMPLE_DATA=true`).
- The first start downloads the embedding model (~90 MB).

**Run the review over the sample data from the command line:**

```bash
python -m scripts.run_samples --similarity      # embeddings only, no API cost
python -m scripts.run_samples IDEA-006 IDEA-008  # selected ideas
python -m scripts.run_samples                    # all 8, ~40 Claude calls; results in output/reviews.json
```

## API contract (for the backend and frontend)

All endpoints except `/health` require `Authorization: Bearer <AI_SERVICE_TOKEN>` when that variable is set.

| Method & path | Purpose | Returns |
|---|---|---|
| `GET /health` | Liveness check | `{status, model, store}` |
| `POST /ideas` | Register an idea and start its review (`start_review: true` by default) | `{idea, review_id}` |
| `PATCH /ideas/{id}` | Update fields, status or `owner_id` (implementation owner); re-embeds on text change | `Idea` |
| `GET /ideas`, `GET /ideas/{id}` | Read ideas | `Idea[]` / `Idea` |
| `POST /ideas/{id}/reviews` | Start a review in the background | **202** `{review_id, idea_id, status}` |
| `GET /reviews/{review_id}` | Review progress and results, one entry per agent | `Review` |
| `GET /ideas/{id}/reviews/latest?view=full\|submitter` | Latest review. **Use `view=submitter` on the submitter's pages** (see Roles) | `Review` / submitter view |
| `POST /drafts/similar` | **Pre-submit** duplicate check; embeddings only (no LLM call), fast enough to run on typing with a debounce | `{similar_ideas[], likely_duplicate, hint}` |
| `POST /merge` `{idea_ids: [...]}` | Merge assistant: one combined idea from overlapping ones | `MergedIdea` |
| `POST /ideas/{id}/execution-plan` | Generate a plan: owner, milestones, KPIs (planned impact) | `ExecutionPlan` |
| `PUT /ideas/{id}/execution-plan` | Save the plan a human accepted (e.g. edited from an assistant draft) | `ExecutionPlan` |
| `GET` / `POST /ideas/{id}/progress` | Implementation progress updates (planned vs realised KPIs) | `ProgressUpdate[]` / `ProgressUpdate` |
| `POST /ideas/{id}/committee-summary` `{comments: [...]}` | Decision brief from the reviewer discussion | `CommitteeSummary` |
| `POST /assistants/submitter/chat` | Submitter assistant (see Roles). Header `X-User-Id` | `ChatResponse` |
| `POST /assistants/reviewer/chat` | Reviewer assistant. Header `X-User-Id` | `ChatResponse` |
| `POST /assistants/owner/chat` | Implementation-owner assistant. Header `X-User-Id` | `ChatResponse` |

## Roles and assistants

There are three assistants, one per role. Each has its own instructions, context and tools. **The
access rules are enforced in code:** a role only gets its own tools, every tool checks ownership,
and chat sessions are tied to one user and one role.

| | Submitter | Reviewer | Implementation owner |
|---|---|---|---|
| Body | `{message, session_id?, idea_id?, draft?}` | `{message, session_id?, idea_id?, comments[]}` | `{message, session_id?, idea_id?}` |
| Sees | **Own** ideas only (`submitted_by`); criterion scores and feedback, **no overall priority, band or AI recommendation**. Other people's ideas: title, department and status only | Everything, including the comment thread the backend attaches | **Own** initiatives (`owner_id`): plan, progress, full review |
| Subagents it calls | duplicate check, Improvement coach and score preview on drafts (low effort); re-run review on own idea | second opinion (one agent re-run at high effort), merge assistant, execution plan, committee summary | progress-update drafter |
| Can change | Own idea text while `draft` / `submitted` / `needs_revision`; start a re-review | **Nothing.** Drafts only | **Nothing.** Drafts only |

`ChatResponse = {session_id, role, reply, review_triggered?, drafts[]}`. `drafts` holds structured
proposals created during the turn (`merge_proposal`, `execution_plan`, `committee_summary`,
`second_opinion`, `progress_update`, `refined_draft`). None of them is applied automatically:
the UI shows them with an Apply button, and applying one goes through the backend's normal
endpoints, e.g. `PUT /ideas/{id}/execution-plan` or `POST /ideas/{id}/progress`.

**Security contract for the backend:**
- Only the backend calls this service, never the browser. The backend checks who the user is, picks
  the assistant endpoint for that user's role, and sends their id in `X-User-Id`.
- That header can be trusted only because `AI_SERVICE_TOKEN` is set. **Set it in every deployed
  environment.**
- In the sample data each idea is submitted by `demo-<department>` (e.g. `demo-dba` owns IDEA-004
  and IDEA-007), so the submitter assistant can be tried out.

A `Review` looks like this. Each card in the UI maps to one entry in `agents`:

```json
{
  "id": "rev_ab12cd34ef56", "idea_id": "IDEA-004", "status": "running",
  "agents": {
    "duplicate":   {"status": "completed", "result": {"verdict": "unique", "matches": [], "summary": "..."}},
    "evaluation":  {"status": "running",   "result": null},
    "feasibility": {"status": "queued"},
    "cost": {}, "improvement": {}, "priority": {}
  }
}
```

Agent `status` goes `queued` -> `running` -> `completed` | `failed` (with `error`). The full result
shapes are the Pydantic models in [idealoop_ai/models.py](idealoop_ai/models.py) and in `/openapi.json`. The
backend team can generate their types from the OpenAPI spec.

## Integration status

- **Storage:** `STORE_BACKEND=memory` for now. All storage goes through [idealoop_ai/store/base.py](idealoop_ai/store/base.py).
  Once the team's Supabase schema is final, a `SupabaseStore` implements the same methods: a pgvector
  `vector(384)` column for embeddings, and an `idea_agent_results` table with one row per agent per review,
  which the frontend watches with Supabase Realtime. The AI tables come as a SQL migration; the team's
  `ideas` table is only read, apart from a submitter's assistant editing their own idea. Execution
  plans and progress updates will move to tables too. Chat history is in memory for now
  (Agno `InMemoryDb`); it moves to Agno's Postgres store pointed at Supabase.
- **Workflow statuses** (Submitted -> Under Review -> Approved / Needs Revision / Parked) belong to
  the backend. The AI only *recommends* a status in `priority.recommended_status`.
- **Comments** for the committee summary are sent in the request body, so the backend stays the
  owner of comments.

## Deploying

The `Dockerfile` bakes the embedding model into the image, so it isn't downloaded on cold start.
Because it needs no PyTorch it fits a small instance. Suggested setup: Railway (backend and AI service as two
services in one project), Vercel for the frontend, Supabase cloud. Set `ANTHROPIC_API_KEY`,
`AI_SERVICE_TOKEN` and `CORS_ORIGINS` on the host.

## Notes

- Model: `claude-opus-5-5`, with effort `medium` for reviews and chat. The server-side refusal
  fallback (`ENABLE_REFUSAL_FALLBACK=true`) re-runs a request on a substitute model if a safety
  classifier declines it.
- One review is 6 Claude calls. A full run over the 8 sample ideas makes about 48.
