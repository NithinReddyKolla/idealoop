import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { AiService } from '../../core/ai.service';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { IdeaStore } from '../../core/idea-store.service';
import { ToastService } from '../../core/toast.service';
import { formatDateTime } from '../../core/date';
import { deptIcon, deptTone } from '../../core/format';
import { descriptionOf } from '../../core/models';
import { AvatarComponent, EmptyComponent, IconComponent, LoadingComponent, PillComponent } from '../../ui/ui';
import { AiEvaluationComponent, AiFeasibilityCostComponent, AiImprovementsComponent, AiSimilarComponent, nextClaudeQuestion } from './ai-review';
import { CommentsComponent, EDITABLE, EditIdeaComponent, IdeaTagsComponent, TimelineComponent } from './idea-parts';

/** One idea: details, AI follow-up, discussion, AI evaluation, similar ideas, projects and timeline. */
@Component({
  selector: 'app-idea-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    IconComponent,
    AvatarComponent,
    PillComponent,
    EmptyComponent,
    LoadingComponent,
    AiEvaluationComponent,
    AiFeasibilityCostComponent,
    AiImprovementsComponent,
    AiSimilarComponent,
    TimelineComponent,
    CommentsComponent,
    EditIdeaComponent,
    IdeaTagsComponent,
  ],
  template: `
    <a class="crumb" routerLink="/ideas"><svg icon="arrow_left" class="sm"></svg> Back to ideas</a>
    @if (!idea()) {
      @if (store.loadState() === 'loading') {
        <app-loading />
      } @else {
        <div class="card"><app-empty icon="search" [text]="'Idea ' + ideaId() + ' was not found.'"><a class="btn mt-12" routerLink="/ideas">Go to the library</a></app-empty></div>
      }
    } @else {
      @let i = idea()!;
      <div class="page-head">
        <div class="row top" style="gap: 14px">
          <span class="title-icon" [class]="tone()"><svg [icon]="icon()" class="lg"></svg></span>
          <div>
            <div class="row wrap gap-6"><h1>{{ i.title }}</h1><span pill="status" [value]="i.status"></span><span class="tag gray">v{{ i.revision }}</span></div>
            <div class="row wrap small muted mt-8" style="gap: 14px">
              <span class="row gap-6"><span [avatar]="i.submittedBy" class="sm"></span> {{ i.submittedBy }}</span>
              <span class="row gap-4"><svg icon="layers" class="sm"></svg> {{ i.department }}</span>
              <span class="row gap-4"><svg icon="calendar" class="sm"></svg> {{ when(i.submittedAt) }}</span>
              <span>{{ i.id }}</span>
            </div>
            <div class="mt-8"><app-idea-tags [idea]="i" [canEdit]="canEdit()" /></div>
          </div>
        </div>
        <div class="row wrap">
          @if (i.status !== 'Draft') {
            <button type="button" class="btn" [class.primary]="liked()" (click)="store.like(i.id)"><svg icon="thumbs_up"></svg> <span>{{ i.likedBy.length }}</span> Support</button>
          }
          @if (canEdit()) {
            <button type="button" class="btn" (click)="editing.set(true)"><svg icon="edit"></svg> Adjust & reshare</button>
          }
          @if (reviewer() && i.status !== 'Draft') {
            <a class="btn" [routerLink]="['/review', i.id]"><svg icon="clipboard"></svg> Review workspace</a>
          }
          @if (canSubmitReview()) {
            <button type="button" class="btn primary" [disabled]="busy()" (click)="toFinalReview()"><svg icon="send"></svg> Submit for final review</button>
          }
        </div>
      </div>

      @if (i.mergedInto) {
        <div class="callout warn mb-16"><svg icon="merge"></svg><span>This idea was merged into <a [routerLink]="['/ideas', i.mergedInto]"><b>{{ i.mergedInto }}</b></a>.</span></div>
      }
      @if (decided() && i.decisionRationale) {
        <div class="callout mb-16" [class.good]="i.status === 'Approved'" [class.warn]="i.status === 'Needs Revision'" [class.bad]="i.status === 'Rejected' || i.status === 'Parked'">
          <svg [icon]="i.status === 'Approved' ? 'check_circle' : 'info'"></svg>
          <div>
            <b>Committee decision: {{ i.status }}</b>
            <div class="small mt-4">{{ i.decisionRationale }}</div>
            @if (i.status === 'Needs Revision' && canEdit()) {
              <button type="button" class="btn sm mt-8" (click)="editing.set(true)"><svg icon="refresh"></svg> Adjust & reshare with AI</button>
            }
          </div>
        </div>
      }
      @if (i.status === 'Draft') {
        <div class="callout info mb-16"><svg icon="file"></svg><span>This is a <b>draft</b>: only you can see it. Refine it with the AI feedback below, then submit it for final review.</span></div>
      }

      <div class="grid g-main-side">
        <div class="col gap-16">
          <div class="card">
            <div class="card-head"><h3>Idea details</h3>@if (mine()) {<span class="tag">You are the author</span>}</div>
            <div class="section-title">Description</div>
            <div class="prose">{{ description() }}</div>
            @if (i.links.length) {
              <div class="section-title mt-16">Linked ideas</div>
              <div class="row gap-6 wrap">
                @for (l of i.links; track l) {
                  <a class="tag" [routerLink]="['/ideas', l]">{{ l }}</a>
                }
              </div>
            }
          </div>

          <div class="card">
            <div class="card-head"><h3 class="row gap-6"><svg icon="bot"></svg> AI follow-up</h3><span class="xs muted">Claude re-reviews after each answer</span></div>
            <div class="chat">
              @for (a of i.answers.slice(-6); track $index) {
                <div class="msg"><span class="avatar sm" style="background: var(--primary)">AI</span><div><div class="bubble">{{ a.question }}</div></div></div>
                <div class="msg me">
                  <span [avatar]="i.submittedBy" class="sm"></span>
                  <div style="display: flex; flex-direction: column; align-items: flex-end"><div class="bubble">{{ a.answer }}</div><div class="time">{{ when(a.answeredAt) }}</div></div>
                </div>
              }
              @if (canEdit()) {
                <div class="msg"><span class="avatar sm" style="background: var(--primary)">AI</span><div><div class="bubble">{{ aiMessage() }}</div></div></div>
              } @else if (!i.answers.length) {
                <div class="small muted">No follow-up questions yet.</div>
              }
            </div>
            @if (canEdit()) {
              <form class="chat-reply" (ngSubmit)="answer()">
                <input class="input" name="answer" maxlength="2000" placeholder="Add cost, rollout or metric details…" aria-label="Reply to AI"
                       [ngModel]="reply()" (ngModelChange)="reply.set($event)" />
                <button type="submit" class="btn primary" aria-label="Send" [disabled]="busy()"><svg icon="send"></svg></button>
              </form>
            }
          </div>

          <div class="card">
            <div class="card-head"><h3 class="row gap-6"><svg icon="message"></svg> Discussion</h3><span class="xs muted">{{ i.comments.length }} comment(s)</span></div>
            <app-comments [ideaId]="i.id" [comments]="i.comments" [canPost]="i.status !== 'Draft'" />
          </div>
        </div>

        <div class="col gap-16">
          @if (canSeeAi()) {
            <div class="card">
              <app-ai-evaluation [ideaId]="i.id" [canRerun]="canEdit()" />
            </div>
            <div class="card">
              <div class="card-head"><h3>Suggested improvements</h3><span class="xs muted">Claude</span></div>
              <app-ai-improvements [ideaId]="i.id" />
            </div>
            <div class="card">
              <div class="card-head"><h3>Cost & feasibility</h3><span class="xs muted">Claude</span></div>
              <app-ai-feasibility-cost [ideaId]="i.id" />
            </div>
            @if (i.status !== 'Draft') {
              <div class="card">
                <div class="card-head"><h3>Similar ideas</h3><span class="xs muted">AI overlap detection</span></div>
                <app-ai-similar [ideaId]="i.id" [reviewer]="reviewer()" />
              </div>
            }
          } @else {
            <div class="card">
              <div class="card-head"><h3 class="row gap-6"><svg icon="sparkles"></svg> AI review</h3></div>
              <div class="small muted">The AI review is shared with the author and the review committee.</div>
            </div>
          }
          @if (projects().length) {
            <div class="card">
              <div class="card-head"><h3>Linked projects</h3></div>
              @for (p of projects(); track p.id) {
                <a class="list-item" [routerLink]="['/projects', p.id]">
                  <span class="list-icon tone-violet"><svg icon="rocket"></svg></span>
                  <div class="grow">
                    <div class="small bold">{{ p.name }}</div>
                    <div class="row gap-6 mt-4"><span pill="project" [value]="p.status"></span><span pill="health" [value]="p.health"></span></div>
                    <div class="bar mt-8"><span [style.width.%]="p.progress"></span></div>
                  </div>
                  <b class="small">{{ p.progress }}%</b>
                </a>
              }
            </div>
          }
          <div class="card"><div class="card-head"><h3>Activity timeline</h3></div><app-timeline [activity]="i.activity" /></div>
        </div>
      </div>

      @if (editing()) {
        <app-edit-idea [idea]="i" (closed)="editing.set(false)" />
      }
    }
  `,
})
export class IdeaDetailComponent {
  /** From the :ideaId route parameter. */
  readonly ideaId = input.required<string>();

