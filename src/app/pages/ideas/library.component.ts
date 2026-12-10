import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { AiService, scoreText, scoreValue } from '../../core/ai.service';
import { IdeaStore } from '../../core/idea-store.service';
import { ago, formatDate } from '../../core/date';
import { DEPARTMENTS, STATUS_OPTIONS, TAG_FACETS, descriptionOf, type Idea } from '../../core/models';
import { AvatarComponent, EmptyComponent, IconComponent, LoadingComponent, PillComponent } from '../../ui/ui';

type Sort = 'newest' | 'popular' | 'score';
const HIDE_NEXT_KEY = 'idealoop.hideWhatHappensNext';
const RECENT_MS = 10 * 60 * 1000;

interface Filters {
  department: string;
  /** A status, 'pending' (Submitted + Under Review), 'Draft' (my drafts) or '' for all shared ideas. */
  status: string;
  sort: Sort;
  mine: boolean;
  q: string;
  view: 'cards' | 'table';
  /** A tag slug, or '' for all tags. */
  tag: string;
}

/** Kept while the app is open, like the original. */
let saved: Filters = { department: '', status: '', sort: 'newest', mine: false, q: '', view: 'cards', tag: '' };

interface Row {
  idea: Idea;
  /** Reviewers: the AI priority as text ("68 · P2") and its sort value. */
  score: string;
  rank: number;
  likes: number;
  liked: boolean;
  comments: number;
  summary: string;
  project: string;
}

