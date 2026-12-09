/**
 * Claude review panels, shared by the idea page and the review workspace.
 * `app-ai-evaluation` loads the review and keeps it fresh; the other panels read the same cached review.
 */
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked, type OnDestroy } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  AiService,
  agentOf,
  statusLabel,
  type AgentName,
  type CostResult,
  type DuplicateMatch,
  type DuplicateResult,
  type EvaluationResult,
  type FeasibilityResult,
  type ImprovementResult,
  type PriorityResult,
  type ReviewEnvelope,
} from '../../core/ai.service';
import { errorMessage } from '../../core/api.service';
import { IdeaStore } from '../../core/idea-store.service';
import { ToastService } from '../../core/toast.service';
import type { Idea } from '../../core/models';
import { ScoreRingComponent } from '../../ui/charts';
import { ConfirmService, IconComponent, ModalComponent } from '../../ui/ui';

const AGENT_LABEL: Record<AgentName, string> = {
  duplicate: 'Duplicates',
  evaluation: 'Evaluation',
  feasibility: 'Feasibility',
  cost: 'Cost & effort',
  improvement: 'Improvements',
  priority: 'Priority',
};

const STATUS_FOR: Record<string, string> = { approved: 'Approved', needs_revision: 'Needs Revision', parked: 'Parked' };

/** Agent progress, the six criteria and (for reviewers) the priority score. Loads and polls the review. */
@Component({
  selector: 'app-ai-evaluation',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent, ScoreRingComponent],
  template: `
    <div class="card-head">
      <h3 class="row gap-6"><svg icon="sparkles"></svg> Claude AI review</h3>
      @if (canRerun() && available() !== false) {
        <button type="button" class="btn ghost sm" [disabled]="busy() || running()" (click)="rerun()"><svg icon="refresh" class="sm"></svg> {{ hasReview() ? 'Re-run' : 'Run review' }}</button>
      }
    </div>
    @if (available() === false) {
      <div class="callout warn"><svg icon="alert" class="sm"></svg><span class="small">The Claude AI service is not reachable right now. Reviews appear here once it is running.</span></div>
    } @else if (error()) {
      <div class="callout bad"><svg icon="alert" class="sm"></svg><span class="small">{{ error() }}</span></div>
    } @else if (!hasReview()) {
      <div class="small muted">{{ loaded() ? 'No Claude review yet.' + (canRerun() ? ' Run one to score this idea.' : '') : 'Loading the AI review…' }}</div>
    } @else {
      <div class="row wrap gap-6 mb-12">
        @for (a of agents(); track a.name) {
          <span class="tag" [class.gray]="a.status === 'queued'" [attr.data-tip]="a.error || null">
            @switch (a.status) {
              @case ('completed') { <svg icon="check_circle" class="sm" style="color: var(--good-ink)"></svg> }
              @case ('failed') { <svg icon="alert" class="sm" style="color: var(--bad-ink)"></svg> }
              @case ('running') { <span class="spinner" style="width: 10px; height: 10px"></span> }
              @default { <svg icon="clock" class="sm"></svg> }
            }
            {{ a.label }}
          </span>
        }
      </div>
      @if (priority(); as p) {
        <div class="row mb-12" style="gap: 16px">
          <app-score-ring [score]="p.priority_score / 10" />
          <div>
            <div class="bold">Priority {{ p.priority_band }} · {{ p.priority_score }}/100</div>
            <div class="xs muted">Weighted from the criteria below (computed, not guessed)</div>
          </div>
        </div>
      }
      @for (c of criteria(); track c.name) {
        <div class="score-row" [attr.data-tip]="c.name + '\n' + c.rationale">
          <span [class.small]="compact()">{{ c.name }}</span>
          <div class="bar"><span [style.width.%]="c.score * 10"></span></div>
          <span class="right bold small">{{ c.score }}/10</span>
        </div>
        @if (!compact()) {
          <div class="xs muted" style="margin: -2px 0 8px">{{ c.rationale }}</div>
        }
      } @empty {
        @if (running()) {
          <div class="small muted row gap-6"><span class="spinner"></span> Claude is reviewing this idea…</div>
        }
      }
      @if (summary()) {
        <div class="small mt-8">{{ summary() }}</div>
      }
      <div class="xs muted mt-8 row gap-4"><svg icon="sparkles" class="sm"></svg> Claude · {{ isFull() ? 'full reviewer view' : 'feedback on your idea' }} · hover a criterion for its rationale</div>
    }
  `,
})
export class AiEvaluationComponent implements OnDestroy {
  readonly ideaId = input.required<string>();
  readonly canRerun = input(false);
  readonly compact = input(false);

