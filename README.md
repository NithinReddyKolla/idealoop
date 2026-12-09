# IdeaSphere — Innovation Management

InnovateX 2026 entry: an innovation platform that takes an employee idea from submission through
AI evaluation, overlap detection, refinement and committee review, then into a delivery project with
tasks, milestones, risks, budget and measured impact.

* **Front end:** Angular 19 (standalone components, signals, `@if` / `@for`, `OnPush`, lazy-loaded pages).
* **Back end:** Python FastAPI in [`backend/`](backend/README.md), Supabase PostgreSQL.
* **AI:** the built-in IdeaSphere AI runs in the browser (`src/app/core/engine.ts`, `scorecard.ts`):
  six-criterion scorecard, TF-IDF + concept overlap detection, follow-up questions and suggestions.
  No idea text is sent to an outside AI service; the API stores the results.

## Run it locally

Set up the API once (see [backend/README.md](backend/README.md)), then:

```powershell
# terminal 1: API on http://localhost:8000
cd backend
.venv\Scripts\activate
uvicorn app.main:app --reload --port 8000

# terminal 2: Angular on http://localhost:4200 (proxy.conf.json forwards /api to port 8000)
npm install
npm start
```

`npm run build` makes the production build in `dist/`; in production FastAPI serves it.
Hosting: see [DEPLOY.md](DEPLOY.md) (Render + Supabase).

## Accounts

There is no public sign-up. The `Admin` account creates Reviewer and Submitter accounts
(sidebar: *User accounts*). With `DEMO_LOGINS=true` the login page also shows **Demo employee** and
**Demo reviewer** buttons.

## Pages

| Route | Who | What it covers |
|---|---|---|
| `/login` | anyone | Employee and Admin / Reviewer sign-in, demo buttons |
| `/dashboard` | all | KPIs, idea status donut, pipeline, recent activity, recent ideas, project health |
| `/ideas` | all | Idea Library: cards or table, filters, search, support |
| `/ideas/new` | all | Submit an idea with a live AI panel (score, checklist, overlaps); save as draft |
| `/ideas/:id` | all | Idea page: AI evaluation, follow-up chat, suggestions, discussion, similar ideas, timeline |
| `/review`, `/review/:id` | reviewers | Review queue and workspace: decide with a rationale, link / merge, create project, delivery tracker |
| `/projects`, `/projects/:id` | all | Portfolio and project page: tasks board, milestones, risks, team & budget, activity |
| `/tasks` | all | Tasks assigned to me across projects |
| `/reports` | all | Trends, project performance, contributors, departments, criteria, planned vs actual, CSV export |
| `/notifications` | all | Notifications by type |
| `/settings` | all | Profile, password, AI engine info |
| `/admin/reviewers`, `/admin/submitters` | admin | Create accounts, reset passwords, disable / enable |

The AI assistant (bottom-right button) answers questions about the ideas and projects on screen.

## Project structure

```
src/
  index.html, styles.css            page shell and all global styles
  app/
    app.component.ts                shell when signed in, otherwise the login page; toasts, tooltip
    app.routes.ts, app.config.ts    lazy routes with role guards; HTTP client and auth interceptor
    core/
      api.service.ts                every API call
      idea-store.service.ts         signal store for ideas, projects and people
      notifications.service.ts      bell and notifications (polls every minute)
      auth.ts, auth.service.ts      session, guards, token interceptor
      engine.ts, scorecard.ts       IdeaSphere AI: scoring, overlaps, follow-ups, suggestions
      assistant.ts                  answers for the AI assistant panel
      models.ts, format.ts, date.ts types, colours, number and date formatting
    layout/                         shell (sidebar, top bar, search, bell), assistant panel
    ui/                             icons, avatar, pills, modal, confirm, tooltip, SVG charts
    pages/                          login, dashboard, ideas, review, projects, tasks, reports,
                                    notifications, settings, admin
backend/                            FastAPI API (see backend/README.md)
```

## Data note

Ideas, names and figures in the demo are invented; no real company, employee or client data is used.
