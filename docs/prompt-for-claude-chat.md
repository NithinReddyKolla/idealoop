I'm on a hackathon team building **IdeaSphere**, an AI-powered employee idea / innovation management platform. I've attached a document describing exactly how the app works today: architecture, roles, status workflow, the AI agent pipeline, the assistants, every screen, and a list of known problems.

I want to use this conversation to **think, not code**. Implementation will happen later in Claude Code. Help me get to a design I'm confident in.

**What I'm trying to improve:**

1. **The AI review flow.** Right now every answer to an AI follow-up question re-runs the full six-agent review (about a minute and six LLM calls each time), and the next question then comes from the new review. Is that the right model? What should actually trigger a review or re-review? Should answers be batched, or should only some agents re-run? How should a "conversation to refine the idea" relate to the formal "evaluation"?
2. **The layout of the AI review on the idea page and the review workspace.** Both are cluttered: a stack of 5–6 dense cards, a rationale printed under every criterion, technical agent chips. I want each screen to answer its user's main question at a glance:
   - **author:** "how good is my idea and what should I do next?"
   - **reviewer:** "should we approve it, why, and does it overlap?"

   Details should appear only on demand.
3. **The overall end-to-end flow:** submit → refine → review → decide → deliver → measure impact. Look for gaps, dead ends, and duplicated or confusing concepts. In particular, there are two scoring systems, two sets of criteria, merge vs "draft merged idea", and approval creating generic milestones while the AI's execution plan and success metrics go unused.

**Constraints:**
- The hackathon brief's five minimum capabilities must all be clearly demonstrable (they're in section 1 of the doc).
- Judges also reward smart UX, clever architecture and original ideas.
- The demo uses the organisers' 8 sample ideas. The AI must visibly handle the overlapping staging-environment trio (IDEA-001/002/003), the off-strategy coffee machine (006) and the vague "App Idea" (008).
- Keep the decisions already made unless you think one is clearly wrong; if so, say why:
  - the AI only recommends and humans decide;
  - submitters don't see the overall priority score;
  - reviewer AI features are draft-only;
  - the stack (Angular + FastAPI + Supabase + a separate AI service using Agno, OpenAI gpt-5-mini now with Claude switchable).
- This is a hackathon. Prefer changes with high demo impact and low build effort, and tell me which is which.

**How I'd like to work:**
- Start by asking me the questions you need answered, at most 5 at a time, before proposing anything big.
- Then go topic by topic: review flow → idea page layout → review workspace layout → end-to-end gaps.
- For each layout, propose a concrete wireframe in text (sections in order, with what's visible by default vs behind a click), for each role.
- Call out trade-offs, and give a recommendation rather than a list of options.
- When we've agreed on things, produce a final **implementation brief** I can hand to Claude Code: a prioritised list of changes, each with
  - the screen or component affected,
  - the behaviour,
  - acceptance criteria,
  - effort (S/M/L).

Don't write code.