  private readonly ai = inject(AiService);
  private readonly toast = inject(ToastService);
  protected readonly available = this.ai.available;
  protected readonly busy = signal(false);
  protected readonly loaded = signal(false);

  protected readonly env = computed(() => this.ai.review(this.ideaId())());
  protected readonly error = computed(() => this.ai.error(this.ideaId())());
  protected readonly hasReview = computed(() => !!this.env()?.review);
  protected readonly isFull = computed(() => this.env()?.view === 'full');
  protected readonly running = computed(() => ['queued', 'running'].includes(this.env()?.review?.status ?? ''));
  protected readonly agents = computed(() =>
    (Object.keys(AGENT_LABEL) as AgentName[])
      .filter((n) => this.isFull() || n !== 'priority')
      .map((n) => ({ name: n, label: AGENT_LABEL[n], ...agentOf(this.env(), n) }))
      .filter((a) => a.status !== 'none'),
  );
  protected readonly priority = computed(() => agentOf<PriorityResult>(this.env(), 'priority').result);
  protected readonly criteria = computed(() => {
    const ev = agentOf<EvaluationResult>(this.env(), 'evaluation').result;
    const fe = agentOf<FeasibilityResult>(this.env(), 'feasibility').result;
    const co = agentOf<CostResult>(this.env(), 'cost').result;
    return [
      ev && { name: 'Business impact', ...ev.business_impact },
      ev && { name: 'Strategic alignment', ...ev.strategic_alignment },
      fe && { name: 'Feasibility', ...fe.feasibility },
      co && { name: 'Cost effectiveness', ...co.cost_effort },
      ev && { name: 'Innovation', ...ev.innovation },
      ev && { name: 'Clarity', ...ev.clarity },
    ].filter((c): c is { name: string; score: number; rationale: string } => !!c);
  });
  protected readonly summary = computed(() => agentOf<EvaluationResult>(this.env(), 'evaluation').result?.summary ?? '');

  constructor() {
    if (this.ai.available() === null) void this.ai.checkStatus();
    effect(() => {
      const id = this.ideaId();
      untracked(() => {
        this.loaded.set(false);
        void this.ai.watch(id).then(() => this.loaded.set(true));
      });
    });
  }

  ngOnDestroy(): void {
    this.ai.stop(this.ideaId());
  }

  protected async rerun(): Promise<void> {
    this.busy.set(true);
    try {
      const reused = await this.ai.rerun(this.ideaId());
      this.toast.show(reused ? 'Nothing has changed since the last review, so it was kept.' : 'The AI is re-reviewing this idea.');
    } catch (e) {
      this.toast.error(errorMessage(e));
    }
    this.busy.set(false);
  }
}

