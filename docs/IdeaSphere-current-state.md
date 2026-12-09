# IdeaSphere / IdeaLoop AI: how the application works today

Snapshot of 9 December 2026: branch `feat/claude-ai-integration` of the team repo, plus the separate AI
service. It describes what exists, not what should exist. Section 9 lists the problems already noticed.

---

## 1. What this is

**InnovateX 2026 hackathon entry.** The brief: build an end-to-end innovation platform that takes an employee idea from
submission through evaluation, refinement, discussion and approval to measurable business impact, and is
"not just an AI chatbot that scores ideas". The five minimum capabilities, each of which must be
demonstrated on the organisers' sample data, are:

1. AI-powered idea evaluation and scoring, with a concise rationale per criterion (feasibility, business impact,
   cost/effort, strategic alignment) instead of a black-box number.
2. Duplicate and overlap detection, before or after submission. It must explain *how* ideas overlap and help
   merge or link them.
3. AI-generated improvement suggestions (scope an MVP, edge cases and risks, success metrics).
4. A review workflow with comments and decisions: Submitted → Under Review → Approved / Needs Revision / Parked.
5. Implementation tracking and an impact dashboard: owners, milestones, status, planned vs realised impact.

Extra credit goes to smart UX, clever architecture and original product ideas. Only fictional sample data
may be used.

**The sample data** is 8 ideas, each with `id, title, department, description, expected_impact`. They are
designed to test the AI:
- IDEA-001, 002 and 003 all describe booking or locking shared staging environments (Slack bot, Teams
  calendar, CI/CD lock). They are an overlap cluster.
- 004 is an AI database-migration reviewer.
- 005 syncs leave records with billing.
- 006 is "Free coffee machine on 3rd floor": low strategic value.
- 007 is PII masking for lower environments: compliance.
- 008 is "App Idea: use AI to write unit tests for old code. Impact: faster coding": deliberately vague.

---

## 2. Architecture

```
Browser (Angular 19)
   │  /api/...  (JWT-like token in localStorage)
   ▼
App backend (FastAPI, "IdeaSphere API")  ──── SQL ───►  Supabase PostgreSQL  (public schema: app tables)
   │  /api/ai/... checks role and ownership                         ▲
   │  then calls, with a shared service token + X-User-Id           │ reads app tables
   ▼                                                                │ writes only the `ai` schema
AI service (FastAPI + Agno agents)  ────────────────────────────────┘
   ├─ LLM: OpenAI gpt-5-mini today (LLM_PROVIDER=openai); Claude (claude-opus-5-5) via one setting
   └─ Embeddings: local fastembed all-MiniLM-L6-v2 (384-dim), no API key
```

- **Two repos/folders.**
  - `idealoop/` is the team app: Angular frontend and FastAPI backend.
  - `ai-service/` is the AI service, built separately and plugged in.
- **The browser never calls the AI service.** The backend authenticates the user, applies the role rules, and
  forwards the request with the user's name in `X-User-Id`.
- **The AI service reads ideas straight from the app's tables:** `Ideas`, `Users`, `IdeaAnswers` and
  `Implementations`/`Milestones`/`ImpactMetrics`. It writes only to its own schema:
  - `ai.idea_embeddings`: one vector per idea, recomputed when the text changes;
  - `ai.reviews`: one row per review run, with a JSON blob holding each agent's status and result;
  - `ai.artifacts`: drafts such as merge proposals, execution plans and committee summaries.
- **Two "AI"s exist at once.** That is a key source of confusion; see §9.
  - The original rules-based engine runs in the browser (`core/engine.ts`, `core/scorecard.ts`): keyword
    concepts, a TF-IDF similarity score, a six-criterion scorecard and canned suggestions. The backend stores
    its score as `Ideas.OverallScore`.
  - The real LLM agents in the AI service now drive the idea page, the review workspace, the assistant and the
    pre-submit duplicate check.
- **Latency:** Supabase is in the Sydney region, about 275 ms per query from the dev machine. Each API call
  makes several queries, so locally a call takes 1.5–4 s. That is network distance, not the code.

---

## 3. Roles and permissions

