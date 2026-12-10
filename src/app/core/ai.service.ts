import { HttpClient } from '@angular/common/http';
import { Injectable, effect, inject, signal, untracked, type Signal, type WritableSignal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { API_BASE, errorMessage } from './api.service';
import { AuthService } from './auth.service';
import type { FollowUpAnswer } from './models';

/**
 * Claude AI (idealoopai/ai-service), reached only through this app's backend (/api/ai/...).
 * The backend decides what each user may see: reviewers get the full review; the author gets the
 * submitter view (no overall priority, band or recommendation; other ideas as title/department/status).
 */

export type AgentName = 'triage' | 'duplicate' | 'evaluation' | 'feasibility' | 'cost' | 'improvement' | 'priority';
/** skipped: not run for this review (stopped early on a vague idea, or the overlap check was re-used). */
export type RunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'skipped';
/** needs_clarification: the review stopped after Triage because the idea is too vague to assess. */
export type ReviewStatus = 'queued' | 'running' | 'completed' | 'failed' | 'needs_clarification';

export interface TriageQuestion {
  id: string;
  text: string;
  area: 'scope' | 'metrics' | 'cost' | 'risk' | 'stakeholders' | 'clarity';
}

export interface TriageResult {
  suggested_title: string;
  problem: string;
  solution: string;
  beneficiaries: string;
  success_metric: string;
  cost_hints: string;
  idea_type: string;
  tags: Record<string, string[]>;
  completeness: 'low' | 'medium' | 'high';
  clarity_score: number;
  missing: string[];
  questions: TriageQuestion[];
}

/** Criterion keys used by score changes, in display order. */
export const CRITERIA: Array<{ key: string; name: string }> = [
  { key: 'business_impact', name: 'Business impact' },
  { key: 'strategic_alignment', name: 'Strategic alignment' },
  { key: 'feasibility', name: 'Feasibility' },
  { key: 'cost_effectiveness', name: 'Cost effectiveness' },
  { key: 'innovation', name: 'Innovation' },
  { key: 'clarity', name: 'Clarity' },
];

export interface CriterionScore {
  score: number;
  rationale: string;
}

export interface DuplicateMatch {
  idea_id?: string; // full view
  id?: string; // submitter view
  title: string;
  department: string;
  status?: string;
  similarity?: number;
  relation: 'duplicate' | 'overlapping' | 'related' | 'unrelated';
  overlap_explanation?: string;
  key_differences?: string;
  recommended_action: 'merge' | 'link' | 'none';
}

export interface DuplicateResult {
  verdict: 'duplicate' | 'overlapping' | 'unique';
  summary?: string;
  matches?: DuplicateMatch[]; // full view
  similar_ideas?: DuplicateMatch[]; // submitter view
}

export interface EvaluationResult {
  business_impact: CriterionScore;
  strategic_alignment: CriterionScore;
  innovation: CriterionScore;
  clarity: CriterionScore;
  aligned_priorities: string[];
  strengths: string[];
  concerns: string[];
  summary: string;
}

export interface FeasibilityResult {
  feasibility: CriterionScore;
  technical_complexity: 'low' | 'medium' | 'high';
  dependencies: string[];
  risks: Array<{ risk: string; severity: 'low' | 'medium' | 'high'; mitigation: string }>;
  blockers: string[];
  portfolio_conflicts?: string[];
  summary: string;
}

export interface CostResult {
  cost_effort: CriterionScore;
  effort_size: 'S' | 'M' | 'L' | 'XL';
  person_weeks_low: number;
  person_weeks_high: number;
  estimated_cost_inr_lakh_low: number;
  estimated_cost_inr_lakh_high: number;
  recurring_cost_note: string;
  team_roles: string[];
  assumptions: string[];
  summary: string;
}

export interface ImprovementResult {
  implementation_plan?: string[];
  needs_clarification: boolean;
  clarifying_questions: string[];
  mvp_scope: string;
  out_of_scope_for_mvp: string[];
  suggestions: Array<{ area: string; suggestion: string; why: string }>;
  success_metrics: Array<{ metric: string; baseline: string; target: string; how_to_measure: string }>;
  refined_title: string;
  refined_description: string;
  refined_expected_impact: string;
}

export interface PriorityResult {
  priority_score: number;
  priority_band: 'P1' | 'P2' | 'P3' | 'P4';
  breakdown: Array<{ criterion: string; score: number; weight: number; weighted_points: number }>;
  recommended_status: 'approved' | 'needs_revision' | 'parked';
  recommended_action: string;
  merge_with_idea_ids: string[];
  decision_rationale: string;
  next_steps: string[];
  confidence: 'low' | 'medium' | 'high';
}

export interface AgentRun<T = unknown> {
  status: RunStatus;
  result?: T | null;
  error?: string | null;
}

/** Full review (reviewers) or the submitter view (author): the same keys, fewer of them for the author. */
export interface AiReview {
  id?: string; // full view
  review_id?: string; // submitter view
  idea_id?: string;
  status: ReviewStatus;
  kind?: 'full' | 'update';
  created_at?: string;
  model?: string;
  /** full view: the reviewers' one score (R2) */
  scores?: ReviewScores;
  /** full view: review metadata */
  meta?: { score_changes?: Record<string, [number, number]>; answers_seen?: Record<string, string>; previous_review_id?: string | null };
  /** submitter view: the same two fields inline */
  score_changes?: Record<string, [number, number]>;
  answers_seen?: Record<string, string>;
  triage?: TriageResult | { status: RunStatus };
  agents?: Partial<Record<AgentName, AgentRun>>; // full view
  // submitter view: results inline, keyed by agent
  duplicate?: DuplicateResult | { status: RunStatus };
  evaluation?: EvaluationResult | { status: RunStatus };
  feasibility?: FeasibilityResult | { status: RunStatus };
  cost?: CostResult | { status: RunStatus };
  improvement?: ImprovementResult | { status: RunStatus };
}

/** The AI's questions as a conversation with the author. */
export interface ClarifyMessage {
  role: 'ai' | 'user';
  text: string;
  at: string;
  saved?: string[];
}

export interface Conversation {
  reviewId: string | null;
  reviewStatus: string | null;
  questions: TriageQuestion[];
  answered: Record<string, string>;
  done: boolean;
  messages: ClarifyMessage[];
}

/** R2: the reviewers' one score, computed in code from the Assess scores (full view only). */
export interface ReviewScores {
  state: 'scored' | 'pending' | 'needs_clarification' | 'failed' | 'none';
  priority_score?: number;
  priority_band?: 'P1' | 'P2' | 'P3' | 'P4';
  breakdown?: Array<{ criterion: string; score: number; weight: number; weighted_points: number }>;
  average?: number;
}

/** One row of GET /ai/scores: an idea's reviewer score, AI recommendation and closest similar idea. */
export interface IdeaScore {
  state: ReviewScores['state'] | 'own';
  priorityScore?: number | null;
  priorityBand?: ReviewScores['priority_band'] | null;
  average?: number | null;
  recommendation?: 'approved' | 'needs_revision' | 'parked' | null;
  /** source 'ai': the Overlap step's judged match; 'index': the similarity index alone (the Overlap step did not run). */
  topMatch?: { ideaId: string; similarity: number | null; relation: string | null; source?: 'ai' | 'index' } | null;
}

/** The text a reviewer sees for an idea's score, e.g. "68 · P2", "Needs clarification". */
export function scoreText(s: IdeaScore | undefined): string {
  switch (s?.state) {
    case 'scored':
      return `${Math.round(s.priorityScore ?? 0)} · ${s.priorityBand}`;
    case 'needs_clarification':
      return 'Needs clarification';
    case 'pending':
      return 'Scoring…';
    case 'own':
      return 'Your idea';
    default:
      return 'No score yet';
  }
}

/** Sort key: the priority score, or -1 when there is none (those sort last). */
export const scoreValue = (s: IdeaScore | undefined) => (s?.state === 'scored' ? (s.priorityScore ?? -1) : -1);

export interface ReviewEnvelope {
  view: 'full' | 'submitter';
  review: AiReview | null;
}

export interface SimilarHit {
  idea_id: string;
  title: string;
  department: string;
  status: string;
  similarity: number;
}

export interface SimilarResult {
  similarIdeas: SimilarHit[];
  likelyDuplicate: boolean;
  hint: string | null;
}

export type AssistantMode = 'submitter' | 'reviewer' | 'owner';

export interface AssistantDraft {
  type: string;
  idea_ids: string[];
  payload: Record<string, unknown>;
}

export interface AssistantReply {
  sessionId: string;
  role: AssistantMode;
  reply: string;
  reviewTriggered: string | null;
  drafts: AssistantDraft[];
}

/** One agent's state and result, whichever view the backend returned. */
export function agentOf<T>(env: ReviewEnvelope | null | undefined, name: AgentName): { status: RunStatus | 'none'; result: T | null; error?: string | null } {
  const r = env?.review;
  if (!r) return { status: 'none', result: null };
  if (r.agents) {
    const run = r.agents[name];
    return run ? { status: run.status, result: (run.result as T) ?? null, error: run.error } : { status: 'none', result: null };
  }
  const v = (r as unknown as Record<string, unknown>)[name] as Record<string, unknown> | undefined;
  if (!v) return { status: 'none', result: null };
  return 'status' in v && Object.keys(v).length === 1 ? { status: v['status'] as RunStatus, result: null } : { status: 'completed', result: v as T };
}

/** Score changes against the previous review, and the answers the latest review read (either view). */
export function reviewMeta(env: ReviewEnvelope | null | undefined): { scoreChanges: Record<string, [number, number]>; answersSeen: Record<string, string> } {
  const r = env?.review;
  return {
    scoreChanges: r?.meta?.score_changes ?? r?.score_changes ?? {},
    answersSeen: r?.meta?.answers_seen ?? r?.answers_seen ?? {},
  };
}

/** "under_review" / "Under Review" -> "Under Review". */
export const statusLabel = (s: string | undefined) =>
  (s ?? '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const POLL_MS = 3000;
/** How long to keep polling for the deferred priority step (reviewers), in polls. */
const PRIORITY_POLLS = 40;

@Injectable({ providedIn: 'root' })
export class AiService {
  private readonly http = inject(HttpClient);
  private readonly base = `${API_BASE}/ai`;

  /** null until checked; then whether Claude is configured and reachable. */
  readonly available = signal<boolean | null>(null);

  private readonly reviews = new Map<string, WritableSignal<ReviewEnvelope | null>>();
  private readonly errors = new Map<string, WritableSignal<string>>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly priorityPolls = new Map<string, number>();
  private readonly auth = inject(AuthService);
  /** R2: every idea's reviewer score, loaded with loadScores() (reviewers in Review mode only). */
  readonly scores = signal<Record<string, IdeaScore>>({});
  private scoresLoadedAt = 0;

  constructor() {
    // A reviewer account switching mode sees a different view of the same review (full or submitter):
    // drop what is cached so every page loads the view for the new mode.
    const auth = this.auth;
    let last = untracked(auth.mode);
    effect(() => {
      const mode = auth.mode();
      if (mode === last) return;
      last = mode;
      untracked(() => this.forget());
    });
  }

  /** Clears every cached review and stops polling; pages load again through watch(). */
  private forget(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.priorityPolls.clear();
    for (const r of this.reviews.values()) r.set(null);
    for (const e of this.errors.values()) e.set('');
    this.scores.set({});
    this.scoresLoadedAt = 0;
  }

  /** R2: loads every idea's reviewer score in one call. Reused for 15 s unless forced. Reviewers only. */
  async loadScores(force = false): Promise<void> {
    if (!this.auth.isReviewer() || (!force && Date.now() - this.scoresLoadedAt < 15_000)) return;
    this.scoresLoadedAt = Date.now();
    try {
      this.scores.set(await firstValueFrom(this.http.get<Record<string, IdeaScore>>(`${this.base}/scores`)));
    } catch {
      this.scoresLoadedAt = 0; // try again next time; pages show "No score yet" meanwhile
    }
  }

  /** What each department's ideas usually aim at, with an example (conf/department_questions.yaml); loaded once. */
  readonly departmentGuides = signal<Record<string, { name: string; focus: string; example: string }>>({});
  private guidesLoaded = false;

  async loadDepartmentGuides(): Promise<void> {
    if (this.guidesLoaded) return;
    this.guidesLoaded = true;
    try {
      this.departmentGuides.set(await firstValueFrom(this.http.get<Record<string, { name: string; focus: string; example: string }>>(`${this.base}/departments`)));
    } catch {
      this.guidesLoaded = false; // no hint this time; try again on the next visit
    }
  }

  /** The signed-in user's own ideas: AI review state and plain average (no priority). For the dashboard's My ideas. */
  readonly myScores = signal<Record<string, { state: IdeaScore['state']; average: number | null }>>({});

  async loadMyScores(): Promise<void> {
    try {
      this.myScores.set(await firstValueFrom(this.http.get<Record<string, { state: IdeaScore['state']; average: number | null }>>(`${this.base}/my-scores`)));
    } catch {
      /* the column shows "—" until the next load */
    }
  }

  /** Whether the AI service is reachable, and which model reviews ideas (for the Submit page notice). */
  status(): Promise<{ enabled: boolean; ok: boolean; model?: string }> {
    return firstValueFrom(this.http.get<{ enabled: boolean; ok: boolean; model?: string }>(`${this.base}/status`));
  }

  async checkStatus(): Promise<boolean> {
    try {
      const s = await firstValueFrom(this.http.get<{ enabled: boolean; ok: boolean }>(`${this.base}/status`));
      this.available.set(s.enabled && s.ok);
    } catch {
      this.available.set(false);
    }
    return this.available()!;
  }

  /** The cached review for an idea; call watch() to load and keep it fresh. */
  review(ideaId: string): Signal<ReviewEnvelope | null> {
    return this.slot(this.reviews, ideaId, null);
  }

  error(ideaId: string): Signal<string> {
    return this.slot(this.errors, ideaId, '');
  }

  /** Loads the review and polls while agents are still running. */
  async watch(ideaId: string): Promise<void> {
    clearTimeout(this.timers.get(ideaId));
    try {
      const env = await firstValueFrom(this.http.get<ReviewEnvelope>(`${this.base}/ideas/${ideaId}/review`));
      this.slot(this.reviews, ideaId, null).set(env);
      this.slot(this.errors, ideaId, '').set('');
      this.syncScore(ideaId, env);
      const running = env.review && (env.review.status === 'queued' || env.review.status === 'running');
      // Reviewers: the priority step runs after the review (C6); keep polling for a while until it lands.
      const priority = env.view === 'full' && env.review?.status === 'completed' ? env.review.agents?.priority?.status : undefined;
      const polls = this.priorityPolls.get(ideaId) ?? 0;
      const waitingForPriority = (priority === 'queued' || priority === 'running') && polls < PRIORITY_POLLS;
      this.priorityPolls.set(ideaId, waitingForPriority ? polls + 1 : 0);
      if (running || waitingForPriority) this.timers.set(ideaId, setTimeout(() => void this.watch(ideaId), POLL_MS));
    } catch (e) {
      this.slot(this.errors, ideaId, '').set(errorMessage(e));
    }
  }

  /** A finished review seen on an idea page updates that idea's queue score, so the two never disagree. */
  private syncScore(ideaId: string, env: ReviewEnvelope): void {
    const s = env.view === 'full' ? env.review?.scores : undefined;
    if (!s || s.state === 'pending' || !this.auth.isReviewer()) return;
    const old = this.scores()[ideaId];
    this.scores.update((all) => ({
      ...all,
      [ideaId]: { ...old, state: s.state, priorityScore: s.priority_score ?? null, priorityBand: s.priority_band ?? null, average: s.average ?? null },
    }));
  }

  /** Expect a review that the backend starts in the background (submit, reshare, follow-up answer). */
  expect(ideaId: string, attempts = 5): void {
    let n = 0;
    const tick = async () => {
      await this.watch(ideaId);
      const r = this.review(ideaId)();
      if ((!r?.review || ['completed', 'failed', 'needs_clarification'].includes(r.review.status)) && ++n < attempts) {
        this.timers.set(ideaId, setTimeout(tick, 1500));
      }
    };
    void tick();
  }

  stop(ideaId: string): void {
    clearTimeout(this.timers.get(ideaId));
  }

  /** Author: "Update my review" (the backend picks the kind from the role). Reviewer: "Re-run" (full).
   * Resolves to true when nothing changed and the latest review was reused (no new AI run). */
  async rerun(ideaId: string): Promise<boolean> {
    const r = await firstValueFrom(this.http.post<{ reviewId: string; reused: boolean }>(`${this.base}/ideas/${ideaId}/review`, {}));
    await this.watch(ideaId);
    return r.reused;
  }

  /** D1 "Check my idea": Triage only, on the author's draft. */
  async checkDraft(ideaId: string): Promise<boolean> {
    const r = await firstValueFrom(this.http.post<{ reused: boolean }>(`${this.base}/ideas/${ideaId}/check`, {}));
    this.expect(ideaId);
    return r.reused;
  }

  conversation(ideaId: string): Promise<Conversation> {
    return firstValueFrom(this.http.get<Conversation>(`${this.base}/ideas/${ideaId}/clarify`));
  }

  /** One message to the AI. The idea's answers (with any the AI just saved) come back in `answers`. */
  sendToConversation(ideaId: string, message: string): Promise<Conversation & { answers: FollowUpAnswer[] }> {
    return firstValueFrom(this.http.post<Conversation & { answers: FollowUpAnswer[] }>(`${this.base}/ideas/${ideaId}/clarify`, { message }));
  }

  similar(title: string, description: string): Promise<SimilarResult> {
    return firstValueFrom(this.http.post<SimilarResult>(`${this.base}/similar`, { title, description }));
  }

  ask(body: {
    mode: AssistantMode;
    message: string;
    sessionId?: string | null;
    ideaId?: string | null;
    draft?: { title: string; department: string; description: string } | null;
  }): Promise<AssistantReply> {
    return firstValueFrom(this.http.post<AssistantReply>(`${this.base}/assistant`, body));
  }

  mergeDraft(ideaIds: string[]): Promise<Record<string, unknown>> {
    return firstValueFrom(this.http.post<Record<string, unknown>>(`${this.base}/merge`, { ideaIds }));
  }

  executionPlanDraft(ideaId: string): Promise<Record<string, unknown>> {
    return firstValueFrom(this.http.post<Record<string, unknown>>(`${this.base}/ideas/${ideaId}/execution-plan`, {}));
  }

  committeeSummary(ideaId: string): Promise<Record<string, unknown>> {
    return firstValueFrom(this.http.post<Record<string, unknown>>(`${this.base}/ideas/${ideaId}/committee-summary`, {}));
  }

  private slot<T>(map: Map<string, WritableSignal<T>>, key: string, initial: T): WritableSignal<T> {
    let s = map.get(key);
    if (!s) {
      s = signal(initial);
      map.set(key, s);
    }
    return s;
  }
}