/** Feasibility (risks, dependencies, blockers) and cost (size, person-weeks, INR range). */
@Component({
  selector: 'app-ai-feasibility-cost',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    @if (cost(); as c) {
      <div class="row wrap gap-6">
        <span class="tag">Effort {{ c.effort_size }}</span>
        <span class="tag">{{ c.person_weeks_low }}–{{ c.person_weeks_high }} person-weeks</span>
        <span class="tag">₹{{ c.estimated_cost_inr_lakh_low }}–{{ c.estimated_cost_inr_lakh_high }} lakh</span>
      </div>
      <div class="small mt-8">{{ c.summary }}</div>
      @if (c.recurring_cost_note && c.recurring_cost_note !== 'none') {
        <div class="xs muted mt-4">Recurring: {{ c.recurring_cost_note }}</div>
      }
    }
    @if (feas(); as f) {
      <div class="section-title mt-16">Feasibility · {{ f.technical_complexity }} complexity</div>
      <div class="small">{{ f.summary }}</div>
      @for (b of f.blockers; track b) {
        <div class="callout bad mt-8" style="padding: 8px 10px"><svg icon="x" class="sm"></svg><span class="small"><b>Blocker:</b> {{ b }}</span></div>
      }
      @if (f.risks.length) {
        <div class="section-title mt-12">Risks</div>
        @for (r of f.risks; track r.risk) {
          <div class="small mb-8"><span class="tag" [class.gray]="r.severity === 'low'">{{ r.severity }}</span> {{ r.risk }}<div class="xs muted">Mitigation: {{ r.mitigation }}</div></div>
        }
      }
      @if (f.dependencies.length) {
        <div class="section-title mt-12">Depends on</div>
        <div class="row wrap gap-6">@for (d of f.dependencies; track d) {<span class="tag gray">{{ d }}</span>}</div>
      }
      @for (p of f.portfolio_conflicts ?? []; track p) {
        <div class="xs mt-8 row top gap-4"><svg icon="link" class="sm"></svg> {{ p }}</div>
      }
    }
    @if (!cost() && !feas()) {
      <div class="small muted">Appears when the Claude review finishes.</div>
    }
  `,
})
export class AiFeasibilityCostComponent {
  readonly ideaId = input.required<string>();
  private readonly ai = inject(AiService);
  private readonly env = computed(() => this.ai.review(this.ideaId())());
  protected readonly cost = computed(() => agentOf<CostResult>(this.env(), 'cost').result);
  protected readonly feas = computed(() => agentOf<FeasibilityResult>(this.env(), 'feasibility').result);
}

/** MVP scope, suggestions, success metrics and a refined rewrite. */
@Component({
  selector: 'app-ai-improvements',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    @if (imp(); as m) {
      @if (m.needs_clarification) {
        <div class="callout warn mb-12"><svg icon="info" class="sm"></svg><span class="small">Too vague to evaluate with confidence: answer the AI follow-up questions.</span></div>
      }
      <div class="section-title">Start with this MVP</div>
      <div class="small">{{ m.mvp_scope }}</div>
      <div class="section-title mt-16">Suggested improvements</div>
      <div class="col gap-6">
        @for (s of m.suggestions; track s.suggestion) {
          <div class="row top small" style="gap: 8px" [attr.data-tip]="s.why">
            <span class="tag gray" style="flex: none">{{ s.area }}</span><span>{{ s.suggestion }}</span>
          </div>
        }
      </div>
      @if (m.success_metrics.length) {
        <div class="section-title mt-16">Success metrics</div>
        @for (k of m.success_metrics; track k.metric) {
          <div class="small mb-8"><b>{{ k.metric }}</b>: {{ k.baseline }} → {{ k.target }}<div class="xs muted">{{ k.how_to_measure }}</div></div>
        }
      }
      @if (showRefined()) {
        <details class="mt-12">
          <summary class="small bold" style="cursor: pointer">Suggested rewrite</summary>
          <div class="small bold mt-8">{{ m.refined_title }}</div>
          <div class="small mt-4" style="white-space: pre-wrap">{{ m.refined_description }}</div>
          <div class="xs muted mt-4">Impact: {{ m.refined_expected_impact }}</div>
        </details>
      }
    } @else {
      <div class="small muted">Appears when the Claude review finishes.</div>
    }
  `,
})
export class AiImprovementsComponent {
  readonly ideaId = input.required<string>();
  readonly showRefined = input(true);
  private readonly ai = inject(AiService);
  protected readonly imp = computed(() => agentOf<ImprovementResult>(this.ai.review(this.ideaId())(), 'improvement').result);
}

