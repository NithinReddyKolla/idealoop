# IdeaSphere API (FastAPI)

Python backend for the Angular app. It stores everything in Supabase PostgreSQL
(schema: `app/schema_postgres.sql`, created automatically on first start). No AI runs here: the Angular app scores ideas and finds overlaps
in the browser and sends the results to be stored.

## First-time setup

```powershell
cd c:\Users\chint\idealoop-angular\backend
py -3.13 -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
copy .env.example .env      # paste your Supabase DATABASE_URL
```

## Run

```powershell
# terminal 1: API on http://localhost:8000  (try it at http://localhost:8000/docs)
cd c:\Users\chint\idealoop-angular\backend
.venv\Scripts\activate
uvicorn app.main:app --reload --port 8000

# terminal 2: Angular on http://localhost:4200  (proxy.conf.json forwards /api to port 8000)
cd c:\Users\chint\idealoop-angular
npm start
```

## Endpoints

All under `/api`. Every idea write returns the ideas it changed (same shape as `GET /ideas`).
Who may call each one: **all** = any signed-in user, **rev** = reviewers and the admin, **admin** = the admin,
**team** = the project owner, its team members and reviewers.

| Method | Path | Who | UI action |
|---|---|---|---|
| GET | `/health` | anyone | database check |
| POST | `/auth/login` | anyone | Sign in (name + password) |
| GET / POST | `/auth/demo` | anyone | Demo employee / Demo reviewer buttons (only when `DEMO_LOGINS=true`) |
| GET | `/ideas`, `/ideas/{id}` | all | Idea Library, idea page (drafts only for their author) |
| POST | `/ideas` | all | Submit & get AI review / Save draft |
| PUT | `/ideas/{id}` | owner, rev | Adjust & reshare |
| POST | `/ideas/{id}/answers` | owner, rev | answer an AI follow-up question |
| POST | `/ideas/{id}/evaluations` | owner, rev | Re-run AI evaluation |
| POST | `/ideas/{id}/like` | all | Support (toggles) |
| POST | `/ideas/{id}/links`, `/ideas/{id}/merge` | rev | Link / Merge similar ideas |
| POST | `/ideas/{id}/comments` | all | Discussion |
| POST | `/ideas/{id}/start-review` | owner, rev | Submit for final review / Start review |
| POST | `/ideas/{id}/decision` | rev | Approve, Request changes, Reject, Park |
| PUT | `/ideas/{id}/delivery`, `/ideas/{id}/metrics` | rev | Delivery tracker: Save delivery update |
| GET | `/projects`, `/projects/{id}` | all | Project Portfolio, project page |
| POST | `/projects` | rev | Create project (from approved ideas) |
| PUT | `/projects/{id}` | team | edit status, health, progress, budget |
| POST / PUT / DELETE | `/projects/{id}/tasks[/{taskId}]` | team (assignee may update their task) | Tasks board |
| POST | `/projects/{id}/milestones`, `.../milestones/{mid}/toggle` | team | Milestones |
| POST / PUT | `/projects/{id}/risks[/{riskId}]` | team | Risks |
| GET | `/my-tasks` | all | My Tasks |
| GET | `/people` | all | owner / team / assignee pickers |
| GET | `/dashboard?range=`, `/reports?range=` | all | Dashboard, Analytics & Reports (`1m`, `3m`, `6m`, `12m`) |
| GET | `/notifications` | all | bell and Notifications page |
| POST | `/notifications/read-all`, `/notifications/{nid}/read` | all | Mark as read |
| GET / PUT | `/me` | all | Settings: profile (department, email) |
| PUT | `/me/password` | all | Settings: change password (204) |
| GET / POST | `/admin/users` | admin | Reviewers / Submitters pages |
| PUT | `/admin/users/{id}/password`, `/active` | admin | reset password, disable / enable |

Errors come back as `{"detail": "..."}` with 400 (bad data), 403 (not allowed for this user), 404 (not found),
409 (not allowed in the current state, e.g. a status move outside the workflow) or 422 (missing/invalid fields).

## Code layout

| File | Contents |
|---|---|
| `app/main.py` | FastAPI app, CORS, error handlers, `/health`, serves the built Angular app in production |
| `app/db.py` | PostgreSQL connection (reads `DATABASE_URL` from `.env`) |
| `app/setup.py` | first start: creates the tables (`schema_postgres.sql`), runs upgrades, creates the starting logins |
| `app/auth.py` | password hashing, tokens, `current_user` / `reviewer` / `admin` checks |
| `app/models.py` | SQLAlchemy classes for the tables |
| `app/schemas.py` | request/response shapes (camelCase JSON, matches `src/app/core/models.ts`) |
| `app/services.py` | workflow rules (`ALLOWED` status moves), timeline entries, notifications, serialization |
| `app/routers/ideas.py` | submit, drafts, revise, answers, evaluations, support, links, merges |
| `app/routers/review.py` | comments, start review, decisions |
| `app/routers/delivery.py` | delivery tracker and impact metrics |
| `app/routers/projects.py` | projects, tasks, milestones, risks, my tasks, people |
| `app/routers/insights.py` | dashboard and reports figures |
| `app/routers/notifications.py` | notifications |
| `app/routers/profile.py` | the signed-in user's profile and password |
| `app/routers/auth.py`, `admin.py` | sign in, demo sign-in, user accounts |

Everyone signs in (`/api/auth/login`); there is no public sign-up: the Admin creates Reviewer and Submitter accounts.
