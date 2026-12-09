/**
 * Local, explainable "AI" engine used by the UI prototype.
 * It stands in for the real AI backend: scoring, duplicate detection and suggestions.
 * Swap these functions for API calls when the backend exists; the UI only uses the
 * shapes exported here.
 */

export interface TextIdea {
  id: string;
  title: string;
  description: string;
  expectedImpact: string;
}

const STOP = new Set(
  'a an the and or of to in on for with that this so if is are be by from at as it its we our they their them before after into inside lets let have has do not people use should whenever can all per'.split(' '),
);

export const CONCEPTS: Array<[string, RegExp]> = [
  ['Environment booking & locking', /\b(reserv\w*|book\w*|lock\w*|schedul\w*)\b/],
  ['Staging / test environments', /\b(staging|test environments?|qa environments?|servers?|containers?)\b/],
  ['Chat-ops (Slack / Teams)', /\b(slack|teams|bot)\b/],
  ['Deployment collision prevention', /(overwrite|clash|collision|mid-test|blocks deployments)/],
  ['Idle auto-release / teardown', /\b(idle|auto-releases?|teardown|spins? down)\b/],
  ['CI/CD integration', /(ci\/cd|pipelines?\b|\bdeploy)/],
  ['Test execution', /\b(regression|testing|testers?|automated tests)\b/],
  ['Database migrations', /\b(sql|migrations?|alter|indexes|database)\b/],
  ['Code review', /\b(pull requests?|pr review)\b/],
  ['Data privacy & masking', /\b(pii|mask\w*|aadhaar|privacy|saniti[sz]ation)\b/],
  ['Client billing & invoicing', /\b(invoic\w*|billing|finance)\b/],
  ['Leave & calendar data', /\b(ooo|leave|holiday|hrms)\b/],
  ['Unit test generation', /\bunit tests?\b/],
  ['Cloud cost', /\b(cloud|costs?)\b/],
  ['Workplace amenities', /\b(coffee|espresso|pantry)\b/],
];

export const fullText = (i: TextIdea) => `${i.title} ${i.description} ${i.expectedImpact}`.toLowerCase();

export function conceptsOf(i: TextIdea): string[] {
  const t = fullText(i);
  return CONCEPTS.filter(([, r]) => r.test(t)).map(([c]) => c);
}

const stem = (w: string) => (w.length > 5 ? w.replace(/(ing|ers|er|ed|es|s)$/, '') : w);

function terms(i: TextIdea): Record<string, number> {
  const out: Record<string, number> = {};
  fullText(i)
    .replace(/[^a-z0-9/ ]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w) && !/^\d/.test(w))
    .map(stem)
    .forEach((w) => {
      out[w] = (out[w] || 0) + 1;
    });
  conceptsOf(i).forEach((c) => {
    out['c:' + c] = (out['c:' + c] || 0) + 2;
  });
  return out;
}

/** TF-IDF cosine similarity over words plus concept tags (concepts weigh double). */
export function similarityMatrix(list: TextIdea[]): number[][] {
  const T = list.map(terms);
  const N = list.length;
  const df: Record<string, number> = {};
  T.forEach((t) => Object.keys(t).forEach((k) => (df[k] = (df[k] || 0) + 1)));
  const V = T.map((t) => {
    const v: Record<string, number> = {};
    let n = 0;
    for (const k in t) {
      v[k] = t[k] * Math.log(1 + N / df[k]);
      n += v[k] ** 2;
    }
    n = Math.sqrt(n) || 1;
    for (const k in v) v[k] /= n;
    return v;
  });
  return V.map((a) =>
    V.map((b) => {
      let s = 0;
      for (const k in a) if (b[k]) s += a[k] * b[k];
      return s;
    }),
  );
}

export const DUPLICATE_AT = 0.25;
export const OVERLAP_AT = 0.15;

export type OverlapLabel = 'Likely duplicate' | 'Overlapping' | 'Loosely related';

export interface Overlap {
  score: number;
  label: OverlapLabel;
  advice: string;
  shared: string[];
  onlyA: string[];
  onlyB: string[];
}

export function overlap(a: TextIdea, b: TextIdea, score: number): Overlap {
  const ca = conceptsOf(a);
  const cb = conceptsOf(b);
  const label: OverlapLabel = score >= DUPLICATE_AT ? 'Likely duplicate' : score >= OVERLAP_AT ? 'Overlapping' : 'Loosely related';
  return {
    score,
    label,
    advice: label === 'Likely duplicate' ? 'merge candidate' : label === 'Overlapping' ? 'link and coordinate' : 'worth a look',
    shared: ca.filter((c) => cb.includes(c)),
    onlyA: ca.filter((c) => !cb.includes(c)),
    onlyB: cb.filter((c) => !ca.includes(c)),
  };
}