/** Overlapping ideas Claude found, with how they overlap; reviewers can link, merge, or draft a merged idea. */
@Component({
  selector: 'app-ai-similar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, IconComponent, ModalComponent],
  template: `
    @if (dup(); as d) {
      @if (d.summary) {
        <div class="small mb-8">{{ d.summary }}</div>
      }
      @for (m of matches(); track m.id) {
        <div class="list-item" style="padding: 10px 0; align-items: flex-start">
          <span class="list-icon" [class.tone-red]="m.relation === 'duplicate'" [class.tone-amber]="m.relation !== 'duplicate'"><svg icon="link"></svg></span>
          <div class="grow">
            <a class="small bold" [routerLink]="['/ideas', m.id]">{{ m.id }} · {{ m.title }}</a>
            <div class="xs muted mt-4">{{ m.department }}@if (m.status) { · {{ label(m.status) }} } · {{ m.relation }} → {{ m.recommended_action }}</div>
            @if (m.overlap_explanation) {
              <div class="xs mt-4"><b>Overlap:</b> {{ m.overlap_explanation }}</div>
            }
            @if (m.key_differences) {
              <div class="xs mt-4 muted"><b>Differences:</b> {{ m.key_differences }}</div>
            }
            @if (reviewer() && idea(); as i) {
              <div class="row gap-6 mt-8">
                <button type="button" class="btn xs" [disabled]="i.links.includes(m.id) || busy()" (click)="link(m.id)"><svg icon="link" class="sm"></svg> {{ i.links.includes(m.id) ? 'Linked' : 'Link' }}</button>
                <button type="button" class="btn xs" [disabled]="!!i.mergedInto || busy()" (click)="merge(m.id)"><svg icon="merge" class="sm"></svg> Merge into</button>
              </div>
            }
          </div>
          @if (m.similarity != null) {
            <span class="pill" [class.s-NeedsRevision]="m.relation === 'duplicate'" [class.s-UnderReview]="m.relation !== 'duplicate'" data-tip="Embedding similarity\nClaude judged the relation">{{ pct(m.similarity) }}%</span>
          }
        </div>
      } @empty {
        <div class="small muted">No overlapping ideas found.</div>
      }
      @if (reviewer() && matches().length) {
        <button type="button" class="btn sm mt-8" [disabled]="busy()" (click)="draftMerge()"><svg icon="sparkles" class="sm"></svg> Draft a merged idea with Claude</button>
      }
    } @else {
      <div class="small muted">Appears when the Claude review finishes.</div>
    }
    @if (merged(); as mg) {
      <app-modal title="Claude's merged idea (draft)" [wide]="true" (closed)="merged.set(null)">
        <div class="bold">{{ mg['title'] }}</div>
        <div class="xs muted mt-4">Proposed owner: {{ mg['department'] }}</div>
        <div class="small mt-8" style="white-space: pre-wrap">{{ mg['description'] }}</div>
        <div class="small mt-8"><b>Expected impact:</b> {{ mg['expected_impact'] }}</div>
        <div class="section-title mt-16">Taken from each idea</div>
        @for (t of asList(mg['what_was_taken_from_each']); track t) { <div class="small">• {{ t }}</div> }
        @if (asList(mg['conflicts_resolved']).length) {
          <div class="section-title mt-12">Conflicts resolved</div>
          @for (t of asList(mg['conflicts_resolved']); track t) { <div class="small">• {{ t }}</div> }
        }
        <div class="xs muted mt-12">{{ mg['contributors_note'] }}</div>
        <div footer>
          <button type="button" class="btn" (click)="copy(mg)"><svg icon="file"></svg> Copy text</button>
          <button type="button" class="btn primary" (click)="merged.set(null)">Close</button>
        </div>
      </app-modal>
    }
  `,
})
export class AiSimilarComponent {
  readonly ideaId = input.required<string>();
  readonly reviewer = input(false);

