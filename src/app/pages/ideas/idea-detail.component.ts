import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { IdeaStore } from '../../core/idea-store.service';
import { ToastService } from '../../core/toast.service';
import { formatDateTime } from '../../core/date';
import { deptIcon, deptTone } from '../../core/format';
import { descriptionOf } from '../../core/models';
import { AvatarComponent, EmptyComponent, IconComponent, LoadingComponent, PillComponent } from '../../ui/ui';
import { AiEvaluationComponent, AiImprovementsComponent, AiQuestionsComponent, AiSimilarComponent } from './ai-review';
import { CommentsComponent, EDITABLE, EditIdeaComponent, IdeaTagsComponent, TimelineComponent } from './idea-parts';

/** One idea: details, AI follow-up, discussion, AI evaluation, similar ideas, projects and timeline. */
@Component({
  selector: 'app-idea-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    IconComponent,
    AvatarComponent,
    PillComponent,
    EmptyComponent,
    LoadingComponent,
    AiEvaluationComponent,
    AiImprovementsComponent,
    AiQuestionsComponent,
    AiSimilarComponent,
    TimelineComponent,
    CommentsComponent,
    EditIdeaComponent,
    IdeaTagsComponent,
  ],
  template: `
    <a class="crumb" [routerLink]="reviewer() ? '/ideas' : '/dashboard'"><svg icon="arrow_left" class="sm"></svg> {{ reviewer() ? 'Back to ideas' : 'Back to dashboard' }}</a>
    @if (!idea()) {
      @if (store.loadState() === 'loading') {
        <app-loading />
      } @else {
        <div class="card"><app-empty icon="search" [text]="'Idea ' + ideaId() + ' was not found.'"><a class="btn mt-12" [routerLink]="reviewer() ? '/ideas' : '/dashboard'">{{ reviewer() ? 'Go to the library' : 'Go to the dashboard' }}</a></app-empty></div>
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

          @if (canSeeAi() && i.status !== 'Draft') {
            <div class="card">
              <app-ai-questions [idea]="i" [canAnswer]="mine() && canEdit()" />
            </div>
          }

          @if (canSubmitReview()) {
            <div class="card submit-step">
              <div class="grow">
                <h3 class="row gap-6"><svg icon="send"></svg> Ready for the committee?</h3>
                <div class="small muted mt-4">
                  Answer the AI's questions and click <b>Update my review</b> first, so reviewers see your best version.
                  Once you submit, the committee reviews it and the idea can no longer be edited.
                </div>
              </div>
              <button type="button" class="btn primary" [disabled]="busy()" (click)="toFinalReview()"><svg icon="send"></svg> Submit for final review</button>
            </div>
          }

          @if (canSeeAi() && i.status !== 'Draft') {
            <div class="card">
              <div class="card-head"><h3 class="row gap-6"><svg icon="search"></svg> Similar ideas</h3></div>
              <app-ai-similar [ideaId]="i.id" [reviewer]="reviewer()" />
            </div>
          }

          <div class="card">
            <div class="card-head"><h3 class="row gap-6"><svg icon="message"></svg> Discussion</h3><span class="xs muted">{{ i.comments.length }} comment(s)</span></div>
            <app-comments [ideaId]="i.id" [comments]="i.comments" [canPost]="i.status !== 'Draft'" />
          </div>
        </div>

        <div class="col gap-16">
          <div class="card">
            <div class="card-head"><h3 class="row gap-6"><svg icon="clock"></svg> Activity</h3></div>
            <div class="activity-scroll"><app-timeline [activity]="i.activity" /></div>
          </div>
          @if (canSeeAi()) {
            <div class="card">
              <app-ai-evaluation [ideaId]="i.id" [canRerun]="reviewer() && canEdit()" />
            </div>
            <div class="card">
              <div class="card-head"><h3>Suggested improvements</h3></div>
              <app-ai-improvements [ideaId]="i.id" />
            </div>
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
  protected readonly projects = computed(() => this.store.projects().filter((p) => p.ideaIds.includes(this.ideaId())));
  protected readonly when = formatDateTime;

  protected readonly editing = signal(false);
  protected readonly busy = signal(false);

  protected async toFinalReview(): Promise<void> {
    this.busy.set(true);
    const ok = await this.store.startReview(this.idea()!.id);
    this.busy.set(false);
    if (ok) this.toast.show('Submitted for final review! Reviewers have been notified.');
  }
}
