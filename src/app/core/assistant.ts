/**
 * IdeaSphere AI Assistant and the "How" plan, ported from the prototype's ai_engine.py
 * (answer_assistant_query, build_how_plan). Rule-based and explainable, like the scoring engine:
 * it answers from the ideas, scorecards and projects the user can see.
 */
import type { Idea, Project } from './models';
import { QUESTIONS, nextQuestion, scorecard, score10, similarIdeas, suggestionsFor } from './scorecard';

export interface AssistantContext {
  ideas: Idea[];
  projects: Project[];
  /** Reviewers and the admin get portfolio answers; submitters answers about their own ideas. */
  isReviewer: boolean;
  userName: string;
  /** The idea on screen, if any. */
  active?: Idea;
}

const money = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
const pct = (score: number) => Math.round(score * 100);
const implStarted = (i: Idea) => !!i.implementation && i.implementation.status !== 'Not started';

/** Who / What / How card: concrete next steps for an idea. */
export function howPlan(idea: Idea, all: Idea[], projects: Project[]): string[] {
  const tips = suggestionsFor(idea, all);
  const steps = tips.map((s) => s.text);
  const top = similarIdeas(idea, all)[0];
  // The suggestions already name a strong overlap; add the closest match only when they do not.
  if (top && !tips.some((s) => s.kind === 'Overlap')) steps.push(`Coordinate/reuse overlap with ${top.idea.id} (${top.idea.title}, ${pct(top.score)}% match).`);
  const project = projects.find((p) => p.ideaIds.includes(idea.id));
  if (project) {
    steps.push(
      `Active in project ${project.id} (${project.name}): ${project.totalResources} resources, ${project.totalHours} hrs, ` +
        `budget ${money(project.costing.totalCost)}, status: ${project.status}.`,
    );
  } else if (idea.implementation) {
    const i = idea.implementation;
    steps.push(`Execution (${i.status}): Owner ${i.owner || 'TBD'}, ${i.resources} resources, duration ${i.duration}.`);
  }
  return steps;
}

/** The three quick prompts above the question box. */
export function quickPrompts(isReviewer: boolean): string[] {
  return [
    'What better can be done for this idea?',
    'Show similar & existing ideas',
    isReviewer ? 'How is implementation & projects progressing?' : 'How to make my idea implementation-ready?',
  ];
}