export interface SimilarIdea extends Overlap {
  idea: TextIdea;
}

export function similar(idea: TextIdea, pool: TextIdea[], min = 0.1): SimilarIdea[] {
  const list = [idea, ...pool.filter((p) => p.id !== idea.id)];
  const M = similarityMatrix(list);
  return list
    .slice(1)
    .map((p, k) => ({ idea: p, ...overlap(idea, p, M[0][k + 1]) }))
    .filter((x) => x.score >= min)
    .sort((a, b) => b.score - a.score);
}

export interface CriterionScore {
  value: number;
  why: string;
}

export interface Evaluation {
  scores: { impact: CriterionScore; feasibility: CriterionScore; effort: CriterionScore; alignment: CriterionScore };
  total: number;
  verdict: string;
  confidence: 'High' | 'Medium' | 'Low';
  signals: { numbers: string[]; systems: string[]; vagueAI: boolean; physical: boolean; words: number; concepts: string[] };
}

export function evaluate(i: TextIdea): Evaluation {
  const t = fullText(i);
  const imp = i.expectedImpact.toLowerCase();
  const words = i.description.split(/\s+/).filter(Boolean).length;
  const cs = conceptsOf(i);
  const numbers = imp.match(/\d+(\.\d+)?\s*(%|hours?|hrs?|days?|minutes?|x\b)/g) || [];
  const systems = ['slack', 'teams', 'ci/cd', 'hrms', 'email', 'calendar', 'pull request', 'billing', 'production snapshot'].filter((s) => t.includes(s));
  const mech = /(scan|parse|flag|mask|block|reserve|lock|auto-release|spins? down|bot\b|teardown)/.test(t);
  const vagueAI = /\bai\b/.test(t) && !/(scan|flag|parse|mask)/.test(t);
  const vagueImpact = !numbers.length && imp.split(/\s+/).length < 6;
  const physical = /(install|machine|espresso|hardware|furniture)/.test(t);
  const themes = (
    [
      ['engineering productivity', /(hours|turnaround|blocked|faster|speeds|saves)/],
      ['cost optimisation', /(cost|cloud)/],
      ['risk and compliance', /(compliance|audit|privacy|hotfix|rollback|dispute)/],
      ['release quality', /(regression|collision|failure|overwrite|hotfix|clash)/],
    ] as Array<[string, RegExp]>
  )
    .filter(([, r]) => r.test(t))
    .map(([n]) => n);
  const clamp = (v: number) => Math.max(1, Math.min(10, Math.round(v)));

  let F = 6;
  const Fw: string[] = [];
  if (physical) {
    F = 8;
    Fw.push('off-the-shelf purchase; needs a facilities sign-off, not engineering');
  } else {
    if (mech) { F += 2; Fw.push('clear mechanism described'); } else Fw.push('no concrete mechanism described');
    if (words >= 20) { F += 1; Fw.push('scope is specific'); }
    if (words < 12) { F -= 2; Fw.push('description too short to judge build effort'); }
    if (systems.length > 2) { F -= 1; Fw.push(`${systems.length} systems to integrate (${systems.join(', ')})`); }
    if (vagueAI) { F -= 3; Fw.push('"use AI" without a target codebase or approach'); }
  }

  let I = 3;
  const Iw: string[] = [];
  if (numbers.length) { I += 3; Iw.push('quantified: ' + numbers.join(', ')); } else Iw.push('impact not quantified');
  if (/(\d+ squads|across|finance|audit|production)/.test(t)) { I += 1; Iw.push('benefit reaches beyond one team'); }
  I += Math.min(3, themes.length);
  if (themes.length) Iw.push('touches ' + themes.join(' and '));
  if (vagueImpact) { I -= 2; Iw.push(`outcome stated as a feeling ("${i.expectedImpact.trim()}"), with no baseline`); }

  let E = 8;
  const Ew: string[] = [];
  if (physical) {
    E = 6;
    Ew.push('capital cost plus monthly consumables');
  } else {
    E -= systems.length;
    Ew.push(systems.length ? `${systems.length} integration${systems.length > 1 ? 's' : ''} to build and maintain` : 'self-contained; no major integrations');
    if (vagueAI) { E -= 2; Ew.push('model selection and evaluation work is open-ended'); }
    if (cs.includes('Data privacy & masking')) { E -= 1; Ew.push('needs privacy and security sign-off'); }
    if (/(nightly|at night|auto)/.test(t)) Ew.push('runs unattended once built');
  }

  let A = themes.length ? 3 + themes.length * 2 : 2;
  const Aw: string[] = [];
  if (physical || cs.includes('Workplace amenities')) {
    A = 2;
    Aw.push('amenity request; outside the engineering-efficiency and compliance themes');
  } else Aw.push(themes.length ? 'aligned with ' + themes.join(', ') : 'no link to a stated company theme');
  if (cs.includes('Data privacy & masking')) { A += 1; Aw.push('regulatory exposure (PAN/Aadhaar) makes it a priority'); }

  const scores = {
    impact: { value: clamp(I), why: Iw.join('; ') },
    feasibility: { value: clamp(F), why: Fw.join('; ') },
    effort: { value: clamp(E), why: Ew.join('; ') },
    alignment: { value: clamp(A), why: Aw.join('; ') },
  };
  const total = Math.round((scores.impact.value * 0.35 + scores.feasibility.value * 0.25 + scores.alignment.value * 0.25 + scores.effort.value * 0.15) * 10);
  return {
    scores,
    total,
    verdict: total >= 70 ? 'Strong: fast-track to review' : total >= 50 ? 'Promising: review with refinements' : 'Weak as written: send back for revision',
    confidence: words >= 20 && numbers.length ? 'High' : words >= 12 ? 'Medium' : 'Low',
    signals: { numbers, systems, vagueAI, physical, words, concepts: cs },
  };
}