| Role | Who | Can |
|---|---|---|
| **Submitter** ("Employee") | any employee | Submit, edit and reshare their own ideas; answer follow-up questions; comment and support any idea; see their own ideas' AI review in the *submitter view* |
| **Reviewer** | committee member | Everything a submitter can, plus: review queue, decisions, link/merge, create projects, delivery tracker, the full AI review, reviewer assistant and reviewer AI drafts |
| **Admin** | one account | Everything a reviewer can, plus creating, disabling and resetting Reviewer and Submitter accounts. There is no public sign-up |
| **Implementation owner** | not a login role: the person set as owner when an idea is approved | Gets the delivery assistant for that idea |

**AI visibility rules** (decided earlier, enforced in code in the backend and again in the AI service):
- **Submitters, on their own ideas:** they see per-criterion scores and feedback, but **not** the overall
  priority score, the P1–P4 band, or the AI's recommended decision. The reasons: they shouldn't game the
  ranking, and the AI shouldn't pre-empt the committee.
- **Submitters, on other people's ideas:** they see only title, department and status. No descriptions,
  no reviews.
- **Reviewers** see everything.
- **The AI only recommends.** Humans make every status change.
- **Reviewer AI features are draft-only.** They never post, edit or change status by themselves.

**Demo logins:** with `DEMO_LOGINS=true`, the login page shows "Demo employee" (account `Submitter`) and
"Demo reviewer" (account `Reviewer`) buttons.

---

## 4. Idea lifecycle (status workflow)

Statuses are Draft, Submitted, Under Review, Approved, Needs Revision, Rejected and Parked. Only the backend
changes them. The allowed moves are:

| From | Allowed next |
|---|---|
| Draft | Under Review ("Submit for final review") |
| Submitted | Under Review, Rejected, Parked |
| Under Review | Approved, Needs Revision, Rejected, Parked |
| Needs Revision | Submitted (on reshare), Under Review, Rejected, Parked |
| Rejected | Under Review, Parked |
| Parked | Under Review, Rejected |
| Approved | Parked only |

**What a decision does** (`POST /ideas/{id}/decision`, reviewers only):
- **Rationale:** required for everything except Approve.
- **Auto "Review started":** if the idea isn't Under Review yet, that step is logged automatically.
- **Every decision:**
  - sets the status;
  - stores the rationale;
  - posts a "Decision" comment;
  - notifies the submitter.
- **On Approve (first time only):**
  - Creates an *Implementation*: owner defaults to the submitter, status "Not started", target date today + 56 days.
  - Adds 4 fixed milestones: Requirements (+14 d), Prototype (+28 d), Pilot (+42 d), Rollout (+56 d).
  - Adds 2 fixed impact metrics: "Hours saved / month", planned 20; "Teams onboarded", planned 4.
  - **Does not create a project.** Projects are created separately by a reviewer. Project creation doesn't
    check that the linked ideas are Approved.

**Merge** (a reviewer, from "Similar ideas"): the idea is parked, points at the target with `mergedInto`, both
are linked, and an AI-role comment is posted on the target. A merge never combines the text of the two
ideas. The AI's "Draft a merged idea" is a separate, copy-only draft.

---

## 5. The AI service

### 5.1 The review pipeline (runs on every trigger, see 5.3)

```
POST review  →  202 immediately, then in the background:

  in parallel:
    duplicate    embed the idea → top-5 similar ideas (cosine ≥ 0.30) → LLM judges each one:
                 duplicate / overlapping / related / unrelated, how they overlap, key differences,
                 and merge / link / none
    evaluation   business impact, strategic alignment, innovation, clarity  (0–10, each with a rationale)
                 + aligned company priorities, strengths, concerns, summary
    feasibility  feasibility 0–10, complexity, dependencies, risks (severity + mitigation), blockers,
                 conflicts with existing portfolio ideas
    cost         cost/effort 0–10 (10 = cheap), size S/M/L/XL, person-week range, INR lakh range,
                 recurring cost, roles, assumptions
    improvement  needs_clarification flag, clarifying questions, MVP scope, out-of-scope items,
                 suggestions (area tags: scope/risk/metrics/edge_case/stakeholders/clarity/merge),
                 success metrics (baseline → target), a refined title/description/impact rewrite

  then:
    priority     weighted 0–100 score COMPUTED IN CODE from the scores above, then banded:
                   business impact 0.30, strategic alignment 0.25, feasibility 0.20, cost/effort 0.15, clarity 0.10
                   P1 ≥ 75, P2 ≥ 60, P3 ≥ 45, P4 below
                 → the LLM recommends approved / needs_revision / parked plus an action
                   (proceed, merge_with_existing, clarify_and_resubmit, route_elsewhere, park),
                   merge targets, a rationale, next steps and a confidence level
```