/** Answers a question in simple Markdown (**bold**, *italic*, "- " bullets). */
export function answerQuestion(query: string, ctx: AssistantContext): string {
  const q = query.trim().toLowerCase();
  const me = ctx.userName.toLowerCase();
  const visible = ctx.isReviewer ? ctx.ideas : ctx.ideas.filter((i) => i.submittedBy.toLowerCase() === me);
  let target = ctx.active ?? visible[0];

  const asked = q.match(/idea-\d{3,}/)?.[0].toUpperCase();
  if (asked) target = visible.find((i) => i.id === asked) ?? target;

  // 1. Improving an idea
  if (['better', 'improve', 'refine', 'score', 'stronger', 'help with', 'suggestion'].some((k) => q.includes(k))) {
    if (!target) {
      return (
        "You haven't submitted an idea yet! Go to **Submit Idea** with a clear problem statement, specific " +
        'department/beneficiaries, pilot scope, and a measurable metric (e.g., hours saved/week).'
      );
    }
    const card = scorecard(target);
    const tips = suggestionsFor(target, ctx.ideas).map((s) => `- ${s.text}`);
    const pending = card.criteria.filter((c) => c.pending).map((c) => c.name);
    const open = nextQuestion(target);
    if (pending.length) tips.push(`- **Resolve pending criteria (${pending.join(', ')})**: ${open ? QUESTIONS[open] : 'answer the AI follow-up and re-run the evaluation.'}`);
    return `**How to strengthen ${target.id} · ${target.title}** (Current score: **${score10(card.overall)}/10**):\n${tips.join('\n') || '- It already covers the basics. Add a pilot plan and a target date.'}`;
  }

  // 2. Similar, overlapping or existing ideas
  if (['similar', 'overlap', 'duplicate', 'existing', 'other idea', 'list'].some((k) => q.includes(k))) {
    if (target) {
      const matches = similarIdeas(target, ctx.ideas);
      if (matches.length) {
        if (ctx.isReviewer) {
          const lines = matches
            .slice(0, 3)
            .map((m) => {
              const o = ctx.ideas.find((i) => i.id === m.idea.id);
              return `- **${m.idea.id} · ${m.idea.title}** (${pct(m.score)}% match, ${o?.status ?? ''}): ${m.label.toLowerCase()}${m.shared.length ? ', both cover ' + m.shared.slice(0, 3).join(', ').toLowerCase() : ''}`;
            })
            .join('\n');
          return `**Similar ideas overlapping with ${target.id}**:\n${lines}`;
        }
        const top = matches[0];
        const dept = ctx.ideas.find((i) => i.id === top.idea.id)?.department ?? 'another';
        return (
          `**Overlap check for ${target.id}**: There is a **${pct(top.score)}%** thematic overlap with an existing ${dept} initiative ` +
          `(*${top.shared.slice(0, 3).join(', ').toLowerCase() || top.label.toLowerCase()}*). Consider highlighting what makes your workflow unique or scoping a complementary MVP.`
        );
      }
    }
    if (ctx.isReviewer) {
      const n = (s: string) => ctx.ideas.filter((i) => i.status === s).length;
      return (
        `**Workspace Ideas Summary (${ctx.ideas.filter((i) => i.status !== 'Draft').length} shared)**:\n` +
        `- Yet to review: **${n('Submitted')}**\n- In review: **${n('Under Review')}**\n- Needs revision: **${n('Needs Revision')}**\n` +
        `- Approved: **${n('Approved')}**\n- Rejected: **${n('Rejected')}**\n- Parked: **${n('Parked')}**`
      );
    }
    if (!visible.length) return 'You have **0** submitted ideas so far. Use **Submit Idea** to share your first proposal!';
    return `**Your Submitted Ideas (${visible.length})**:\n${visible.map((i) => `- **${i.id} · ${i.title}**: ${i.status}`).join('\n')}`;
  }

  // 3. Implementation, projects, costing, resources
  if (['implement', 'project', 'cost', 'resource', 'hours', 'duration', 'progress', 'status'].some((k) => q.includes(k))) {
    if (ctx.isReviewer) {
      const approved = ctx.ideas.filter((i) => i.status === 'Approved');
      const started = approved.filter(implStarted);
      const lines =
        ctx.projects
          .map(
            (p) =>
              `- **${p.id} · ${p.name}** (${p.status}): ${p.totalResources} resources, ${p.totalHours} hrs, ${money(p.costing.totalCost)}, ideas ${p.ideaIds.join(', ')}`,
          )
          .join('\n') || '- No projects created yet.';
      return (
        `**Implementation & Project Status**:\n- **${started.length}** of **${approved.length}** approved ideas have started implementation.\n` +
        `- **Projects (${ctx.projects.length})**:\n${lines}`
      );
    }
    if (target) {
      const how = howPlan(target, ctx.ideas, []).slice(0, 3).map((s) => `- ${s}`).join('\n');
      return (
        `**Implementation Readiness for ${target.id} (${target.status})**:\n${how}\n` +
        '- Tip: Include pilot duration, estimated team effort, and a 30-day measurable KPI in **Adjust & Reshare with AI**.'
      );
    }
    return 'To get an idea implementation-ready, specify a small 2–4 week pilot, required roles/effort, and a measurable target KPI.';
  }

  // 4. Anything else
  if (target) {
    const card = scorecard(target);
    const first = suggestionsFor(target, ctx.ideas)[0]?.text ?? 'Add measurable impact metrics.';
    return (
      `I'm your **IdeaSphere AI Assistant**! Right now I'm looking at **${target.id} · ${target.title}** ` +
      `(Score: **${score10(card.overall)}/10**, Status: **${target.status}**).\n- Top improvement: ${first}\n` +
      '- Ask me: *"What better can be done for this idea?"*, *"Show similar ideas"*, or *"How is implementation progressing?"*'
    );
  }
  return "I'm your **IdeaSphere AI Assistant**! Ask me how to strengthen an idea, check for overlapping/existing ideas, or get implementation & project guidance.";
}

/** Renders the assistant's simple Markdown as HTML; all text is escaped first. */
export function markdownToHtml(md: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const inline = (s: string) =>
    esc(s)
      .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
      .replace(/\*(.+?)\*/g, '<i>$1</i>');
  const out: string[] = [];
  let list = false;
  for (const line of md.split('\n')) {
    const bullet = line.match(/^\s*- (.*)$/);
    if (bullet) {
      if (!list) out.push('<ul>');
      list = true;
      out.push(`<li>${inline(bullet[1])}</li>`);
      continue;
    }
    if (list) out.push('</ul>');
    list = false;
    if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push('</ul>');
  return out.join('');
}