export interface Suggestion {
  kind: string;
  text: string;
}

const EDGE: Record<string, Suggestion> = {
  'Idle auto-release / teardown': { kind: 'Risk', text: 'Define "idle" exactly (no deploys and no test traffic for N minutes) and warn the holder 10 minutes before release.' },
  'Environment booking & locking': { kind: 'Edge case', text: 'Handle stale locks: a maximum hold time, an admin override, and an audit trail of who held which environment.' },
  'Data privacy & masking': { kind: 'Edge case', text: 'Cover PII hidden in free-text and JSON columns and in logs, keep masked keys consistent across tables, and run a verification scan before QA gets access.' },
  'Database migrations': { kind: 'MVP', text: 'Launch in advisory mode (PR comments only) and measure the false-positive rate before it can block merges.' },
  'Client billing & invoicing': { kind: 'Edge case', text: 'Half-day leave, client-specific holiday calendars, time zones, and OOO replies with no HRMS entry.' },
  'Leave & calendar data': { kind: 'Risk', text: 'Scanning mailboxes needs consent and a privacy review; prefer calendar and HRMS APIs.' },
  'Workplace amenities': { kind: 'Route', text: 'Send to the Facilities budget. If kept here, add the cost (machine plus consumables per month) and expected daily use.' },
  'Unit test generation': { kind: 'Metric', text: 'Measure coverage gain and mutation score on the pilot module, and the share of generated tests reviewers accept.' },
  'CI/CD integration': { kind: 'Risk', text: 'The lock must fail open: if the lock service is down, deployments must not be blocked indefinitely.' },
};

export function suggest(i: TextIdea, ev: Evaluation, sims: SimilarIdea[]): Suggestion[] {
  const g = ev.signals;
  const out: Suggestion[] = [];
  if (!g.numbers.length) {
    const hint =
      g.concepts.includes('Test execution') || g.concepts.includes('Staging / test environments')
        ? 'hours of blocked testing per squad per week, baselined from last month'
        : g.concepts.includes('Client billing & invoicing')
          ? 'invoice disputes per month and Finance hours spent reconciling'
          : g.concepts.includes('Unit test generation')
            ? "line coverage on the pilot module from today's figure to a target"
            : 'time saved per week or defects avoided per release, with a baseline';
    out.push({ kind: 'Metric', text: `Add a success metric with baseline and target: ${hint}.` });
  }
  if (g.vagueAI) out.push({ kind: 'Scope', text: 'Pick one pilot service with low coverage, generate tests for its 20 most-changed files, and require human review of every generated test.' });
  if (g.systems.length >= 2) out.push({ kind: 'MVP', text: `Ship on ${g.systems[0]} only first; add ${g.systems.slice(1).join(', ')} after four weeks of usage data.` });
  g.concepts.forEach((c) => {
    if (EDGE[c]) out.push(EDGE[c]);
  });
  const top = sims.find((x) => x.score >= OVERLAP_AT);
  if (top) out.push({ kind: 'Overlap', text: `Coordinate with ${top.idea.id} ("${top.idea.title}"): both cover ${top.shared.slice(0, 3).join(', ') || 'the same problem'}. Consider one joint proposal.` });
  if (g.words < 15) out.push({ kind: 'Clarity', text: 'Say who uses it, what the pain looks like today (one real example), and what changes on day one.' });
  if (i.title.split(/\s+/).length < 3) out.push({ kind: 'Clarity', text: 'Give it a title that names the outcome, e.g. "AI-generated unit tests for the legacy orders module".' });
  return out.slice(0, 6);
}