**How the agents run:**
- **Six LLM calls per review** (5 + 1). With gpt-5-mini, a review takes about 45–60 s.
- **Progressive results:** each agent's result is written to `ai.reviews` as soon as it finishes, and the UI
  polls every 3 s, so the cards fill in one by one.
- **Failure isolation:** one failing agent doesn't stop the others. Priority is skipped if any upstream agent failed.
- **Context:** every agent gets a **fictional company profile** ("Northwind Systems": 1,200-person IT services
  firm, Hyderabad). It covers strategic priorities in order (engineering productivity, compliance/data privacy,
  cloud cost, billing accuracy, responsible AI), the tech landscape (Teams is official and Slack is legacy;
  Azure, AKS, Azure DevOps), constraints (an INR 15 lakh fund limit per idea, a 6-person tools team, INR 1.2
  lakh per person-week, InfoSec review for anything touching customer data), and what "good" looks like.
  Feasibility and improvement also see a list of the other ideas.
- **Idea text the AI reads:**
  - The app stores one "Description" in both `Problem` and `Solution`; the AI reads them combined.
  - Expected impact is added.
  - **All follow-up answers** are appended as Q/A pairs.

### 5.2 Other AI capabilities

| Capability | How | Used where |
|---|---|---|
| Pre-submit duplicate check | Embeddings only, no LLM; about 1–4 s here because of DB latency. Flags "likely duplicate" at similarity ≥ 0.45. On the sample data, the staging cluster scores 0.45–0.51 and everything else ≤ 0.40 | Submit page |
| Merge assistant | LLM drafts one combined idea from 2+ ideas: what was taken from each, conflicts resolved, how to credit the submitters | Review workspace → Similar ideas → "Draft a merged idea" |
| Committee summary | LLM summarises the discussion thread: consensus, for, against, open questions, disagreements, a leaning, a decision brief | Review workspace → Discussion → "Summarise" |
| Execution plan | LLM drafts owner role, team, milestones, KPIs, risks, first-week actions | API and reviewer assistant only; no UI button yet |
| Progress update | LLM turns an owner's rough notes into a structured status update against the plan | Owner assistant only |
| Second opinion | Re-runs one agent at higher reasoning effort, without overwriting the review | Reviewer assistant only |

### 5.3 What triggers a full review today

The backend starts a full 6-agent review in the background on each of these:
1. Submitting a new idea (not a draft).
2. "Adjust & reshare" (an edit creates a new revision).
3. **Every answer to an AI follow-up question.** This is why it "reviews after each question".
4. A draft being sent to review for the first time.
5. Manually: the "Re-run" button (author or reviewer), or the submitter assistant's "resubmit for review" tool.

Each run is a new row in `ai.reviews`. The UI always shows the latest run.

### 5.4 Assistants (floating chat button, bottom-right)

**Which assistant you get** is picked from your role and the page you're on:

| Mode | Who gets it | Context | Tools |
|---|---|---|---|
| **Idea coach** (submitter) | Submitters | Their own ideas. If they're on one of their own idea pages, that idea is in scope | list my ideas, get my idea's feedback (submitter view), check for similar ideas, coach a draft (improvement agent), preview scores (evaluation agent), suggest an edit to my idea (returns a draft edit, because the app owns the idea), re-run my review |
| **Review analyst** (reviewer) | Reviewers and Admin | Everything. On an idea page, the idea plus its comment thread | list ideas by priority, search, get the full review, compare ideas, second opinion, draft merge, draft execution plan, summarise the discussion |
| **Delivery assistant** (owner) | Anyone who is the implementation owner of the idea on screen | Their initiatives: milestones, planned vs actual metrics, plan | list my initiatives, get an initiative, draft a progress update |

**How the chat behaves:**
- **Memory:** chat history is kept in memory per user, role and idea. It is lost when the AI service restarts.
- **Drafts:** the assistant can return structured "drafts" (merge proposal, plan, summary and so on). The chat shows
  them as collapsible text. Nothing is applied automatically, and there are no Apply buttons yet.
- **Fallback:** if the AI service is down, the old rules-based canned answers are used instead.

---

## 6. End-to-end flows

### 6.1 Submitter
1. **Submit page:** types a title, department and description.
   - The right-hand panel updates live as they type: the rules-based score ring, checklist, tips and question,
     plus the semantic "similar existing ideas" from the AI service. If it's a likely duplicate, a red callout
     says "Consider commenting on or extending it".
