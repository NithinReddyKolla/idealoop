import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal, type Signal, type WritableSignal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { API_BASE, errorMessage } from './api.service';

/**
 * Claude AI (idealoopai/ai-service), reached only through this app's backend (/api/ai/...).
 * The backend decides what each user may see: reviewers get the full review; the author gets the
 * submitter view (no overall priority, band or recommendation; other ideas as title/department/status).
 */

export type AgentName = 'duplicate' | 'evaluation' | 'feasibility' | 'cost' | 'improvement' | 'priority';
export type RunStatus = 'queued' | 'running' | 'completed' | 'failed';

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
  status: RunStatus;
  model?: string;
  agents?: Partial<Record<AgentName, AgentRun>>; // full view
  // submitter view: results inline, keyed by agent
  duplicate?: DuplicateResult | { status: RunStatus };
  evaluation?: EvaluationResult | { status: RunStatus };
  feasibility?: FeasibilityResult | { status: RunStatus };
  cost?: CostResult | { status: RunStatus };
  improvement?: ImprovementResult | { status: RunStatus };
}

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

/** "under_review" / "Under Review" -> "Under Review". */
export const statusLabel = (s: string | undefined) =>
  (s ?? '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const POLL_MS = 3000;

@Injectable({ providedIn: 'root' })
export class AiService {
  private readonly http = inject(HttpClient);
  private readonly base = `${API_BASE}/ai`;

  /** null until checked; then whether Claude is configured and reachable. */
  readonly available = signal<boolean | null>(null);

  private readonly reviews = new Map<string, WritableSignal<ReviewEnvelope | null>>();
  private readonly errors = new Map<string, WritableSignal<string>>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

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
      const running = env.review && (env.review.status === 'queued' || env.review.status === 'running');
      if (running) this.timers.set(ideaId, setTimeout(() => void this.watch(ideaId), POLL_MS));
    } catch (e) {
      this.slot(this.errors, ideaId, '').set(errorMessage(e));
    }
  }

  /** Expect a review that the backend starts in the background (submit, reshare, follow-up answer). */
  expect(ideaId: string, attempts = 5): void {
    let n = 0;
    const tick = async () => {
      await this.watch(ideaId);
      const r = this.review(ideaId)();
      if ((!r?.review || r.review.status === 'completed' || r.review.status === 'failed') && ++n < attempts) {
        this.timers.set(ideaId, setTimeout(tick, 1500));
      }
    };
    void tick();
  }

  stop(ideaId: string): void {
    clearTimeout(this.timers.get(ideaId));
  }

  /** Resolves to true when nothing changed and the latest review was reused (no new AI run). */
  async rerun(ideaId: string): Promise<boolean> {
    const r = await firstValueFrom(this.http.post<{ reviewId: string; reused: boolean }>(`${this.base}/ideas/${ideaId}/review`, {}));
    await this.watch(ideaId);
    return r.reused;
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
