import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AiService, agentOf, type ImprovementResult, type TriageResult } from '../../core/ai.service';
import { AuthService } from '../../core/auth.service';
import { errorMessage } from '../../core/api.service';
import { IdeaStore } from '../../core/idea-store.service';
import { ToastService } from '../../core/toast.service';
import { formatDateTime } from '../../core/date';
import { descriptionOf, type Decision } from '../../core/models';
import { EmptyComponent, IconComponent, LoadingComponent, PillComponent } from '../../ui/ui';
import { AiEvaluationComponent, AiFeasibilityCostComponent, AiImprovementsComponent, AiSimilarComponent, AiVerdictComponent } from '../ideas/ai-review';
import { AssistantComponent } from '../../layout/assistant.component';
import { CommentsComponent, IdeaTagsComponent, TimelineComponent } from '../ideas/idea-parts';
import { DeliveryTrackerComponent } from './delivery-tracker.component';

/**
 * Reviewer view of one idea. Left: the idea, "Ask AI about this idea", similar ideas, discussion, author-facing AI
 * output. Right: the decision, the AI evaluation and the history. The AI verdict chip sits beside the title.
 */
@Component({
  selector: 'app-review-workspace',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    IconComponent,
    PillComponent,
    EmptyComponent,
    LoadingComponent,
    AiEvaluationComponent,
    AiVerdictComponent,
    AssistantComponent,
    AiSimilarComponent,
    AiImprovementsComponent,
    AiFeasibilityCostComponent,
    TimelineComponent,
    IdeaTagsComponent,
    CommentsComponent,
    DeliveryTrackerComponent,
  ],
  template: `
    <a class="crumb" routerLink="/review"><svg icon="arrow_left" class="sm"></svg> Back to reviews</a>
    @if (!idea()) {
      @if (store.loadState() === 'loading') {
        <app-loading />
      } @else {
        <div class="card"><app-empty icon="search" [text]="'Idea ' + ideaId() + ' was not found.'"><a class="btn mt-12" routerLink="/review">Back to reviews</a></app-empty></div>
      }
    } @else {
      @let i = idea()!;
      <div class="page-head">
        <div>
          <div class="row wrap gap-6">
            <h1>{{ i.title }}</h1>
            <span pill="status" [value]="i.status"></span>
            @if (!mine() && i.status !== 'Draft') {
              <app-ai-verdict [ideaId]="i.id" (useRationale)="useRationale($event)" (askWhy)="askWhy($event)" (jump)="scrollTo('ai-eval')" />
            }
          </div>
          <div class="sub">Submitted by <b>{{ i.submittedBy }}</b> on {{ when(i.submittedAt) }} · {{ i.department }} · {{ i.id }} · v{{ i.revision }}</div>
          <div class="mt-8"><app-idea-tags [idea]="i" [canEdit]="i.status !== 'Draft'" /></div>
        </div>
        <div class="row">
          <a class="btn" [routerLink]="['/ideas', i.id]"><svg icon="eye"></svg> Author view</a>
        </div>
      </div>

      @if (i.status === 'Draft') {
        <div class="card"><app-empty icon="file" text="This idea is still a draft. It can be reviewed once the author submits it." /></div>
      } @else {
        <!-- R4: read and ask on the left; decide, with the AI evaluation and history, on the right -->
        <div class="grid g-ws">
          <div class="ws-col">
            <div class="card">
              <div class="card-head">
                <h3 class="row gap-6">The idea @if (i.revision > 1) {<span class="tag" style="background: var(--good-bg); color: var(--good-ink)" data-tip="The author updated the description after submitting. This is the latest version; the history lists each change.">Refined by the author · v{{ i.revision }}</span>}</h3>
                <span class="xs muted">{{ i.department }}</span>
              </div>
              <div class="prose">{{ description() }}</div>
              @if (i.answers.length) {
                <div class="section-title mt-16">The author's answers to the AI's questions</div>
                @for (a of i.answers; track $index) {
                  <div class="mb-8"><div class="answer-q">{{ a.question }}</div><div class="small">{{ a.answer }}</div></div>
                }
              }
            </div>

            @if (!mine()) {
              <app-assistant #chat id="ask-ai" [ideaId]="i.id" [embedded]="true" (useText)="useRationale($event)" />
            }

            <div class="card">
              <div class="card-head"><h3>Similar ideas</h3><span class="xs muted">AI overlap check · link or merge</span></div>
              <app-ai-similar [ideaId]="i.id" [reviewer]="true" />
            </div>

            <div class="card">
              <div class="card-head">
                <h3>Committee discussion</h3>
                <div class="row gap-6">
                  <span class="xs muted">{{ i.comments.length }} comment(s)</span>
                  @if (i.comments.length) {
                    <button type="button" class="btn ghost sm" [disabled]="summarising()" (click)="summarise()"><svg icon="sparkles" class="sm"></svg> Summarise</button>
                  }
                </div>
              </div>
              @if (summary(); as sm) {
                <div class="callout info mb-12">
                  <svg icon="sparkles" class="sm"></svg>
                  <div class="small">
                    <b>AI decision brief</b> · leaning: {{ sm['recommended_decision'] }}
                    <div class="mt-4">{{ sm['decision_brief'] }}</div>
                    @for (q of asList(sm['open_questions']); track q) { <div class="xs mt-4">? {{ q }}</div> }
                    @for (d of asList(sm['unresolved_disagreements']); track d) { <div class="xs mt-4">⚠ {{ d }}</div> }
                  </div>
                </div>
              }
              <app-comments [ideaId]="i.id" [comments]="i.comments" placeholder="Add feedback for the author and committee…" />
            </div>
          </div>

          <div class="ws-col">
            <div class="card" id="decision">
              <div class="card-head"><h3 class="row gap-6"><svg icon="check_square"></svg> Your decision</h3></div>
              @if (mine()) {
                <div class="callout info"><svg icon="info" class="sm"></svg><div class="small">This is your own idea, so another reviewer decides on it. You can still comment in the discussion.</div></div>
              } @else {
                <div class="field">
                  <label for="revComment">Reviewer comments</label>
                  <textarea class="textarea" id="revComment" rows="4" maxlength="1000" placeholder="Why this decision? Ask the AI on the left, or use its recommendation from the chip beside the title."
                            [class.invalid]="invalid()" [ngModel]="rationale()" (ngModelChange)="rationale.set($event); invalid.set(false)"></textarea>
                </div>
                <div class="decision-grid mt-12">
                  <button type="button" class="btn success sm" [disabled]="busy() || !can('Approved')" (click)="decide('Approved')"><svg icon="check"></svg> Approve</button>
                  <button type="button" class="btn warn sm" [disabled]="busy() || !can('Needs Revision')" (click)="decide('Needs Revision')"><svg icon="refresh"></svg> Request changes</button>
                  <button type="button" class="btn danger sm" [disabled]="busy() || !can('Rejected')" (click)="decide('Rejected')"><svg icon="x"></svg> Reject</button>
                  <button type="button" class="btn sm" [disabled]="busy() || !can('Parked')" (click)="decide('Parked')"><svg icon="pause"></svg> Park</button>
                  @if (i.status === 'Submitted') {
                    <button type="button" class="btn ghost sm span-2" [disabled]="busy()" (click)="startReview()"><svg icon="clock"></svg> Start review</button>
                  }
                </div>
                @if (i.status === 'Approved') {
                  <div class="xs muted mt-8">An approved idea can only be parked (this stops delivery).</div>
                }
              }
            </div>

            <div class="card" id="ai-eval">
              <app-ai-evaluation [ideaId]="i.id" [canRerun]="!mine()" [compact]="true" />
            </div>

            <div class="card">
              <div class="card-head"><h3>Review history</h3></div>
              <div class="activity-scroll"><app-timeline [activity]="i.activity" [limit]="7" /></div>
              @if (projects().length) {
                <hr class="sep" />
                <div class="section-title">Projects</div>
                @for (p of projects(); track p.id) {
                  <a class="small bold row gap-6 mb-8" [routerLink]="['/projects', p.id]"><svg icon="rocket" class="sm"></svg> {{ p.name }}</a>
                }
              }
            </div>

            <div class="card">
              <div class="card-head"><h3>Improvements for the author</h3><span class="xs muted">AI</span></div>
              <app-ai-improvements [ideaId]="i.id" [compact]="true" />
            </div>

            <div class="card">
              <div class="card-head"><h3>Cost & feasibility</h3><span class="xs muted">AI</span></div>
              <app-ai-feasibility-cost [ideaId]="i.id" />
            </div>
          </div>
        </div>

        @if (i.status === 'Approved' && i.implementation) {
          <app-delivery-tracker [idea]="i" />
        }
      }

    }
  `,
})
export class ReviewWorkspaceComponent {
  /** From the :ideaId route parameter. */
  readonly ideaId = input.required<string>();