  protected readonly store = inject(IdeaStore);
  private readonly auth = inject(AuthService);
  private readonly toast = inject(ToastService);
  private readonly ai = inject(AiService);

  protected readonly idea = computed(() => this.store.byId(this.ideaId()));
  protected readonly reviewer = this.auth.isReviewer;
  protected readonly mine = computed(() => !!this.idea() && this.store.isMine(this.idea()!));
  protected readonly liked = computed(() => this.idea()?.likedBy.includes(this.auth.user()?.name ?? '') ?? false);
  protected readonly canEdit = computed(() => !!this.idea() && (this.mine() || this.reviewer()) && EDITABLE.includes(this.idea()!.status));
  protected readonly canSubmitReview = computed(() => this.mine() && ['Draft', 'Submitted', 'Needs Revision'].includes(this.idea()!.status));
  protected readonly decided = computed(() => ['Approved', 'Rejected', 'Parked', 'Needs Revision'].includes(this.idea()?.status ?? ''));
  protected readonly description = computed(() => descriptionOf(this.idea()!));
  protected readonly tone = computed(() => deptTone(this.idea()!.department));
  protected readonly icon = computed(() => deptIcon(this.idea()!.department));
  /** Claude's review is for the author and reviewers only (the backend enforces the same rule). */
  protected readonly canSeeAi = computed(() => this.mine() || this.reviewer());
  /** Claude's next clarifying question that has not been answered yet. */
  protected readonly claudeQuestion = computed(() =>
    nextClaudeQuestion(this.ai.review(this.ideaId())(), this.idea()?.answers.map((a) => a.question) ?? []),
  );
  protected readonly projects = computed(() => this.store.projects().filter((p) => p.ideaIds.includes(this.ideaId())));
  protected readonly when = formatDateTime;

  protected readonly editing = signal(false);
  protected readonly busy = signal(false);
  protected readonly reply = signal('');

  protected aiMessage(): string {
    return this.claudeQuestion() ?? 'No open questions from the AI review. Anything else reviewers should know (pilot team, target date, costs)?';
  }

  protected async answer(): Promise<void> {
    const text = this.reply().trim();
    const i = this.idea()!;
    if (!text) return;
    this.busy.set(true);
    // The backend stores the answer and starts a new Claude review that reads it.
    const ok = await this.store.answerFollowUp(i.id, 'detail', text, this.claudeQuestion() ?? undefined);
    if (ok) {
      this.reply.set('');
      void this.store.updateEvaluation(i.id); // keeps the stored rules-based score current for dashboards
      this.ai.expect(i.id);
      this.toast.show('Thanks: Claude is re-reviewing your idea with this answer.');
    }
    this.busy.set(false);
  }

  protected async toFinalReview(): Promise<void> {
    this.busy.set(true);
    const ok = await this.store.startReview(this.idea()!.id);
    this.busy.set(false);
    if (ok) this.toast.show('Submitted for final review! Reviewers have been notified.');
  }
}