  private readonly ai = inject(AiService);
  private readonly store = inject(IdeaStore);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  protected readonly busy = signal(false);
  protected readonly merged = signal<Record<string, unknown> | null>(null);
  protected readonly idea = computed<Idea | undefined>(() => this.store.byId(this.ideaId()));
  protected readonly dup = computed(() => agentOf<DuplicateResult>(this.ai.review(this.ideaId())(), 'duplicate').result);
  protected readonly matches = computed(() =>
    ((this.dup()?.matches ?? this.dup()?.similar_ideas ?? []) as DuplicateMatch[]).map((m) => ({ ...m, id: (m.idea_id ?? m.id)! })),
  );
  protected readonly label = statusLabel;
  protected readonly pct = (s: number) => Math.round(s * 100);
  protected readonly asList = (v: unknown) => (Array.isArray(v) ? (v as string[]) : []);

  protected async link(other: string): Promise<void> {
    this.busy.set(true);
    if (await this.store.linkIdeas(this.ideaId(), other)) this.toast.show(`Linked ${this.ideaId()} ↔ ${other}`);
    this.busy.set(false);
  }

  protected async merge(other: string): Promise<void> {
    const id = this.ideaId();
    if (!(await this.confirm.ask('Merge idea?', `${id} will be parked and merged into ${other}. Both ideas stay linked.`, 'Merge'))) return;
    this.busy.set(true);
    if (await this.store.merge(id, other)) this.toast.show('Ideas merged');
    this.busy.set(false);
  }

  protected async draftMerge(): Promise<void> {
    const ids = [this.ideaId(), ...this.matches().filter((m) => m.relation !== 'related').map((m) => m.id)];
    if (ids.length < 2) ids.push(this.matches()[0].id);
    this.busy.set(true);
    try {
      this.merged.set(await this.ai.mergeDraft(ids));
    } catch (e) {
      this.toast.error(errorMessage(e));
    }
    this.busy.set(false);
  }

  protected copy(m: Record<string, unknown>): void {
    const text = `${m['title']}\n\n${m['description']}\n\nExpected impact: ${m['expected_impact']}`;
    void navigator.clipboard?.writeText(text).then(() => this.toast.show('Copied'));
  }
}

/** Reviewer-only: Claude's recommended decision, rationale and next steps. */
@Component({
  selector: 'app-ai-recommendation',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    @if (p(); as r) {
      <div class="callout info">
        <svg icon="sparkles" class="sm"></svg>
        <div class="small">
          <b>Claude recommends: {{ statusFor[r.recommended_status] }}</b> · {{ r.recommended_action.replaceAll('_', ' ') }} · {{ r.confidence }} confidence
          <div class="mt-4">{{ r.decision_rationale }}</div>
          @if (r.merge_with_idea_ids.length) {
            <div class="mt-4">Merge with: {{ r.merge_with_idea_ids.join(', ') }}</div>
          }
          @if (r.next_steps.length) {
            <ul style="margin: 6px 0 0; padding-left: 18px">@for (s of r.next_steps; track s) {<li>{{ s }}</li>}</ul>
          }
          <button type="button" class="btn xs mt-8" (click)="useRationale.emit(r.decision_rationale)"><svg icon="edit" class="sm"></svg> Use as rationale</button>
          <span class="xs muted" style="margin-left: 8px">You decide; this is a recommendation.</span>
        </div>
      </div>
    }
  `,
})
export class AiRecommendationComponent {
  readonly ideaId = input.required<string>();
  readonly useRationale = output<string>();
  private readonly ai = inject(AiService);
  protected readonly statusFor = STATUS_FOR;
  protected readonly p = computed(() => agentOf<PriorityResult>(this.ai.review(this.ideaId())(), 'priority').result);
}

/** The first open clarifying question from Claude's review, for the follow-up chat. */
export function nextClaudeQuestion(env: ReviewEnvelope | null, askedQuestions: string[]): string | null {
  const imp = agentOf<ImprovementResult>(env, 'improvement').result;
  return imp?.clarifying_questions.find((q) => !askedQuestions.includes(q)) ?? null;
}