@Component({
  selector: 'app-library',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, IconComponent, AvatarComponent, PillComponent, EmptyComponent, LoadingComponent],
  template: `
    <div class="page-head">
      <div class="row" style="gap: 14px">
        <span class="title-icon"><svg icon="bulb" class="lg"></svg></span>
        <div><h1>Idea Library</h1><div class="sub">Explore, support and contribute to ideas from across the organization.</div></div>
      </div>
    </div>

    @if (justSubmitted() && !hideNext()) {
      <div class="callout info mb-16 next-steps">
        <svg icon="info" class="sm"></svg>
        <div class="grow small">
          <b>What happens next:</b> AI feedback in about 20 s → committee review within 5 working days → you'll be notified.
          <a [routerLink]="['/ideas', justSubmitted()]">See {{ justSubmitted() }}</a>
        </div>
        <button type="button" class="btn xs ghost" (click)="dismissNext(false)">Dismiss</button>
        <button type="button" class="btn xs ghost" (click)="dismissNext(true)">Don't show again</button>
      </div>
    }

    <div class="card mb-16" style="padding: 12px 14px">
      <div class="row wrap">
        <select class="select" style="width: 170px" aria-label="Department" [value]="f().department" (change)="set({ department: $any($event.target).value })">
          <option value="">All departments</option>
          @for (d of departments; track d) {
            <option [value]="d" [selected]="d === f().department">{{ d }}</option>
          }
        </select>
        <select class="select" style="width: 200px" aria-label="Status" [value]="f().status" (change)="set({ status: $any($event.target).value })">
          <option value="">All statuses</option>
          <option value="pending">Submitted + Under Review</option>
          @for (s of statuses; track s) {
            <option [value]="s" [selected]="s === f().status">{{ s }}</option>
          }
          <option value="Draft">My drafts</option>
        </select>
        <select class="select" style="width: 160px" aria-label="Sort" [value]="f().sort" (change)="set({ sort: $any($event.target).value })">
          <option value="newest">Newest first</option>
          <option value="popular">Most supported</option>
          @if (reviewer()) { <option value="score">Highest priority</option> }
        </select>
        <select class="select" style="width: 180px" aria-label="Tag" [value]="f().tag" (focus)="store.loadTags()" (change)="set({ tag: $any($event.target).value })">
          <option value="">All tags</option>
          @for (g of tagGroups(); track g.facet) {
            <optgroup [label]="g.label">
              @for (t of g.tags; track t.slug) {
                <option [value]="t.slug" [selected]="t.slug === f().tag">{{ t.label }}</option>
              }
            </optgroup>
          }
        </select>
        <label class="row small bold" style="gap: 6px; cursor: pointer"><input type="checkbox" [checked]="f().mine" (change)="set({ mine: $any($event.target).checked })" /> My ideas</label>
        <div class="search grow" style="max-width: 320px">
          <svg icon="search"></svg>
          <input placeholder="Search ideas…" aria-label="Search ideas" [value]="f().q" (input)="set({ q: $any($event.target).value })" />
        </div>
        <div class="seg" style="margin-left: auto">
          <button type="button" [class.active]="f().view === 'cards'" (click)="set({ view: 'cards' })"><svg icon="grid" class="sm"></svg> Cards</button>
          <button type="button" [class.active]="f().view === 'table'" (click)="set({ view: 'table' })"><svg icon="list" class="sm"></svg> Table</button>
        </div>
      </div>
    </div>

    @if (store.loadState() === 'loading') {
      <app-loading />
    } @else if (store.loadState() === 'error') {
      <div class="card"><app-empty icon="alert" [text]="store.loadError()"><button type="button" class="btn mt-12" (click)="store.load()">Try again</button></app-empty></div>
    } @else if (!rows().length) {
      <div class="card"><app-empty icon="search" text="No ideas match these filters." /></div>
    } @else if (f().view === 'cards') {
      <div class="xs muted mb-8">{{ rows().length }} idea(s)</div>
      <div class="grid g-3">
        @for (r of rows(); track r.idea.id) {
          <div class="card clickable idea-card" role="link" tabindex="0" (click)="open(r.idea)" (keydown.enter)="open(r.idea)">
            <div class="row between top"><h4 class="clamp-2">{{ r.idea.title }}</h4><span pill="status" [value]="r.idea.status"></span></div>
            @switch (aiState(r.idea)) {
              @case ('reviewing') { <span class="tag ai-chip row gap-4"><span class="spinner" style="width: 9px; height: 9px"></span> Reviewing…</span> }
              @case ('ready') { <span class="tag ai-chip ready row gap-4"><svg icon="check_circle" class="sm"></svg> AI feedback ready</span> }
            }
            <div class="small muted clamp-3">{{ r.summary }}</div>
            @if (r.idea.tags?.length) {
              <div class="row wrap gap-4 mt-8">
                @for (t of r.idea.tags!.slice(0, 3); track t.slug) {
                  <span class="tag" [class.gray]="t.facet !== 'type'">{{ t.label }}</span>
                }
              </div>
            }
            <div class="row wrap gap-6">
              <span class="tag">{{ r.idea.department }}</span>
              @if (reviewer()) { <span class="tag gray" data-tip="AI priority score (0-100) and band">{{ r.score }}</span> }
              @if (r.project) {
                <span class="tag row gap-4" style="background: #f1edff; color: #6a4ce2"><svg icon="rocket" class="sm"></svg> {{ r.project }}</span>
              }
            </div>
            <div class="meta">
              <span [avatar]="r.idea.submittedBy" class="sm"></span>
              <div class="grow"><div class="small bold truncate">{{ r.idea.submittedBy }}</div><div class="xs muted">{{ ago(r.idea.submittedAt) }}</div></div>
              <span class="like-btn" style="cursor: default"><svg icon="message" class="sm"></svg>{{ r.comments }}</span>
            </div>
          </div>
        }
      </div>
    } @else {
      <div class="card flush">
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Idea</th><th>Department</th><th>Author</th><th>Status</th>@if (reviewer()) {<th>Priority</th>}<th>Comments</th><th>Submitted</th></tr></thead>
            <tbody>
              @for (r of rows(); track r.idea.id) {
                <tr class="click" (click)="open(r.idea)">
                  <td><div class="bold truncate" style="max-width: 280px">{{ r.idea.title }}</div><div class="xs muted">{{ r.idea.id }} · v{{ r.idea.revision }}</div></td>
                  <td><span class="tag">{{ r.idea.department }}</span></td>
                  <td><div class="row" style="gap: 8px"><span [avatar]="r.idea.submittedBy" class="sm"></span><span class="small nowrap">{{ r.idea.submittedBy }}</span></div></td>
                  <td><span pill="status" [value]="r.idea.status"></span></td>
                  @if (reviewer()) { <td class="bold">{{ r.score }}</td> }
                  <td class="small nowrap"><span class="row gap-4"><svg icon="message" class="sm"></svg> {{ r.comments }}</span></td>
                  <td class="small muted nowrap">{{ formatDate(r.idea.submittedAt) }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      </div>
    }
  `,
})
export class LibraryComponent {
  protected readonly store = inject(IdeaStore);
  private readonly auth = inject(AuthService);
  private readonly ai = inject(AiService);
  /** D9: submitters never see scores in the Library. */
  protected readonly reviewer = this.auth.isReviewer;
  /** D3: the idea just submitted (from ?new=), for the "What happens next" note and its card's chip. */
  protected readonly justSubmitted = signal<string | null>(null);
  protected readonly hideNext = signal(localStorage.getItem(HIDE_NEXT_KEY) === '1');
  private watchedRecent = false;
  private readonly router = inject(Router);

