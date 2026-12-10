import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { IdeaStore } from '../../core/idea-store.service';
import { ToastService } from '../../core/toast.service';
import { formatDateTime } from '../../core/date';
import { descriptionOf, type Decision } from '../../core/models';
import { score10, scorecard, similarIdeas } from '../../core/scorecard';
import { EmptyComponent, IconComponent, LoadingComponent, PillComponent } from '../../ui/ui';
import { CommentsComponent, ScorecardComponent, SimilarListComponent, TimelineComponent } from '../ideas/idea-parts';
import { DeliveryTrackerComponent } from './delivery-tracker.component';

/** Reviewer view of one idea: AI evaluation, decision with rationale, history, discussion, overlaps and delivery. */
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
    ScorecardComponent,
    SimilarListComponent,
    TimelineComponent,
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
          <div class="row wrap gap-6"><h1>{{ i.title }}</h1><span pill="status" [value]="i.status"></span></div>
          <div class="sub">Submitted by <b>{{ i.submittedBy }}</b> on {{ when(i.submittedAt) }} · {{ i.department }} · {{ i.id }} · v{{ i.revision }}</div>
        </div>
        <div class="row">
          <a class="btn" [routerLink]="['/ideas', i.id]"><svg icon="eye"></svg> Author view</a>
        </div>
      </div>

      @if (i.status === 'Draft') {
        <div class="card"><app-empty icon="file" text="This idea is still a draft. It can be reviewed once the author submits it." /></div>
      } @else {
        <div class="grid g-3-1">
          <div class="card">
            <div class="section-title">Department</div>
            <div class="small bold">{{ i.department }}</div>
            <div class="section-title mt-16 row gap-6">
              Description
              @if (i.revision > 1) {
                <span class="tag" style="background: var(--good-bg); color: var(--good-ink)" data-tip="The author updated the description after submitting (for example after the AI follow-up). This is the latest version; the history lists each change.">Refined by the author · v{{ i.revision }}</span>
              }
            </div>
            <div class="prose">{{ description() }}</div>
            @if (i.answers.length) {
              <div class="section-title mt-16">Answers to the AI follow-up</div>
              @for (a of i.answers; track $index) {
                <div class="mb-8"><div class="answer-q">{{ a.question }}</div><div class="small">{{ a.answer }}</div></div>
              }
            }
          </div>

          <div class="card">
            <div class="card-head"><h3 class="row gap-6"><svg icon="sparkles"></svg> AI suggested evaluation</h3><span class="pill s-Submitted">{{ score() }}/10</span></div>
            <app-scorecard [idea]="i" [compact]="true" />
            @if (overlap(); as o) {
              <div class="callout warn mt-12">
                <svg icon="alert"></svg>
                <div class="small"><b>Potential overlap</b><div>Similar to “{{ o.title }}” ({{ o.id }}, {{ o.pct }}% match). {{ o.explanation }}</div></div>
              </div>
            }
            <hr class="sep" />
            <div class="field">
              <label for="revComment">Reviewer comments</label>
              <textarea class="textarea" id="revComment" rows="3" maxlength="1000" placeholder="Add your evaluation comments…" [class.invalid]="invalid()"
                        [ngModel]="rationale()" (ngModelChange)="rationale.set($event); invalid.set(false)"></textarea>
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
          </div>

          <div class="card">
            <div class="card-head"><h3>Review history</h3></div>
            <app-timeline [activity]="i.activity" [limit]="7" />
            @if (projects().length) {
              <hr class="sep" />
              <div class="section-title">Projects</div>
              @for (p of projects(); track p.id) {
                <a class="small bold row gap-6 mb-8" [routerLink]="['/projects', p.id]"><svg icon="rocket" class="sm"></svg> {{ p.name }}</a>
              }
            }
          </div>
        </div>

        <div class="grid g-2 mt-20">
          <div class="card">
            <div class="card-head"><h3>Committee discussion</h3><span class="xs muted">{{ i.comments.length }} comment(s)</span></div>
            <app-comments [ideaId]="i.id" [comments]="i.comments" placeholder="Add feedback for the author and committee…" />
          </div>
          <div class="card">
            <div class="card-head"><h3>Similar ideas</h3><span class="xs muted">Link related ideas or merge duplicates</span></div>
            <app-similar-list [idea]="i" [reviewer]="true" />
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
  private readonly router = inject(Router);

  protected readonly idea = computed(() => this.store.byId(this.ideaId()));
  protected readonly description = computed(() => descriptionOf(this.idea()!));
  protected readonly score = computed(() => score10(scorecard(this.idea()!).overall));
  protected readonly projects = computed(() => this.store.projects().filter((p) => p.ideaIds.includes(this.ideaId())));
  protected readonly overlap = computed(() => {
    const i = this.idea()!;
    const top = similarIdeas(i, this.store.shared().filter((x) => x.id !== i.id))[0];
    if (!top || top.score < 0.4) return null;
    const shared = top.shared.slice(0, 3).join(', ').toLowerCase();
    return { id: top.idea.id, title: top.idea.title, pct: Math.round(top.score * 100), explanation: shared ? `Both cover ${shared}.` : '' };
  });
  protected readonly when = formatDateTime;

  protected readonly rationale = signal('');
  protected readonly invalid = signal(false);
  protected readonly busy = signal(false);

  constructor() {
    // Start from the last decision's rationale when another idea is opened.
    effect(() => {
      const id = this.ideaId();
      untracked(() => this.rationale.set(this.store.byId(id)?.decisionRationale ?? ''));
    });
  }

  /** Same rules as the API: no repeat of the current status, and an approved idea can only be parked. */
  protected can(decision: Decision): boolean {
    const status = this.idea()!.status;
    return status !== decision && (status !== 'Approved' || decision === 'Parked');
  }

  protected async decide(decision: Decision): Promise<void> {
    const rationale = this.rationale().trim();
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

  protected async startReview(): Promise<void> {
    this.busy.set(true);
    const ok = await this.store.startReview(this.ideaId());
    this.busy.set(false);
    if (ok) this.toast.show('Review started: the author has been notified.');
  }
}
