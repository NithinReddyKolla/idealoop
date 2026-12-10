import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { IdeaStore } from '../../core/idea-store.service';
import { ago } from '../../core/date';
import { deptIcon, deptTone } from '../../core/format';
import { descriptionOf, type Idea, type IdeaStatus } from '../../core/models';
import { AvatarComponent, EmptyComponent, IconComponent, LoadingComponent, PillComponent } from '../../ui/ui';
import { AiService, scoreText, scoreValue } from '../../core/ai.service';

type TabKey = 'pending' | 'revision' | 'approved' | 'rejected' | 'parked' | 'all';
const TABS: Array<[TabKey, string, IdeaStatus[] | null]> = [
  ['pending', 'Pending review', ['Submitted', 'Under Review']],
  ['revision', 'Needs revision', ['Needs Revision']],
  ['approved', 'Approved', ['Approved']],
  ['rejected', 'Rejected', ['Rejected']],
  ['parked', 'Parked', ['Parked']],
  ['all', 'All ideas', null],
];
type Sort = 'newest' | 'score' | 'popular';
let lastTab: TabKey = 'pending';
let lastSort: Sort = 'newest';

/** Reviewers' inbox: ideas by review state. Decisions are made in the workspace, after reading the idea. */
@Component({
  selector: 'app-review-queue',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, IconComponent, AvatarComponent, PillComponent, EmptyComponent, LoadingComponent],
  template: `
    <div class="page-head">
      <div class="row" style="gap: 14px">
        <span class="title-icon"><svg icon="clipboard" class="lg"></svg></span>
        <div><h1>Review Ideas</h1><div class="sub">Evaluate and provide feedback on submitted ideas. AI advises, reviewers decide.</div></div>
      </div>
      <select class="select" style="width: 180px" aria-label="Sort" [value]="sort()" (change)="setSort($any($event.target).value)">
        <option value="newest">Newest first</option>
        <option value="score">Highest priority</option>
        <option value="popular">Most supported</option>
      </select>
    </div>

    <div class="card">
      <div class="tabs" role="tablist">
        @for (t of tabs; track t[0]) {
          <button type="button" role="tab" [class.active]="tab() === t[0]" [attr.aria-selected]="tab() === t[0]" (click)="setTab(t[0])">{{ t[1] }} ({{ counts()[t[0]] }})</button>
        }
      </div>
      @if (store.loadState() === 'loading') {
        <app-loading />
      } @else {
        @for (r of rows(); track r.idea.id) {
          @let i = r.idea;
          <div class="review-row">
            <span class="review-thumb" [class]="tone(i.department)"><svg [icon]="icon(i.department)"></svg></span>
            <div style="min-width: 0">
              <div class="row gap-6 wrap"><a class="bold" [routerLink]="['/review', i.id]" style="color: var(--text); font-size: 15px">{{ i.title }}</a><span pill="status" [value]="i.status"></span>
                @if (r.mine) { <span class="tag gray" data-tip="You can't decide on your own idea: another reviewer will.">Your idea</span> }
              </div>
              <div class="small muted clamp-2 mt-4">{{ r.summary }}</div>
              <div class="row wrap gap-6 mt-8">
                <span class="tag">{{ i.department }}</span>
                <span class="tag gray row gap-4" data-tip="AI priority score (0-100) and band"><svg icon="sparkles" class="sm"></svg> {{ r.score }}</span>
                <span class="xs muted row gap-4"><svg icon="thumbs_up" class="sm"></svg> {{ i.likedBy.length }} · <svg icon="message" class="sm"></svg> {{ i.comments.length }}</span>
              </div>
            </div>
            <div class="small">
              <div class="xs muted">Submitted by</div>
              <div class="row gap-6 mt-4"><span [avatar]="i.submittedBy" class="sm"></span><b class="truncate">{{ i.submittedBy }}</b></div>
              <div class="xs muted mt-4">{{ ago(i.submittedAt) }}</div>
            </div>
            <div class="row gap-6">
              <a class="btn sm" [routerLink]="['/review', i.id]"><svg icon="eye" class="sm"></svg> Open</a>
            </div>
          </div>
        } @empty {
          <app-empty icon="check_circle" [text]="tab() === 'pending' ? 'Inbox zero: no ideas are waiting for review. 🎉' : 'No ideas in this list.'" />
        }
      }
    </div>
  `,
})
export class ReviewQueueComponent {
  protected readonly store = inject(IdeaStore);
  private readonly auth = inject(AuthService);
  private readonly ai = inject(AiService);
  protected readonly tabs = TABS;
  protected readonly tab = signal<TabKey>(lastTab);
  protected readonly sort = signal<Sort>(lastSort);
  protected readonly ago = ago;
  protected readonly tone = deptTone;
  protected readonly icon = deptIcon;

  protected readonly counts = computed(() => {
    const shared = this.store.shared();
    return Object.fromEntries(TABS.map(([k, , st]) => [k, st ? shared.filter((i) => st.includes(i.status)).length : shared.length])) as Record<TabKey, number>;
  });

  protected readonly rows = computed(() => {
    const st = TABS.find((t) => t[0] === this.tab())![2];
    const scores = this.ai.scores();
    const list = this.store
      .shared()
      .filter((i) => !st || st.includes(i.status))
      .map((idea) => ({ idea, score: scoreText(scores[idea.id]), rank: scoreValue(scores[idea.id]), summary: descriptionOf(idea), mine: this.isMine(idea) }));
    const newest = (a: { idea: Idea }, b: { idea: Idea }) => b.idea.submittedAt.localeCompare(a.idea.submittedAt) || b.idea.id.localeCompare(a.idea.id);
    if (this.sort() === 'score') return list.sort((a, b) => b.rank - a.rank || newest(a, b));
    if (this.sort() === 'popular') return list.sort((a, b) => b.idea.likedBy.length - a.idea.likedBy.length || newest(a, b));
    return list.sort(newest);
  });

  constructor() {
    void this.ai.loadScores(true); // R2: fresh scores whenever the queue opens
  }

  protected setTab(t: TabKey): void {
    lastTab = t;
    this.tab.set(t);
  }

  protected setSort(s: Sort): void {
    lastSort = s;
    this.sort.set(s);
  }

  private isMine(i: Idea): boolean {
    return i.submittedBy.toLowerCase() === (this.auth.user()?.name ?? '').toLowerCase();
  }
}
