/**
 * Claude review panels, shared by the idea page and the review workspace.
 * `app-ai-evaluation` loads the review and keeps it fresh; the other panels read the same cached review.
 */
import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, output, signal, untracked, viewChild, type OnDestroy } from '@angular/core';
import { RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import {
  AiService,
  CRITERIA,
  agentOf,
  reviewMeta,
  statusLabel,
  type Conversation,
  type TriageQuestion,
  type TriageResult,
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
import { markdownToHtml } from '../../core/assistant';
import { AuthService } from '../../core/auth.service';
import { IdeaStore } from '../../core/idea-store.service';
import { ToastService } from '../../core/toast.service';
import type { Idea } from '../../core/models';
import { ScoreRingComponent } from '../../ui/charts';
import { ConfirmService, IconComponent, ModalComponent } from '../../ui/ui';

const AGENT_LABEL: Record<AgentName, string> = {
  triage: 'Triage',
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
      <h3>AI evaluation</h3>
      @if (canRerun() && available() !== false) {
        <button type="button" class="btn ghost sm" [disabled]="busy() || running()" (click)="rerun()"><svg icon="refresh" class="sm"></svg> {{ hasReview() ? 'Re-run' : 'Run review' }}</button>
      }
    </div>
    @if (available() === false) {
      <div class="callout warn"><svg icon="alert" class="sm"></svg><span class="small">The AI service is not reachable right now. The evaluation appears here once it is running.</span></div>
    } @else if (error()) {
      <div class="callout bad"><svg icon="alert" class="sm"></svg><span class="small">{{ error() }}</span></div>
    } @else if (!hasReview()) {
      <div class="small muted">{{ loaded() ? 'No AI review yet.' + (canRerun() ? ' Run one to score this idea.' : '') : 'Loading the AI review…' }}</div>
    } @else {
      @if (isFull()) {
        <div class="row wrap gap-6 mb-12">
          @for (a of agents(); track a.name) {
            <span class="tag" [class.gray]="a.status === 'queued' || a.status === 'skipped'" [attr.data-tip]="a.error || null">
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
      }
      @if (reviewerScore(); as s) {
        <!-- R2: reviewers see one number everywhere, the weighted priority score (0-100) and its band -->
        <div class="row mb-16" style="gap: 18px">
          <app-score-ring [score]="s.priority_score ?? null" [max]="100" label="Priority score" [size]="100" />
          <div>
            <div class="bold row gap-6">Priority score <span class="tag">{{ s.priority_band }}</span></div>
            <div class="xs muted mt-4">{{ bandText(s.priority_band) }} · weighted, reviewers only</div>
          </div>
        </div>
      } @else if (criteria().length) {
        <div class="row mb-16" style="gap: 18px">
          <app-score-ring [score]="average()" [size]="100" />
          <div>
            <div class="bold">Overall score</div>
            <div class="xs muted mt-4">{{ verdict() }}</div>
          </div>
        </div>
      } @else if (running()) {
        <div class="small muted row gap-6"><span class="spinner"></span> The AI is reviewing this idea…</div>
      }
      @if (calculatingPriority()) {
        <div class="small muted row gap-6 mb-12"><span class="spinner"></span> Preparing the AI recommendation…</div>
      }
      @for (c of criteria(); track c.name) {
        <div class="score-row" [attr.data-tip]="c.name + '\n' + c.rationale">
          <span [class.small]="compact()">{{ c.name }}@if (reviewerScore()) {<span class="xs muted"> · {{ weightText(c.key) }}</span>}</span>
          <div class="bar"><span [style.width.%]="(c.score ?? 0) * 10"></span></div>
          @if (c.score === null) {
            <span class="right xs muted">Pending</span>
          } @else {
            <span class="right bold small nowrap">
              @if (c.change; as ch) {
                <span class="xs" [style.color]="ch[1] > ch[0] ? 'var(--good-ink)' : 'var(--bad-ink)'" [attr.data-tip]="'Was ' + ch[0] + '/10'">{{ ch[1] > ch[0] ? '▲' : '▼' }}{{ abs(ch[1] - ch[0]) }}</span>
              }
              {{ c.score }}/10
            </span>
          }
        </div>
      }
      @if (pendingCount()) {
        <div class="callout warn mt-12"><svg icon="info" class="sm"></svg><span class="small">{{ pendingCount() }} criteria pending: answer the AI's questions, then update your review.</span></div>
      }
      @if (reviewerScore(); as s) {
        <details class="how-scored mt-12">
          <summary class="xs">How is the priority score calculated?</summary>
          <div class="xs muted mt-4">
            Each criterion's AI score (0–10) × 10 × its weight, added up to a score out of 100:
            {{ weightList() }}. Innovation is shown but not weighted.
            Bands: P1 from 75, P2 from 60, P3 from 45, P4 below. The score is plain arithmetic on the AI's scores;
            the AI's recommendation is a separate step, and the decision is yours.
          </div>
        </details>
      }
      <div class="xs muted mt-12 row gap-4"><svg icon="sparkles" class="sm"></svg> AI review · hover a criterion for its rationale</div>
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
      .filter((n) => this.isFull() || (n !== 'priority' && n !== 'duplicate'))
      .map((n) => ({ name: n, label: AGENT_LABEL[n], ...agentOf(this.env(), n) }))
      .filter((a) => a.status !== 'none'),
  );
  /** R2: the reviewers' one score (full view, once Assess has scored the idea). */
  protected readonly reviewerScore = computed(() => {
    const s = this.isFull() ? this.env()?.review?.scores : undefined;
    return s?.state === 'scored' ? s : null;
  });
  private readonly weights = computed(
    () => Object.fromEntries((this.reviewerScore()?.breakdown ?? []).map((b) => [b.criterion, b.weight])) as Record<string, number>,
  );
  protected weightText(key: string): string {
    const w = this.weights()[key];
    return w ? `${Math.round(w * 100)}%` : 'not weighted';
  }
  protected readonly weightList = computed(() =>
    CRITERIA.filter((c) => this.weights()[c.key]).map((c) => `${c.name} ${Math.round(this.weights()[c.key] * 100)}%`).join(', '),
  );
  protected bandText(band: string | undefined): string {
    return ({ P1: 'Top priority', P2: 'High priority', P3: 'Medium priority', P4: 'Low priority' } as Record<string, string>)[band ?? ''] ?? '';
  }
  /** The review stopped after Triage: the idea is too vague to assess (C2). */
  protected readonly stopped = computed(() => this.env()?.review?.status === 'needs_clarification');
  /** Reviewers: the priority step is deferred (C6) and runs after the review. */
  protected readonly calculatingPriority = computed(() => {
    const p = agentOf<PriorityResult>(this.env(), 'priority').status;
    return this.isFull() && this.env()?.review?.status === 'completed' && (p === 'queued' || p === 'running');
  });
  protected readonly criteria = computed(() => {
    const changes = reviewMeta(this.env()).scoreChanges;
    const changed = (key: string) => {
      const ch = changes[key];
      return ch && ch[0] !== ch[1] ? ch : null;
    };
    if (this.stopped()) {
      const tri = agentOf<TriageResult>(this.env(), 'triage').result;
      return CRITERIA.map((c) =>
        c.key === 'clarity' && tri
          ? { key: c.key, name: c.name, score: tri.clarity_score as number | null, rationale: 'Too little detail to assess yet.', change: changed(c.key) }
          : { key: c.key, name: c.name, score: null, rationale: 'Pending: answer the questions', change: null },
      );
    }
    const ev = agentOf<EvaluationResult>(this.env(), 'evaluation').result;
    const fe = agentOf<FeasibilityResult>(this.env(), 'feasibility').result;
    const co = agentOf<CostResult>(this.env(), 'cost').result;
    const found: Record<string, { score: number; rationale: string } | undefined> = {
      business_impact: ev?.business_impact,
      strategic_alignment: ev?.strategic_alignment,
      feasibility: fe?.feasibility,
      cost_effectiveness: co?.cost_effort,
      innovation: ev?.innovation,
      clarity: ev?.clarity,
    };
    return CRITERIA.filter((c) => found[c.key]).map((c) => ({
      key: c.key,
      name: c.name,
      score: found[c.key]!.score as number | null,
      rationale: found[c.key]!.rationale,
      change: changed(c.key),
    }));
  });
  protected readonly summary = computed(() => agentOf<EvaluationResult>(this.env(), 'evaluation').result?.summary ?? '');
  /** The plain average of the scored criteria (not the reviewers' weighted priority). */
  protected readonly average = computed(() => {
    const scored = this.criteria().filter((c) => c.score !== null).map((c) => c.score as number);
    return this.stopped() || !scored.length ? null : Math.round((scored.reduce((a, b) => a + b, 0) / scored.length) * 10) / 10;
  });
  protected readonly verdict = computed(() => {
    const a = this.average();
    if (a === null) return 'Pending: answer the AI\'s questions';
    if (a >= 8) return 'Strong idea';
    if (a >= 6.5) return 'Promising, a few gaps';
    if (a >= 5.5) return 'Needs some refinement';
    return 'Needs significant refinement';
  });
  protected readonly pendingCount = computed(() => this.criteria().filter((c) => c.score === null).length);
  protected readonly abs = Math.abs;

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

/**
 * Cost and feasibility in a few lines (review page): effort, person-weeks, the INR range, complexity, any
 * blocker and the top risk. Summaries, mitigations and the recurring cost are in tooltips.
 */
@Component({
  selector: 'app-ai-feasibility-cost',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    @if (cost(); as c) {
      <div class="row wrap gap-6" [attr.data-tip]="c.summary">
        <span class="tag">Effort {{ c.effort_size }}</span>
        <span class="tag">{{ c.person_weeks_low }}–{{ c.person_weeks_high }} person-weeks</span>
        <span class="tag" [attr.data-tip]="recurring(c)">₹{{ c.estimated_cost_inr_lakh_low }}–{{ c.estimated_cost_inr_lakh_high }} lakh</span>
      </div>
    }
    @if (feas(); as f) {
      <div class="small mt-8" [attr.data-tip]="f.summary"><b>{{ cap(f.technical_complexity) }}</b> complexity</div>
      @for (b of f.blockers.slice(0, 1); track b) {
        <div class="small mt-4 row top gap-4" style="color: var(--bad-ink)"><svg icon="x" class="sm"></svg><span><b>Blocker:</b> {{ b }}</span></div>
      }
      @if (topRisk(); as r) {
        <div class="small mt-4" [attr.data-tip]="'Mitigation: ' + r.mitigation"><span class="tag" [class.gray]="r.severity === 'low'">{{ r.severity }} risk</span> {{ r.risk }}</div>
      }
    }
    @if (!cost() && !feas()) {
      <div class="small muted">Appears when the AI review finishes.</div>
    }
  `,
})
export class AiFeasibilityCostComponent {
  readonly ideaId = input.required<string>();
  private readonly ai = inject(AiService);
  private readonly env = computed(() => this.ai.review(this.ideaId())());
  protected readonly cost = computed(() => agentOf<CostResult>(this.env(), 'cost').result);
  protected readonly feas = computed(() => agentOf<FeasibilityResult>(this.env(), 'feasibility').result);
  /** The most severe risk only. */
  protected readonly topRisk = computed(() => {
    const order: Record<string, number> = { high: 0, medium: 1, low: 2 };
    return [...(this.feas()?.risks ?? [])].sort((a, b) => (order[a.severity] ?? 3) - (order[b.severity] ?? 3))[0] ?? null;
  });
  protected readonly cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  protected recurring(c: CostResult): string | null {
    return c.recurring_cost_note && c.recurring_cost_note !== 'none' ? `Recurring: ${c.recurring_cost_note}` : null;
  }
}

/** MVP scope, suggestions, success metrics and a refined rewrite. */
@Component({
  selector: 'app-ai-improvements',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    @if (imp(); as m) {
      @if (compact()) {
        <ul class="small plan-list" style="margin: 0">
          @for (s of m.suggestions.slice(0, 2); track s.suggestion) { <li [attr.data-tip]="s.why">{{ s.suggestion }}</li> }
        </ul>
        @if (plan(m).length) {
          <details class="how-scored mt-8">
            <summary class="xs">AI implementation plan ({{ plan(m).length }} steps)</summary>
            <ol class="xs plan-list mt-4">@for (step of plan(m); track step) { <li>{{ step }}</li> }</ol>
          </details>
        }
      } @else {
      <div class="col gap-8">
        @for (s of m.suggestions.slice(0, 2); track s.suggestion) {
          <div class="row top small" style="gap: 8px" [attr.data-tip]="s.why">
            <svg icon="sparkles" class="sm" style="flex: none; color: var(--primary); margin-top: 2px"></svg><span>{{ s.suggestion }}</span>
          </div>
        }
      </div>
      @if (plan(m).length) {
        <div class="section-title mt-16">AI implementation plan</div>
        <ol class="small plan-list">
          @for (step of plan(m); track step) { <li>{{ step }}</li> }
        </ol>
      }
      }
    } @else {
      <div class="small muted">Appears when the AI review finishes.</div>
    }
  `,
})
export class AiImprovementsComponent {
  readonly ideaId = input.required<string>();
  readonly showRefined = input(true);
  /** Review page: two points, the plan folded into a "details" line. */
  readonly compact = input(false);
  private readonly ai = inject(AiService);
  protected readonly imp = computed(() => agentOf<ImprovementResult>(this.ai.review(this.ideaId())(), 'improvement').result);
  /** Two steps: the Improve agent's plan, or (older reviews) the MVP and the first metric. */
  protected plan(m: ImprovementResult): string[] {
    if (m.implementation_plan?.length) return m.implementation_plan.slice(0, 2);
    return [m.mvp_scope, m.success_metrics[0] && `Measure ${m.success_metrics[0].metric}: ${m.success_metrics[0].baseline} → ${m.success_metrics[0].target}`]
      .filter((x): x is string => !!x);
  }
}

/** Overlapping ideas Claude found, with how they overlap; reviewers can link, merge, or draft a merged idea. */
@Component({
  selector: 'app-ai-similar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, IconComponent, ModalComponent],
  template: `
    @if (dup(); as d) {
      <div class="row gap-6 small mb-8">
        <svg icon="check_circle" class="sm" style="color: var(--good-ink)"></svg>
        @if (matches().length) {
          <span>Checked for duplicates and similar ideas: <b>{{ matches().length }} found</b>. Consider adding your input to them.</span>
        } @else {
          <span>Checked for duplicates and similar ideas: <b>none found</b>.</span>
        }
      </div>
      @if (reviewer() && d.summary) {
        <div class="small mb-8">{{ d.summary }}</div>
      }
      @for (m of matches(); track m.id) {
        <div class="list-item" style="padding: 10px 0; align-items: flex-start">
          <span class="list-icon" [class.tone-red]="m.relation === 'duplicate'" [class.tone-amber]="m.relation !== 'duplicate'"><svg icon="link"></svg></span>
          <div class="grow">
            <a class="small bold" [routerLink]="['/ideas', m.id]">{{ m.id }} · {{ m.title }}</a>
            <div class="xs muted mt-4">{{ m.department }}@if (m.status) { · {{ label(m.status) }} }</div>
            <div class="small mt-4">{{ relationLabel[m.relation] }}</div>
            @if (reviewer() && m.overlap_explanation) {
              <div class="xs mt-4"><b>In common:</b> {{ m.overlap_explanation }}</div>
            }
            @if (reviewer() && m.key_differences) {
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
            <span class="pill" [class.s-NeedsRevision]="m.relation === 'duplicate'" [class.s-UnderReview]="m.relation !== 'duplicate'" data-tip="How similar the problems are (AI overlap check)">{{ pct(m.similarity) }}%</span>
          }
        </div>
      }
      @if (reviewer() && matches().length) {
        <button type="button" class="btn sm mt-8" [disabled]="busy()" (click)="draftMerge()"><svg icon="sparkles" class="sm"></svg> Draft a merged idea with Claude</button>
      }
    } @else if (status() === 'skipped') {
      <div class="small muted">The duplicate check runs with the full review, once the AI's questions are answered.</div>
    } @else {
      <div class="small muted row gap-6">@if (status() === 'running' || status() === 'queued') {<span class="spinner"></span>} Checking for duplicates and similar ideas…</div>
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
  protected readonly status = computed(() => agentOf<DuplicateResult>(this.ai.review(this.ideaId())(), 'duplicate').status);
  protected readonly relationLabel: Record<string, string> = {
    duplicate: 'Likely duplicate: same problem and approach.', overlapping: 'Overlaps: same problem, different approach.',
    related: 'Related: shares technology or users.', unrelated: 'Not related.',
  };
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

/**
 * Reviewer-only: the AI's verdict as one chip beside the idea title ("AI 68 · P2 · Recommends Approve").
 * Clicking it opens the details: score, recommendation, reason, next steps, and shortcuts to use the reason,
 * jump to the AI evaluation, or ask the AI why.
 */
@Component({
  selector: 'app-ai-verdict',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  host: { '(document:click)': 'open.set(false)', '(document:keydown.escape)': 'open.set(false)' },
  template: `
    <span class="verdict-wrap" (click)="$event.stopPropagation()">
      <button type="button" class="verdict-chip" [class]="tone()" [attr.aria-expanded]="open()" aria-haspopup="dialog" (click)="open.set(!open())">
        <svg icon="sparkles" class="sm"></svg>
        <span>{{ label() }}</span>
        <svg icon="chevron_down" class="sm"></svg>
      </button>
      @if (open()) {
        <div class="verdict-pop" role="dialog" aria-label="AI verdict">
          @if (score(); as s) {
            <div class="row gap-6"><b>Priority {{ round(s.priority_score ?? 0) }} / 100</b><span class="tag">{{ s.priority_band }}</span></div>
            <div class="xs muted mt-4">Weighted from the AI's six criterion scores.</div>
          } @else {
            <div class="small">{{ stateText() }}</div>
          }
          @if (rec(); as r) {
            <hr class="sep" />
            <div class="small"><b>Recommends: {{ statusFor[r.recommended_status] }}</b> · {{ r.recommended_action.replaceAll('_', ' ') }} · {{ r.confidence }} confidence</div>
            <div class="small mt-4">{{ r.decision_rationale }}</div>
            @if (r.merge_with_idea_ids.length) {
              <div class="xs mt-4">Merge with: {{ r.merge_with_idea_ids.join(', ') }}</div>
            }
            @if (r.next_steps.length) {
              <ul class="xs" style="margin: 6px 0 0; padding-left: 18px">@for (s of r.next_steps; track s) {<li>{{ s }}</li>}</ul>
            }
          } @else if (score()) {
            <div class="xs muted mt-8 row gap-6"><span class="spinner" style="width: 10px; height: 10px"></span> The AI's recommendation is on its way.</div>
          }
          <div class="row wrap gap-6 mt-12">
            @if (rec(); as r) {
              <button type="button" class="btn xs" (click)="useRationale.emit(r.decision_rationale); open.set(false)"><svg icon="edit" class="sm"></svg> Use as my rationale</button>
              <button type="button" class="btn xs" (click)="askWhy.emit(r.recommended_status); open.set(false)"><svg icon="message" class="sm"></svg> Ask AI why</button>
            }
            <button type="button" class="btn xs ghost" (click)="jump.emit(); open.set(false)"><svg icon="arrow_right" class="sm"></svg> Full AI evaluation</button>
          </div>
          <div class="xs muted mt-8">The AI recommends; you decide.</div>
        </div>
      }
    </span>
  `,
})
export class AiVerdictComponent {
  readonly ideaId = input.required<string>();
  readonly useRationale = output<string>();
  /** "Ask AI why": the page sends the question to its AI chat. */
  readonly askWhy = output<string>();
  /** "Full AI evaluation": the page scrolls to the evaluation card. */
  readonly jump = output<void>();
  private readonly ai = inject(AiService);
  protected readonly statusFor = STATUS_FOR;
  protected readonly open = signal(false);
  protected readonly round = Math.round;

  private readonly env = computed(() => this.ai.review(this.ideaId())());
  protected readonly rec = computed(() => agentOf<PriorityResult>(this.env(), 'priority').result);
  protected readonly score = computed(() => {
    const s = this.env()?.view === 'full' ? this.env()?.review?.scores : undefined;
    return s?.state === 'scored' ? s : null;
  });
  protected readonly stateText = computed(() => {
    const st = this.env()?.review?.status;
    if (!this.env()?.review) return 'No AI review yet.';
    if (st === 'needs_clarification') return 'Too vague to score: the AI asked the author for more detail.';
    if (st === 'queued' || st === 'running') return 'The AI is reviewing this idea…';
    if (st === 'failed') return 'The AI review failed. Re-run it from the AI evaluation.';
    return 'Scoring…';
  });
  protected readonly label = computed(() => {
    const s = this.score();
    const r = this.rec();
    if (!s) {
      const st = this.env()?.review?.status;
      return st === 'needs_clarification' ? 'AI: needs clarification' : st === 'queued' || st === 'running' ? 'AI reviewing…' : 'AI review';
    }
    const head = `AI ${Math.round(s.priority_score ?? 0)} · ${s.priority_band}`;
    return r ? `${head} · Recommends ${STATUS_FOR[r.recommended_status]}` : head;
  });
  protected readonly tone = computed(() => {
    const r = this.rec()?.recommended_status;
    return r === 'approved' ? 'good' : r === 'needs_revision' ? 'warn' : r === 'parked' ? 'muted' : '';
  });
}

/** The latest review's questions (C8): fixed per review, from Triage. */
export function reviewQuestions(env: ReviewEnvelope | null | undefined): TriageQuestion[] {
  return agentOf<TriageResult>(env, 'triage').result?.questions ?? [];
}

/**
 * The AI's questions as a conversation with the author (C8). The questions are fixed per review; the AI asks
 * them one at a time, saves answers it recognises, asks one follow-up when an answer is too vague, and explains
 * anything the author is unsure about. Talking starts no review: "Update my review" starts exactly one, once at
 * least one saved answer is new to the latest review. Reviewers can read the thread.
 */
@Component({
  selector: 'app-ai-questions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent, FormsModule],
  template: `
    <div class="card-head">
      <h3 class="row gap-6"><svg icon="bot"></svg> {{ canAnswer() ? 'Talk it through with the AI' : 'AI questions' }}</h3>
      @if (questions().length) {
        <span class="row gap-4" [attr.data-tip]="progressTip()">
          @for (q of questions(); track q.id) {
            <span class="q-dot" [class.done]="answered()[q.id]"></span>
          }
          <span class="xs muted" style="margin-left: 4px">{{ answeredCount() }} of {{ questions().length }} answered</span>
        </span>
      }
    </div>
    @if (running()) {
      <div class="small muted row gap-6 mb-8"><span class="spinner"></span> The AI is reviewing your idea…</div>
    }
    @if (conversation(); as c) {
      <div class="chat ai-chat" #thread>
        @for (m of c.messages; track $index) {
          @if (m.role === 'ai') {
            <div class="msg"><span class="avatar sm" style="background: var(--primary)">AI</span>
              <div><div class="bubble" [innerHTML]="html(m.text)"></div>
                @if (m.saved?.length) { <div class="time row gap-4"><svg icon="check_circle" class="sm" style="color: var(--good-ink)"></svg> Answer saved</div> }
              </div>
            </div>
          } @else {
            <div class="msg me"><span class="avatar sm">{{ me() }}</span><div><div class="bubble">{{ m.text }}</div></div></div>
          }
        }
        @if (sending()) {
          <div class="msg"><span class="avatar sm" style="background: var(--primary)">AI</span><div class="bubble"><span class="typing"><i></i><i></i><i></i></span></div></div>
        }
      </div>
      @if (canAnswer() && c.questions.length && !running()) {
        <form class="chat-reply" (ngSubmit)="send()">
          <input class="input" name="reply" maxlength="2000" autocomplete="off" [disabled]="sending()"
                 [placeholder]="c.done ? 'Anything to change? Tell the AI' : 'Answer, or ask what the question means…'"
                 [ngModel]="draft()" (ngModelChange)="draft.set($event)" aria-label="Message to the AI" />
          <button type="submit" class="btn primary" aria-label="Send" [disabled]="sending() || !draft().trim()"><svg icon="send"></svg></button>
        </form>
      }
    } @else if (!loadError()) {
      <div class="small muted">{{ hasReview() ? 'Loading…' : 'Questions appear here after the AI review.' }}</div>
    } @else {
      <div class="callout bad"><svg icon="alert" class="sm"></svg><span class="small">{{ loadError() }}</span></div>
    }
    @if (canAnswer() && questions().length && mode() === 'draft') {
      <div class="xs muted mt-8 row gap-4"><svg icon="info" class="sm"></svg> Your answers are saved with the draft and go into the AI review when you submit.</div>
    }
    @if (canAnswer() && questions().length && mode() === 'idea') {
      <div class="row gap-6 mt-12">
        <button type="button" class="btn primary sm" [disabled]="busy() || running() || !hasNewAnswers()" (click)="update()">
          <svg icon="refresh" class="sm"></svg> Update my review
        </button>
        <span class="xs muted">{{ hasNewAnswers() ? 'The AI will re-assess your idea with your answers.' : 'Answer at least one question first.' }}</span>
      </div>
    }
    @if (canAnswer() && failed() && mode() === 'idea') {
      <div class="row gap-6 mt-8"><span class="xs" style="color: var(--bad-ink)">The last review did not finish.</span><button type="button" class="btn xs" [disabled]="busy()" (click)="update()">Try again</button></div>
    }
  `,
})
export class AiQuestionsComponent {
  readonly idea = input.required<Idea>();
  readonly canAnswer = input(false);
  /** 'draft' on the Submit page: answers go into the first review when the idea is submitted, so no Update button. */
  readonly mode = input<'idea' | 'draft'>('idea');

  private readonly ai = inject(AiService);
  private readonly store = inject(IdeaStore);
  private readonly toast = inject(ToastService);
  private readonly auth = inject(AuthService);
  protected readonly busy = signal(false);
  protected readonly sending = signal(false);
  protected readonly draft = signal('');
  protected readonly conversation = signal<Conversation | null>(null);
  protected readonly loadError = signal('');
  private readonly thread = viewChild<ElementRef<HTMLElement>>('thread');

  private readonly env = computed(() => this.ai.review(this.idea().id)());
  protected readonly hasReview = computed(() => !!this.env()?.review);
  protected readonly running = computed(() => ['queued', 'running'].includes(this.env()?.review?.status ?? ''));
  protected readonly failed = computed(() => this.env()?.review?.status === 'failed');
  protected readonly questions = computed(() => this.conversation()?.questions ?? reviewQuestions(this.env()));
  /** Saved answers by question id (from the idea, so they survive reloads). */
  protected readonly answered = computed(() =>
    Object.fromEntries(this.idea().answers.filter((a) => a.questionId).map((a) => [a.questionId!, a.answer])) as Record<string, string>,
  );
  protected readonly answeredCount = computed(() => this.questions().filter((q) => this.answered()[q.id]).length);
  protected readonly progressTip = computed(() =>
    this.questions().map((q, n) => `${this.answered()[q.id] ? '✓' : '○'} ${n + 1}. ${q.text}`).join('\n'),
  );
  /** Answers the latest review read. */
  private readonly seen = computed(() => reviewMeta(this.env()).answersSeen);
  protected readonly hasNewAnswers = computed(() =>
    this.questions().some((q) => this.answered()[q.id] && this.answered()[q.id] !== this.seen()[q.id]),
  );
  protected readonly me = computed(() => (this.auth.user()?.name ?? 'Me').slice(0, 2).toUpperCase());

  constructor() {
    // (Re)load the conversation whenever a new review finishes: each review has its own questions.
    effect(() => {
      const r = this.env()?.review;
      const key = r && !['queued', 'running'].includes(r.status) ? `${this.idea().id}:${r.review_id ?? r.id}` : null;
      untracked(() => (key ? void this.load() : this.conversation.set(null)));
    });
  }

  protected html(text: string): string {
    return markdownToHtml(text);
  }

  private async load(): Promise<void> {
    try {
      this.conversation.set(await this.ai.conversation(this.idea().id));
      this.loadError.set('');
      this.scrollDown();
    } catch (e) {
      this.loadError.set(errorMessage(e));
    }
  }

  protected async send(): Promise<void> {
    const text = this.draft().trim();
    const c = this.conversation();
    if (!text || !c) return;
    this.sending.set(true);
    this.draft.set('');
    this.conversation.set({ ...c, messages: [...c.messages, { role: 'user', text, at: new Date().toISOString() }] });
    this.scrollDown();
    try {
      const out = await this.ai.sendToConversation(this.idea().id, text);
      const { answers, ...conversation } = out;
      this.conversation.set(conversation);
      this.store.setAnswers(this.idea().id, answers);
      if (out.messages.at(-1)?.saved?.length) void this.store.updateEvaluation(this.idea().id); // rules-based score for dashboards
    } catch (e) {
      this.conversation.set(c);
      this.draft.set(text);
      this.toast.error(errorMessage(e));
    }
    this.sending.set(false);
    this.scrollDown();
  }

  protected async update(): Promise<void> {
    this.busy.set(true);
    try {
      const reused = await this.ai.rerun(this.idea().id);
      this.toast.show(reused ? 'Nothing new since your last review, so it was kept.' : 'Updating your review with your answers.');
    } catch (e) {
      this.toast.error(errorMessage(e));
    }
    this.busy.set(false);
  }

  private scrollDown(): void {
    setTimeout(() => {
      const el = this.thread()?.nativeElement;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }
}