2. **"Submit & get AI review"** (or "Save draft").
   - The idea is saved as Submitted, reviewers are notified, and the backend starts the AI review.
   - The user lands on the idea page, which shows the agents running and then the results.
3. **Reads the feedback**:
   - criterion scores with rationale;
   - improvements: MVP, suggestions, success metrics, suggested rewrite;
   - cost and feasibility;
   - similar ideas (title, department and status only).
4. **Answers the "AI follow-up" question.** This is Claude's first unanswered clarifying question.
   - Each answer saves and triggers a full re-review.
   - The next clarifying question then comes from the new review.
5. **Optionally "Adjust & reshare":** edits the text, creating revision v2 and a new review.
6. **Optionally "Submit for final review":** moves the idea to Under Review.
7. **Gets notified of the decision:**
   - On Needs Revision, they edit and reshare, and the idea goes back to Submitted.
   - On Approved, they may become the implementation owner and see the delivery tracker data.

### 6.2 Reviewer
1. **Opens the queue:** the Review queue (pending tab), or the dashboard's pending KPI.
2. **Opens the workspace** for an idea:
   - reads the description and answers;
   - reads the AI review: agent progress, priority ring and band, criteria, and Claude's recommendation with
     rationale and next steps;
   - can click "Use as rationale" to copy the recommendation into the decision box.
3. **Checks similar ideas:** the AI explains each overlap.
   - Link, or Merge into another idea.
   - Or "Draft a merged idea" to see a combined proposal.
4. **Discusses:** posts comments; "Summarise" gives a decision brief.
5. **Decides:** Approve, Request changes, Reject or Park. Everything except Approve needs a rationale.
6. **On Approve:**
   - The delivery tracker appears: owner, status, milestone checklist, planned vs actual metrics.
   - "Create project" opens the project drawer, where they create a delivery project (tasks, milestones, risks,
     budget, team).
7. **Can ask the review analyst** things like "top P1 ideas", "which ideas overlap", "second opinion on
   feasibility".

### 6.3 Implementation owner / project team
1. **Approved idea → delivery tracker** (reviewers edit this): milestones and planned vs actual metrics.
2. **Projects:**
   - task board (drag and drop), milestones, risks, team and budget, activity;
   - members and the owner can edit;
   - My Tasks lists assigned tasks across projects.
3. **Delivery assistant:** "Are we on track?", "Planned vs actual", "Draft this week's update".

---

## 7. Screen by screen

### Shell (every signed-in page)
- **Sidebar:**
  - Dashboard, Ideas, Reviews (reviewers only, with a pending-count badge), Projects, My Tasks, Reports, Settings.
  - Admin only: User accounts → Reviewers, Submitters.
  - Footer: a "Submit Idea" button and a me-card (Profile, Notifications, Sign out).
- **Top bar:**
  - In-browser search over ideas and projects.
  - Bell: latest 7 notifications, mark all as read. Refreshes on every navigation and every 60 s.
  - Avatar.
- **Floating AI assistant button**, bottom-right.

### Login `/login`
- **Left:** hero.
- **Right:** tabs Employee | Admin / Reviewer, name and password, demo buttons.
- **No sign-up.**

### Dashboard `/dashboard` (all; submitters see only their own ideas and projects)
- **Range:** a 1m / 3m / 6m / 12m selector.
- **KPIs:** total ideas, pending review, approved, active projects.
- **Charts:** status donut, pipeline bars, recent activity.
- **Recent ideas table:** includes an "AI score" column. That is the **rules-based** stored score.
- **Project health.**

### Idea Library `/ideas` (all)
- **Filters:** department, status, "My drafts", sort (newest, most supported, highest AI score), "My ideas",
  search, cards/table toggle.
- **Score:** cards and table show "AI x/10". That is the **rules-based score computed in the browser**, and
  submitters see it too.
- **Support:** a like button.

### Submit idea `/ideas/new` (all)
- **Left: the form.** Title, Department, Description (≤ 500 words), Save draft, Submit & get AI review.
- **Right: "AI Assistant · Live"** (mixed sources):
  - Rules-based live score ring and "criteria need more detail".
  - Rules-based checklist: title 3+ words, 20+ words, measurable outcome, cost estimate, linked priority.
  - Rules-based suggested improvements (3).
  - Rules-based "AI asks" question.
  - **AI-service** semantic similar ideas (top 3 with %), with a red "likely duplicate" hint. The rules-based
    similar list is shown only if the AI service is down.