  protected readonly departments = DEPARTMENTS;
  protected readonly statuses = STATUS_OPTIONS;
  protected readonly ago = ago;
  protected readonly formatDate = formatDate;
  protected readonly f = signal<Filters>({ ...saved, tag: saved.tag ?? '' });
  /** Tags in use on the visible ideas first; the full list once loaded. */
  protected readonly tagGroups = computed(() =>
    TAG_FACETS.map(([facet, label]) => ({ facet, label, tags: this.store.tagList().filter((t) => t.facet === facet) })).filter((g) => g.tags.length),
  );

  protected readonly rows = computed<Row[]>(() => {
    const f = this.f();
    const me = (this.auth.user()?.name ?? '').toLowerCase();
    const q = f.q.trim().toLowerCase();
    const projects = this.store.projects();
    let list = this.store.ideas().filter((i) => (f.status === 'Draft' ? i.status === 'Draft' : i.status !== 'Draft'));
    if (f.status === 'pending') list = list.filter((i) => i.status === 'Submitted' || i.status === 'Under Review');
    else if (f.status && f.status !== 'Draft') list = list.filter((i) => i.status === f.status);
    if (f.department) list = list.filter((i) => i.department === f.department);
    if (f.mine) list = list.filter((i) => i.submittedBy.toLowerCase() === me);
    if (f.tag) list = list.filter((i) => (i.tags ?? []).some((t) => t.slug === f.tag));
    if (q) list = list.filter((i) => [i.id, i.title, i.problem, i.solution, i.submittedBy, i.department].some((x) => x.toLowerCase().includes(q)));
    const scores = this.ai.scores();
    const rows = list.map((idea) => ({
      idea,
      score: scoreText(scores[idea.id]),
      rank: scoreValue(scores[idea.id]),
      likes: idea.likedBy.length,
      liked: idea.likedBy.some((n) => n.toLowerCase() === me),
      comments: idea.comments.length,
      summary: descriptionOf(idea),
      project: projects.find((p) => p.ideaIds.includes(idea.id))?.id ?? '',
    }));
    const newest = (a: Row, b: Row) => b.idea.submittedAt.localeCompare(a.idea.submittedAt) || b.idea.id.localeCompare(a.idea.id);
    if (f.sort === 'popular') return rows.sort((a, b) => b.likes - a.likes || newest(a, b));
    if (f.sort === 'score') return rows.sort((a, b) => b.rank - a.rank || newest(a, b));
    return rows.sort(newest);
  });

  constructor() {
    void this.ai.loadScores(); // R2: reviewers see the AI priority (no-op for submitters)
    // Links from the dashboard set filters with ?mine=1&status=…&department=…
    void this.store.loadTags();
    const qp = inject(ActivatedRoute).snapshot.queryParamMap;
    this.justSubmitted.set(qp.get('new'));
    // D3: once the ideas are loaded, watch the author's ideas submitted in the last few minutes, so their cards
    // show "Reviewing…" and then "AI feedback ready" (also after a page reload).
    effect(() => {
      const list = this.store.ideas();
      if (this.watchedRecent || !list.length) return;
      this.watchedRecent = true;
      untracked(() => {
        const since = Date.now() - RECENT_MS;
        for (const i of list.filter((x) => this.store.isMine(x) && x.status === 'Submitted' && Date.parse(x.submittedAt) > since)) {
          if (!this.ai.review(i.id)()) void this.ai.watch(i.id);
        }
      });
    });
    if (qp.keys.some((k) => k !== 'new')) {
      this.set({ mine: qp.get('mine') === '1', status: qp.get('status') ?? '', department: qp.get('department') ?? '' });
    }
  }

  protected set(change: Partial<Filters>): void {
    saved = { ...this.f(), ...change };
    this.f.set(saved);
  }

  protected open(i: Idea): void {
    this.router.navigate(['/ideas', i.id]);
  }

  /** D3: the AI review of the author's own idea, while it runs and right after. */
  protected aiState(i: Idea): 'reviewing' | 'ready' | null {
    if (!this.store.isMine(i)) return null;
    const r = this.ai.review(i.id)()?.review;
    if (!r) return i.id === this.justSubmitted() ? 'reviewing' : null;
    if (r.status === 'queued' || r.status === 'running') return 'reviewing';
    const fresh = r.created_at && Date.now() - Date.parse(r.created_at) < RECENT_MS;
    return i.id === this.justSubmitted() || fresh ? 'ready' : null;
  }

  protected dismissNext(forever: boolean): void {
    if (forever) localStorage.setItem(HIDE_NEXT_KEY, '1');
    this.hideNext.set(true);
  }

  protected like(e: Event, i: Idea): void {
    e.stopPropagation();
    void this.store.like(i.id);
  }
}
