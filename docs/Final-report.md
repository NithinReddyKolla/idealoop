# IdeaSphere AI rework: final report

Branch `merge/main-into-ai` (the AI work merged with `main`'s single sign-in changes). Written 2026-12-10.
How the AI works in detail, every prompt and every cost: [AI-components.md](AI-components.md).

## 1. What changed

### AI service (Phases A–C)
| Item | What it does now |
|---|---|
| A1 Model router | `conf/models.yaml` profiles: **cloud** (gpt-5-mini), **local** (qwen3:4b on Ollama), **hybrid** (Triage and Overlap local, the rest cloud, cloud fallback). Per-agent overrides by env var. |
| A2 Prompts | One shared prefix (cacheable), short per-agent instructions with versions, the idea in `<…_data>` tags, output caps per agent. |
| A3 Usage | Every model call logged with tokens, time, fallback and cost (₹ at an assumed ₹85/$). |
| A4 Skip unchanged | A review whose idea text, answers, models and prompt versions are unchanged is reused, with no AI call. |
| A5 Safety | Personal data masked before any model call; prompt-injection phrases refused; sensitive ideas stay local. |
| A6 Limits | Per-user daily limits for submitters (10 checks/updates, 40 chat messages); reviewers unlimited. |
| B1–B3 Tags | Tag table from `tags.yaml`; the AI picks at most 4 (type, priority, 1–2 topics); people can add and remove tags. |
| C1 Triage | Title, problem, solution, metric, tags, completeness (decided in code), up to 3 questions. Questions come from the **department question banks** (§8b of AI-components). |
| C2 Stop early | A vague idea stops after Triage (one call) and asks its questions. |
| C3 Assess | One call scores six criteria (0–10) and the cost and feasibility figures. |
| C4 Improve | 2 review points and a 2-step implementation plan. |
| C5 Overlap | Embeddings (bge-small, local) for the whole text, problem and solution; a code-computed pair score; one AI call writes the explanation. Live check while typing. |
| C6 Deferred priority | The recommendation runs when a reviewer opens the idea; the **priority score itself is code** (R2) and is there at once. |
| C7 What starts a review | Submit, "Update my review", a reviewer's Re-run. Saving an answer never does. |
| C8 Questions | Fixed per review; answered in a **conversation** (Clarify agent) that also clears doubts; score changes shown. |
| C9 Evaluation | `scripts/eval_pipeline.py`, `eval_triage.py`, `bench_agents.py`, `compare_questions.py`. |

### Submitter screens (Phase D)
| Item | Status |
|---|---|
| D1 Submit page | Done: Problem statement, Proposed solution, Expected impact; autosave; "Check my idea" (Triage + conversation) before submitting; live similar ideas; department hint. |
| D2 One Submit button | Submit moves Draft → Submitted; the author edits until a reviewer starts the review (screen and server). **Kept "Submit for final review"** (see §4). |
| D3 After submitting | Toast with a link; the dashboard's My ideas shows "Reviewing…" then "AI feedback ready" and a dismissible "What happens next". |
| D4 Friendly status names | Submitters see With committee / Needs your changes / On hold / Not taken forward; one mapping (`statusLabel`). |
| D5 Journey bar | Submitted → AI feedback → With committee → Decision → In delivery → Impact, "Waiting on: you / AI / committee / delivery team · N days", "2/4 milestones · ₹X saved". On the idea page and in My ideas. |
| D6 Author's idea page | Journey bar, one next-step banner (Answer N questions / Waiting for the committee / The committee asked for… [Revise] / Report last month's impact), AI evaluation, 2 review points + plan, similar ideas, Withdraw. |
| D7 Withdraw | Author only, from Submitted / Under Review / Needs Revision, with a confirm; becomes Parked, "Withdrawn by author". |
| D8 Submitter home | On the employee dashboard (main's): summary line (₹ saved, or N ideas · M with committee), **Needs you**, My ideas with journey bars, **Company wins**. |
| D9 Library for submitters | Moot: `main` made the Library reviewer-only. Scores were already hidden from submitters. |
| D10 Impact check-ins | `ImpactReadings` table; monthly form for the delivery owner (or a reviewer); reminder on the 1st and on demand; hours → ₹ at ₹3,000/hour. |
| D11 Phone width | Journey bar, banner, form grid and tables adapt under 600 px. |

### Reviewer screens (R1–R7, added after the brief)
R1 Reviewing / My ideas switch (reviewers can also submit; never decide their own idea) · R2 one priority score everywhere · R3 queue with summary tiles, waiting clock, AI recommendation and duplicate flags · R4 review page with the AI chip, an inline "Ask AI about this idea" chat and an AI-drafted change request · R5 exact counts in the chat (`portfolio_stats`) · R6 "Ask AI about the ideas" on the reviewer dashboard · R7 AI–reviewer agreement and average priority on Reports.

### Demo data (Phase E)
E1 `backend/seed_demo.py`: dry run by default; `--confirm-reset --password "…"` wipes ideas, projects, notifications and AI data (never accounts) and seeds the 8 sample ideas over 5 months, real AI reviews, IDEA-003 in delivery with 2 months of impact, and the Demo Employee / Demo Reviewer accounts.

## 2. Thresholds and settings

| Setting | Value | Why |
|---|---|---|
| Vague idea | < 15 words (description + impact + answers), or neither problem nor solution | Stops after one call instead of five |
| Clarity score | 1 + 3·problem + 3·solution + 2·outcome, max 3 under 15 words | Explainable, from Triage's yes/no checks |
| Overlap pair score | 0.75 × problem similarity + 0.25 × topic-tag overlap | Same problem matters more than shared tags |
| "Same problem" | pair score ≥ 0.55 (0.60 missed the staging trio with local Triage) | Tuned on the samples (`tune_overlap.py`) |
| "Same solution" | solution similarity ≥ 0.80 | duplicate = same problem and solution; overlapping = same problem |
| Live check while typing | shows ≥ 0.70, "likely duplicate" ≥ 0.75 | Few false alarms on the samples |
| Priority weights | impact 30%, alignment 25%, feasibility 20%, cost 15%, clarity 10% | Config; innovation shown, not weighted |
| Bands | P1 ≥ 75, P2 ≥ 60, P3 ≥ 45, else P4 | |
| Committee promise | 5 working days | Queue tile and amber waiting clock |
| Impact money | ₹3,000 per hour (₹1.2 lakh per person-week / 40 h) | `IMPACT_INR_PER_HOUR` |
| Currency | ₹85 per US$ | Assumed; check before quoting costs |
| Daily limits | 10 checks / updates, 40 chat messages per submitter | Cost guard |

## 3. Evaluation results

**Pipeline checks** (`eval_pipeline.py`, 12 checks on the sample ideas):

| Profile | Passed |
|---|---|
| cloud | 12 / 12 |
| hybrid | 11 / 12 (qwen judges the coffee-machine idea vague) |
| local | 11 / 12 (same) |

**Per call** (`bench_agents.py`, 4 ideas):

| Agent | qwen3:4b | cloud | Cloud cost |
|---|---|---|---|
| Triage | 38 s | 4.9 s | ₹0.07 |
| Assess | 62 s | 14 s | ₹0.16 |
| Improve | 70 s | 6.8 s | ₹0.14 |
| Overlap judge | 40 s | 4.8 s | ₹0.09 |
| Priority | 37 s | 5.1 s | ₹0.12 |
| Clarify (a turn) | 18 s | 3.9 s | ₹0.05 |
| Full review | ~3.5 min | ~20 s | ₹0.46 |

**Department question banks** (`compare_questions.py`, 11 ideas): yes/no questions 7 → 0 on cloud; questions follow the department's lens; Triage checks 7/7 before and after on both models; +3 s per local call.

**Reviewer chat counts** (live): "How many ideas this month?" and "Which department submits most?" matched the database exactly.

**Fallback** (scenario 7, live): hybrid Triage ran on qwen3:4b in 24 s; with Ollama unreachable it fell back to gpt-5-mini in 8 s. This test found and fixed a bug: the fallback had no reasoning level, so gpt-5-mini spent its whole output on reasoning and returned nothing.

Tests: AI service 44 passed, 1 skipped. The Angular production build passes.

## 4. Not finished or changed from the brief, and why

| Brief | What we did | Why |
|---|---|---|
| D2: remove "Submit for final review" | Kept, below the AI questions | The product owner asked for it: the author decides when the idea is ready for the committee |
| D3: land in the Library after submitting | Land on the dashboard's My ideas | `main` made the Library reviewer-only |
| D6: side card with tabs, two weakest reasons, cost tab | One AI evaluation card (average ring, bars), 2 review points + 2-step plan; no cost card for authors | Product owner's layout; cost is inside the scores |
| D8: new `/home` | The same sections on `main`'s employee dashboard; its status chart stays | `main` rebuilt the dashboard as the employee home |
| D9 | Not needed | Library is reviewer-only |
| Out of scope: reviewer screens | Built (R1–R7) | The team took the reviewer side over |
| E1 run | Script written, dry run checked; **not run on Supabase** | It wipes the shared database: run it when the team agrees |

**Not verified in a browser:** every screen was checked through the API and the production build, not clicked through.

## 5. Demo script

1. Reset once, before the demo: `cd backend` then `.venv\Scripts\python.exe seed_demo.py --confirm-reset --password "<choose one>"` (about 5 minutes, about ₹4 of AI calls).
2. **Scenario 1.** Sign in as **Demo Employee**. Home shows "Needs you": IDEA-008's questions and IDEA-004's requested changes.
3. **Scenario 2.** Submit Idea. Type: *"Staging scheduler: squads keep overwriting each other's deployments on the shared staging environment. A Teams bot to book staging for a few hours and release it automatically when idle."* All three staging ideas appear (75–83% similar). Click "Check my idea" for tags and a title.
4. **Scenario 3.** Submit. You land on the dashboard with a toast; the idea shows "Reviewing…", then its AI review. No priority score anywhere for the author.
5. **Scenario 4.** Open IDEA-008, answer in the conversation, click "Update my review": one new review, with ▲ score changes.
6. **Scenario 5.** IDEA-006 (coffee machine) is tagged facilities-request with low strategic alignment.
7. **Scenario 6.** IDEA-003's journey bar shows "In delivery · 2/4 milestones · ₹ saved"; Company wins shows it.
8. **Scenario 7.** `AI_PROFILE=hybrid` with Ollama running: Triage runs locally. Stop Ollama: reviews still finish through the cloud fallback.
9. **Reviewer.** Sign in as **Demo Reviewer**: ask "How many ideas were submitted this month?" on the dashboard; open the queue (P1, duplicates, overdue tiles); open an idea, use the AI chip and the chat, press Request changes with an empty box to see the AI-drafted request.