- **Below:** a static "What makes a strong idea?" card.

### Idea page `/ideas/:id` (all; the AI cards only for the author and reviewers)
- **Header:**
  - Title, status, version, author, department, date, id.
  - Buttons: Support, Adjust & reshare (owner or reviewer while editable), Review workspace (reviewers),
    Submit for final review (author).
  - Callouts: merged into X, committee decision with rationale, "this is a draft".
- **Main column (left):**
  1. *Idea details:* description, linked ideas.
  2. *AI follow-up:* a chat of past Q&A. The AI's next message is Claude's first unanswered clarifying question.
     The reply box saves an answer and triggers a full re-review.
  3. *Discussion:* the comment thread.
- **Side column (right), stacked cards:**
  1. *Claude AI review:*
     - Agent progress chips (Duplicates, Evaluation, Feasibility, Cost & effort, Improvements, Priority).
     - Reviewers only: priority ring with "Priority P2 · 73/100".
     - Six criterion bars, each with its rationale printed underneath: Business impact, Strategic alignment,
       Feasibility, Cost effectiveness, Innovation, Clarity.
     - An evaluation summary and a Re-run button.
  2. *Suggested improvements:*
     - A "needs clarification" callout.
     - MVP scope.
     - 3–6 suggestions with area tags.
     - Success metrics.
     - A collapsible "Suggested rewrite".
  3. *Cost & feasibility:*
     - Effort size, person-weeks and INR range tags, plus a summary.
     - Recurring cost.
     - Feasibility complexity and summary, blockers, risks with severity and mitigation, dependency tags,
       and portfolio conflicts (reviewers only).
  4. *Similar ideas* (not on drafts):
     - The AI summary.
     - Each match: id, title, department, status, relation → action, overlap text, differences, similarity %.
       Overlap text and differences are reviewers only.
     - Reviewers also get Link, "Merge into" and "Draft a merged idea" (opens a modal).
  5. *Linked projects*, if any.
  6. *Activity timeline.*
- **Non-author submitters** see one card saying the AI review is shared with the author and the committee.

### Review queue `/review` (reviewers)
- **Tabs:** Pending, Needs revision, Approved, Rejected, Parked, All.
- **Sort:** newest, highest AI score, most supported.
- **Each row:** shows the **rules-based** "x/10" score, plus quick Approve/Reject that open a decision dialog.

### Review workspace `/review/:id` (reviewers)
- **Header:** title, status, submitter, date, department, id, version; "Author view" and "Create project" buttons.
- **Row 1 (3 columns):**
  - *Left:* department, description, answers to the AI follow-up.
  - *Middle:*
    - The Claude AI review in compact form: chips, priority ring, six criterion bars with rationale on hover.
    - **Claude's recommendation** callout: recommended status, action, confidence, rationale, merge targets,
      next steps, and a "Use as rationale" button.
    - The decision box: rationale textarea, then Approve / Request changes / Reject / Park, plus Start review.
  - *Right:* review history timeline, linked projects.
- **Row 2:**
  - *Committee discussion:* a "Summarise" button shows Claude's decision brief above the thread.
  - *Similar ideas:* the Claude version with link, merge and merge-draft.
- **Row 3:** *Improvements for the author* | *Cost & feasibility*.
- **Row 4 (Approved only):** the delivery tracker:
  - owner, status, resources, duration, milestone checklist;
  - planned vs realised metrics, with a period selector.

### Projects `/projects` and `/projects/:id` (all; edits by reviewers, the owner and team)
- **Portfolio:**
  - KPIs: total, on track, budget, completed.
  - A tabbed table: status, health, progress, budget, target date.
  - "Create project" for reviewers.
- **Project page tabs:**
  - Overview: progress, budget and days-left rings, milestone stepper, progress trend, task summary, risks,
    activity, success metrics and ROI, source ideas.
  - Tasks: a drag-and-drop kanban.
  - Milestones.
  - Risks: a High risk notifies reviewers.
  - Team & budget: role allocation, cost breakdown.
  - Activity.
- **Create-project drawer:**
  - Linked ideas, sorted by the rules-based score.
  - Name, description, owner, department, dates, status, duration, team.
  - Role hours and a budget (labor, infra, tooling, contingency).
  - Success metrics, ROI.
  - Creating it adds 4 default project milestones.