  protected readonly store = inject(IdeaStore);
  private readonly toast = inject(ToastService);
  private readonly ai = inject(AiService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  protected readonly idea = computed(() => this.store.byId(this.ideaId()));
  protected readonly description = computed(() => descriptionOf(this.idea()!));
  protected readonly projects = computed(() => this.store.projects().filter((p) => p.ideaIds.includes(this.ideaId())));
  protected readonly when = formatDateTime;
  /** Reviewers don't decide on their own ideas (the API refuses too). */
  protected readonly mine = computed(() => this.idea()?.submittedBy.toLowerCase() === (this.auth.user()?.name ?? '').toLowerCase());

  protected readonly rationale = signal('');
  protected readonly invalid = signal(false);
  protected readonly busy = signal(false);
  protected readonly summarising = signal(false);
  protected readonly summary = signal<Record<string, unknown> | null>(null);
  protected readonly asList = (v: unknown) => (Array.isArray(v) ? (v as string[]) : []);

  constructor() {
    // Start from the last decision's rationale when another idea is opened.
    effect(() => {
      const id = this.ideaId();
      untracked(() => {
        this.rationale.set(this.store.byId(id)?.decisionRationale ?? '');
        this.summary.set(null);
      });
    });
  }

  /** Same rules as the API: no repeat of the current status, and an approved idea can only be parked. */
  protected can(decision: Decision): boolean {
    const status = this.idea()!.status;
    return status !== decision && (status !== 'Approved' || decision === 'Parked');
  }

  private readonly chat = viewChild<AssistantComponent>('chat');

  /** The verdict chip or a chat reply fills the rationale box; the reviewer edits it before deciding. */
  protected useRationale(text: string): void {
    this.rationale.set(text);
    this.invalid.set(false);
    this.scrollTo('decision');
    this.toast.show('Added to your rationale. Edit it before you decide.');
  }

  /** The verdict chip's "Ask AI why": the question goes to the inline chat. */
  protected askWhy(status: string): void {
    const label = ({ approved: 'approve', needs_revision: 'ask for changes on', parked: 'park' } as Record<string, string>)[status] ?? 'decide on';
    this.scrollTo('ask-ai');
    this.chat()?.ask(`Why do you recommend we ${label} this idea? What would change your mind?`);
  }

  /** R4: a "Committee asked for" draft from the review: what Triage found missing, then Improve's points. */
  private changesFromAi(): string {
    const env = this.ai.review(this.ideaId())();
    const missing = agentOf<TriageResult>(env, 'triage').result?.missing ?? [];
    const points = (agentOf<ImprovementResult>(env, 'improvement').result?.suggestions ?? []).map((s) => s.suggestion);
    const items = [...missing.map((m) => `Add ${m.charAt(0).toLowerCase()}${m.slice(1)}`), ...points].slice(0, 4);
    return items.length ? `Before we can decide, please:\n${items.map((x) => `- ${x}`).join('\n')}` : '';
  }

  protected scrollTo(id: string): void {
    const el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el.classList.remove('flash');
    void el.offsetWidth; // restart the highlight animation
    el.classList.add('flash');
  }

  protected async decide(decision: Decision): Promise<void> {
    const rationale = this.rationale().trim();
    if (decision === 'Needs Revision' && !rationale) {
      const draft = this.changesFromAi();
      if (draft) {
        this.rationale.set(draft);
        this.invalid.set(false);
        return this.toast.show('Pre-filled with what the AI found missing. Edit it, then press Request changes again.');
      }
    }
    if (decision !== 'Approved' && !rationale) {
      this.invalid.set(true);
      return this.toast.error('Please add a reviewer comment explaining this decision.');
    }
    this.busy.set(true);
    const ok = await this.store.decide(this.ideaId(), decision, rationale);
    this.busy.set(false);
    if (!ok) return;
    this.toast.show(`Decision saved: ${decision}`);
    this.router.navigate(['/review']);
  }

  protected async summarise(): Promise<void> {
    this.summarising.set(true);
    try {
      this.summary.set(await this.ai.committeeSummary(this.ideaId()));
    } catch (e) {
      this.toast.error(errorMessage(e));
    }
    this.summarising.set(false);
  }

  protected async startReview(): Promise<void> {
    this.busy.set(true);
    const ok = await this.store.startReview(this.ideaId());
    this.busy.set(false);
    if (ok) this.toast.show('Review started: the author has been notified.');
  }
}
