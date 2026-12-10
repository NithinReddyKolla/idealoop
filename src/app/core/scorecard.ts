import type { AnswerKind, Idea } from './models';
import { conceptsOf, evaluate, fullText, similar, suggest, type Evaluation, type SimilarIdea, type Suggestion, type TextIdea } from './engine';

/** Flattens an idea (plus the follow-up answers already evaluated) into text the engine reads. */
export function toTextIdea(idea: Idea, answerCount = idea.answers.length): TextIdea {
  const a = idea.answers.slice(0, answerCount);
  const description = [idea.problem, idea.solution, ...a.filter((x) => x.kind !== 'impact').map((x) => x.answer)].join(' ');
  const impact = [idea.expectedImpact, ...a.filter((x) => x.kind === 'impact').map((x) => x.answer)].join(' ').trim();
  // Ideas now have one Description field: without a separate impact line, the description is read for the impact too.
  return { id: idea.id, title: idea.title, description, expectedImpact: impact || [idea.solution, ...a.map((x) => x.answer)].join(' ') };
}

export interface Criterion {
  name: string;
  value: number;
  caption: string;
  pending: boolean;
}

export interface Scorecard {
  criteria: Criterion[];
  overall: number;
  evaluation: Evaluation;
  text: TextIdea;
  gaps: { problem: boolean; impact: boolean; cost: boolean; strategy: boolean };
}

const firstClause = (s: string) => {
  const c = s.split(';')[0].trim();
  return c.charAt(0).toUpperCase() + c.slice(1);
};
const clamp = (v: number) => Math.max(1, Math.min(10, Math.round(v)));

/** The six-criterion scorecard shown on the AI Review page. */
export function scorecard(idea: Idea, answerCount = idea.evaluatedAnswers): Scorecard {
  const text = toTextIdea(idea, answerCount);
  const e = evaluate(text);
  const t = fullText(text);
  const answers = idea.answers.slice(0, answerCount);
  const answerText = answers.map((x) => x.answer).join(' ').toLowerCase();
  const problem = [idea.problem, ...answers.filter((x) => x.kind === 'problem').map((x) => x.answer)].join(' ').trim();
  const pain = /(lose|lost|clash|risk|dispute|expose|miss|overwrite|blocked|collision|fail)/.test(t);
  const amenity = conceptsOf(text).includes('Workplace amenities');
  // Only the solution and answers about cost count as a cost estimate (an impact answer like "5 hours a week" must not).
  const costText = [idea.solution, ...answers.filter((x) => x.kind === 'cost' || x.kind === 'detail').map((x) => x.answer)].join(' ').toLowerCase();
  const costPending = !/(cost|budget|licen|₹|\$|lakh|\d+\s*(weeks?|days?|months?|sprints?|engineers?|developers?|people|persons?)|\bfree\b|existing tool)/.test(costText);
  const strategyPending = e.scores.alignment.value < 5 && !/(priority|okr|goal|strategy|compliance|cost|quality|productivity)/.test(answerText);
  const strategyBoost = /(priority|okr|goal|strategy)/.test(answerText) ? 6 : 0;
  const manyTeams = /(squads|teams|across|every|all )/.test(t);

  const criteria: Criterion[] = [
    {
      name: 'Relevance',
      value: clamp(problem.length > 15 ? 6 + (pain ? 2 : 0) + (conceptsOf(text).length > 2 ? 1 : 0) : 4),
      caption: problem.length > 15 ? (pain ? 'Clear recurring problem' : 'Problem stated, pain unclear') : 'Problem not stated',
      pending: false,
    },
    { name: 'Feasibility', value: e.scores.feasibility.value, caption: firstClause(e.scores.feasibility.why), pending: false },
    {
      name: 'Scalability',
      value: clamp(amenity ? 3 : 5 + (manyTeams ? 2 : 0) + (e.signals.systems.length ? 1 : 0)),
      caption: amenity ? 'Benefits one floor' : manyTeams ? 'Extends to more teams' : 'Mostly one team today',
      pending: false,
    },
    { name: 'Cost effectiveness', value: e.scores.effort.value, caption: costPending ? 'Need cost estimate' : firstClause(e.scores.effort.why), pending: costPending },
    {
      name: 'Business use',
      value: e.scores.impact.value,
      caption: e.signals.numbers.length ? 'Quantified: ' + e.signals.numbers.join(', ') : 'Impact not quantified',
      pending: false,
    },
    {
      name: 'Strategic impact',
      value: Math.max(e.scores.alignment.value, strategyBoost),
      caption: strategyPending ? 'Confirm priorities' : firstClause(e.scores.alignment.why),
      pending: strategyPending,
    },
  ];
  const scored = criteria.filter((c) => !c.pending);
  return {
    criteria,
    overall: Math.round((scored.reduce((s, c) => s + c.value, 0) / scored.length) * 10),
    evaluation: e,
    text,
    gaps: { problem: problem.length <= 15, impact: !e.signals.numbers.length, cost: costPending, strategy: strategyPending },
  };
}

export const QUESTIONS: Record<Exclude<AnswerKind, 'detail'>, string> = {
  problem: 'What problem does this solve, and who has it today?',
  impact: 'How many people or teams face this, and how much time is lost each week?',
  cost: 'Roughly what would it take to build: how many people for how many weeks, and any licences?',
  strategy: 'Which company priority does this support: productivity, cost, quality or compliance?',
};

/** Every follow-up question the AI still needs answered, in the order it asks them. */
export function openQuestions(idea: Idea): Array<Exclude<AnswerKind, 'detail'>> {
  const card = scorecard(idea, idea.answers.length);
  const asked = idea.answers.map((a) => a.kind);
  const order: Array<Exclude<AnswerKind, 'detail'>> = ['problem', 'impact', 'cost', 'strategy'];
  return order.filter((k) => card.gaps[k] && !asked.includes(k));
}

/** The next question the AI follow-up chat should ask, or null when nothing is missing. */
export function nextQuestion(idea: Idea): Exclude<AnswerKind, 'detail'> | null {
  return openQuestions(idea)[0] ?? null;
}

export function similarIdeas(idea: Idea, all: Idea[], min = 0.12): SimilarIdea[] {
  return similar(toTextIdea(idea), all.map((i) => toTextIdea(i)), min);
}

export function suggestionsFor(idea: Idea, all: Idea[]): Suggestion[] {
  const card = scorecard(idea);
  return suggest(card.text, card.evaluation, similarIdeas(idea, all));
}

/** The overall score (0-100) shown out of 10 with one decimal, e.g. 73 -> "7.3". */
export const score10 = (overall: number) => (overall / 10).toFixed(1);