### My Tasks `/tasks` (all)
- **KPI filter buttons:** open, overdue, completed, total.
- **Task table:** done checkbox, status select.

### Reports `/reports` (all; not filtered by role)
- **KPIs:** total ideas, approval rate, **average AI score** (the rules-based stored score), budget, projects.
- **Charts:** idea trend, project performance, top contributors, ideas by department.
- **"Average AI score by criterion":** uses the rules-based stored criteria.
- **Planned vs realised impact.**
- **CSV export:** uses the rules-based score.

### Notifications `/notifications`, Settings `/settings`, Admin `/admin/reviewers|submitters`
- **Notifications:** tabs All / Ideas / Projects / System; mark as read.
- **Settings:**
  - Profile: department, email.
  - Password change.
  - An "AI evaluation engine" card that still says scoring runs in the browser and no idea text leaves it.
    **That is now out of date.**
- **Admin:** list, create, disable and reset passwords for reviewers and submitters.

---

## 8. Data the UI gets from the AI (shapes, abbreviated)

**Review, reviewer view:**
- `{ id, idea_id, status: queued|running|completed|failed, model, agents: { duplicate|evaluation|feasibility|cost|improvement|priority: { status, result, error } } }`

**Review, submitter view:**
- The same results, inline by agent name.
- **No `priority`.**
- `duplicate.similar_ideas` holds only `{id, title, department, status, relation, recommended_action}`.
- No `portfolio_conflicts`.

**Key result fields:** see §5.1. The priority result also includes `breakdown[{criterion, score, weight, weighted_points}]`.

---

## 9. Known problems and open questions

**Flow and logic**
1. **A full re-review runs after every follow-up answer:** 6 LLM calls, about a minute, and cost every time.
   - The follow-up question then changes because a new review generates new clarifying questions, so the
     conversation can drift or repeat itself.
   - Options:
     - Batch the answers ("Answer all, then re-review").
     - Re-run only the affected agents (evaluation and improvement).
     - Let the user decide when to re-run.
     - Debounce.
2. **Two scoring systems:**
   - Lists, dashboard, reports and the CSV use the old rules-based score.
   - The idea and review pages use LLM scores.
   - The same idea can show two different numbers.
   - Submitters see the rules-based overall score in the library, which contradicts the rule "submitters don't
     see an overall score".
3. **Six criteria, defined twice.**
   - Rules engine: Relevance, Feasibility, Scalability, Cost effectiveness, Business use, Strategic impact.
   - LLM: Business impact, Strategic alignment, Feasibility, Cost effectiveness, Innovation, Clarity.
   - Reports average the old ones.
4. **Every review is a fresh full run.** There's no notion of "what changed since the last review", and no
   history or compare view, even though old runs are kept.
5. **Merge semantics are unclear.**
   - "Merge into" parks the idea.
   - "Draft a merged idea" produces text that can only be copied; it can't become a real idea.
6. **Approve creates fixed, generic milestones and metrics.** The AI execution plan and the AI's success
   metrics aren't used, even though they exist.
7. **Projects don't follow from approval.** They're created separately, with no check that the ideas are Approved.
8. **The submit page mixes the old live score with the new semantic duplicate check.**
9. **Assistant drafts have no Apply buttons.** Chat history is lost when the AI service restarts.
10. **Settings still claims no text leaves the browser.** That's wrong now: text goes to OpenAI.

**Layout and UX**
11. **The idea page's right column is a stack of 5–6 dense cards:** review, improvements, cost and feasibility,
    similar ideas, projects, timeline. Every criterion prints its rationale. That's cluttered and hard to scan.
    There's no clear "what should I do next" for the author.
12. **The review workspace repeats the same cards and adds a 3-column top row.** The decision box sits under
    the AI panel, so the reviewer scrolls a lot.
13. **The agent progress chips are technical** ("Duplicates, Evaluation, Feasibility…") rather than outcome-oriented.
14. **Wait states:** about a minute per review, shown by polling with only a spinner and chips.
15. **Mixed "AI" branding:** "Claude AI review" is used while running OpenAI, alongside "IdeaSphere AI" and
    the "built-in" rules.

**Platform**
16. **Latency:** 1.5–4 s per call locally because of the distant Supabase region.
17. **Hosting isn't decided.** The suggestion was Railway for the backend and AI service, Vercel for the
    frontend, and Supabase for the database.
