import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AiService, scoreText, scoreValue, type IdeaScore } from '../../core/ai.service';
import { AuthService } from '../../core/auth.service';
import { IdeaStore } from '../../core/idea-store.service';
import { ago, workingDaysSince } from '../../core/date';
import { deptIcon, deptTone } from '../../core/format';
import { DEPARTMENTS, descriptionOf, type Idea, type IdeaStatus } from '../../core/models';
import { AvatarComponent, EmptyComponent, IconComponent, LoadingComponent, PillComponent } from '../../ui/ui';

type TabKey = 'waiting' | 'revision' | 'decided' | 'all';
const TABS: Array<[TabKey, string, IdeaStatus[] | null]> = [
  ['waiting', 'Waiting for a decision', ['Submitted', 'Under Review']],
  ['revision', 'Needs revision', ['Needs Revision']],
  ['decided', 'Decided', ['Approved', 'Rejected', 'Parked']],
  ['all', 'All ideas', null],
];
type Sort = 'priority' | 'waiting' | 'newest';
type Band = '' | 'P1' | 'P2' | 'P3' | 'P4' | 'none';
interface Filters {
  department: string;
  band: Band;
  duplicates: boolean;
  overdue: boolean;
}
const NO_FILTERS: Filters = { department: '', band: '', duplicates: false, overdue: false };
/** The brief's promise: a committee decision within 5 working days. */
const SLA_DAYS = 5;
/** Overlap relations that make an idea a possible duplicate (the Overlap agent's judgement). */
const DUPLICATE_RELATIONS = ['duplicate', 'overlapping'];
const REC: Record<string, [string, string]> = { approved: ['AI: Approve', 'good'], needs_revision: ['AI: Changes', 'warn'], parked: ['AI: Park', 'gray'] };

// Kept while the app is open, so going back to the queue keeps the view.
let lastTab: TabKey = 'waiting';
let lastSort: Sort = 'priority';
let lastFilters: Filters = { ...NO_FILTERS };

interface Row {
  idea: Idea;
  summary: string;
  mine: boolean;
  score: IdeaScore | undefined;
  scoreLabel: string;
  rank: number;
  rec: [string, string] | null;
  /** The closest similar idea when the Overlap agent judged it a duplicate or overlapping. */
  dup: { id: string; pct: number | null; relation: string; tip: string } | null;
  /** Working days with the committee (Submitted or Under Review); null otherwise. */
  waiting: number | null;
}

/**
 * R3. Reviewers' inbox: what is waiting, for how long, and what the AI thinks of it (priority, recommendation,
 * possible duplicate). Decisions are made on the review page, after reading the idea.
 */
@Component({
  selector: 'app-review-queue',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, IconComponent, AvatarComponent, PillComponent, EmptyComponent, LoadingComponent],
  template: `
    <div class="page-head">
      <div class="row" style="gap: 14px">
        <span class="title-icon"><svg icon="clipboard" class="lg"></svg></span>
        <div><h1>Review Ideas</h1><div class="sub">What is waiting, for how long, and what the AI thinks of it. AI advises, reviewers decide.</div></div>
      </div>
    </div>

    <!-- At a glance, over the ideas waiting for a decision; each tile filters the list -->
    <div class="grid g-4 mb-16">
      <button type="button" class="card clickable kpi" [class.tile-on]="isView('waiting')" (click)="show({})">
        <span class="kpi-icon tone-blue"><svg icon="clipboard"></svg></span>
        <div><div class="label">Waiting for a decision</div><div class="value">{{ glance().waiting }}</div></div>
      </button>
      <button type="button" class="card clickable kpi" [class.tile-on]="isView('overdue')" (click)="show({ overdue: true })">
        <span class="kpi-icon" [class]="glance().overdue ? 'tone-amber' : 'tone-slate'"><svg icon="clock"></svg></span>
        <div><div class="label">Over {{ sla }} working days</div><div class="value">{{ glance().overdue }}</div></div>
      </button>
      <button type="button" class="card clickable kpi" [class.tile-on]="isView('duplicates')" (click)="show({ duplicates: true })">
        <span class="kpi-icon tone-violet"><svg icon="layers"></svg></span>
        <div><div class="label">Possible duplicates</div><div class="value">{{ glance().duplicates }}</div></div>
      </button>
      <button type="button" class="card clickable kpi" [class.tile-on]="isView('p1')" (click)="show({ band: 'P1' })">
        <span class="kpi-icon tone-green"><svg icon="flag"></svg></span>
        <div><div class="label">P1 waiting</div><div class="value">{{ glance().p1 }}</div></div>
      </button>
    </div>

    <div class="card">
      <div class="tabs" role="tablist">
        @for (t of tabs; track t[0]) {
          <button type="button" role="tab" [class.active]="tab() === t[0]" [attr.aria-selected]="tab() === t[0]" (click)="setTab(t[0])">{{ t[1] }} ({{ counts()[t[0]] }})</button>
        }
      </div>

      <div class="row wrap gap-8 mb-8">
        <select class="select" style="width: 160px" aria-label="Department" [value]="f().department" (change)="set({ department: $any($event.target).value })">
          <option value="">All departments</option>
          @for (d of departments; track d) { <option [value]="d" [selected]="d === f().department">{{ d }}</option> }
        </select>
        <select class="select" style="width: 140px" aria-label="Priority band" [value]="f().band" (change)="set({ band: $any($event.target).value })">
          <option value="">All bands</option>
          @for (b of bands; track b[0]) { <option [value]="b[0]" [selected]="b[0] === f().band">{{ b[1] }}</option> }
        </select>
        <label class="row small bold" style="gap: 6px; cursor: pointer"><input type="checkbox" [checked]="f().duplicates" (change)="set({ duplicates: $any($event.target).checked })" /> Possible duplicates</label>
        <label class="row small bold" style="gap: 6px; cursor: pointer"><input type="checkbox" [checked]="f().overdue" (change)="set({ overdue: $any($event.target).checked })" /> Over {{ sla }} working days</label>
        @if (filtered()) {
          <button type="button" class="btn ghost xs" (click)="set(noFilters)">Clear filters</button>
        }
        <span class="grow"></span>
        <select class="select" style="width: 170px" aria-label="Sort" [value]="sort()" (change)="setSort($any($event.target).value)">
          <option value="priority">Highest priority</option>
          <option value="waiting">Waiting longest</option>
          <option value="newest">Newest first</option>
        </select>
      </div>

      @if (store.loadState() === 'loading') {
        <app-loading />
      } @else {
        @for (r of rows(); track r.idea.id) {
          @let i = r.idea;
          <div class="review-row">
            <span class="review-thumb" [class]="tone(i.department)"><svg [icon]="icon(i.department)"></svg></span>
            <div style="min-width: 0">
              <div class="row gap-6 wrap">
                <a class="bold" [routerLink]="['/review', i.id]" style="color: var(--text); font-size: 15px">{{ i.title }}</a>
                <span pill="status" [value]="i.status"></span>
                @if (r.mine) { <span class="tag gray" data-tip="You can't decide on your own idea: another reviewer will.">Your idea</span> }
              </div>
              <div class="small muted clamp-2 mt-4">{{ r.summary }}</div>
              <div class="row wrap gap-6 mt-8">
                <span class="tag">{{ i.department }}</span>
                <span class="tag row gap-4" [class.gray]="r.score?.state !== 'needs_clarification'" [class.warn]="r.score?.state === 'needs_clarification'"
                      [attr.data-tip]="r.score?.state === 'needs_clarification' ? 'Too vague to score: the AI asked the author for more detail.' : 'AI priority score (0-100) and band'">
                  <svg icon="sparkles" class="sm"></svg> {{ r.scoreLabel }}
                </span>
                @if (r.rec; as rec) {
                  <span class="tag" [class]="rec[1]" data-tip="The AI's recommended decision; open the idea to see why.">{{ rec[0] }}</span>
                }
                @if (r.dup; as d) {
                  <a class="tag warn row gap-4" [routerLink]="['/review', d.id]" [attr.data-tip]="d.tip">
                    <svg icon="layers" class="sm"></svg> {{ d.pct !== null ? d.pct + '% like ' : 'Like ' }}{{ d.id }}
                  </a>
                }
                <span class="xs muted row gap-4"><svg icon="message" class="sm"></svg> {{ i.comments.length }}</span>
              </div>
            </div>
            <div class="small">
              <div class="xs muted">Submitted by</div>
              <div class="row gap-6 mt-4"><span [avatar]="i.submittedBy" class="sm"></span><b class="truncate">{{ i.submittedBy }}</b></div>
              @if (r.waiting !== null) {
                <div class="xs mt-4" [style.color]="r.waiting > sla ? 'var(--warn-ink)' : null" [style.font-weight]="r.waiting > sla ? 600 : null">
                  {{ r.waiting === 0 ? 'Waiting since today' : 'Waiting ' + r.waiting + (r.waiting === 1 ? ' working day' : ' working days') }}
                </div>
              } @else {
                <div class="xs muted mt-4">{{ ago(i.submittedAt) }}</div>
              }
            </div>
            <div class="row gap-6">
              <a class="btn sm" [routerLink]="['/review', i.id]"><svg icon="eye" class="sm"></svg> Open</a>
            </div>
          </div>
        } @empty {
          <app-empty icon="check_circle" [text]="filtered() ? 'No ideas match these filters.' : tab() === 'waiting' ? 'Inbox zero: no ideas are waiting for a decision. 🎉' : 'No ideas in this list.'" />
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
  protected readonly departments = DEPARTMENTS;
  protected readonly bands: Array<[Band, string]> = [['P1', 'P1'], ['P2', 'P2'], ['P3', 'P3'], ['P4', 'P4'], ['none', 'No score yet']];
  protected readonly sla = SLA_DAYS;
  protected readonly noFilters = NO_FILTERS;
  protected readonly tab = signal<TabKey>(lastTab);
  protected readonly sort = signal<Sort>(lastSort);
  protected readonly f = signal<Filters>(lastFilters);
  protected readonly ago = ago;
  protected readonly tone = deptTone;
  protected readonly icon = deptIcon;

  /** Every shared idea with what the queue shows about it. */
  private readonly all = computed<Row[]>(() => {
    const scores = this.ai.scores();
    const me = (this.auth.user()?.name ?? '').toLowerCase();
    return this.store.shared().map((idea) => {
      const s = scores[idea.id];
      const m = s?.topMatch;
      const withCommittee = idea.status === 'Submitted' || idea.status === 'Under Review';
      return {
        idea,
        summary: descriptionOf(idea),
        mine: idea.submittedBy.toLowerCase() === me,
        score: s,
        scoreLabel: scoreText(s),
        rank: scoreValue(s),
        rec: s?.recommendation ? (REC[s.recommendation] ?? null) : null,
        dup: m && DUPLICATE_RELATIONS.includes(m.relation ?? '') ? this.dupFlag(m) : null,
        waiting: withCommittee ? workingDaysSince(idea.stageSince || idea.submittedAt) : null,
      };
    });
  });

  private readonly waitingRows = computed(() => this.all().filter((r) => r.waiting !== null));

  protected readonly glance = computed(() => {
    const w = this.waitingRows();
    return {
      waiting: w.length,
      overdue: w.filter((r) => r.waiting! > SLA_DAYS).length,
      duplicates: w.filter((r) => r.dup).length,
      p1: w.filter((r) => r.score?.priorityBand === 'P1').length,
    };
  });

  protected readonly counts = computed(() => {
    const all = this.all();
    return Object.fromEntries(TABS.map(([k, , st]) => [k, st ? all.filter((r) => st.includes(r.idea.status)).length : all.length])) as Record<TabKey, number>;
  });

  protected readonly filtered = computed(() => {
    const f = this.f();
    return !!(f.department || f.band || f.duplicates || f.overdue);
  });

  protected readonly rows = computed(() => {
    const st = TABS.find((t) => t[0] === this.tab())![2];
    const f = this.f();
    const list = this.all().filter(
      (r) =>
        (!st || st.includes(r.idea.status)) &&
        (!f.department || r.idea.department === f.department) &&
        (!f.band || (f.band === 'none' ? r.score?.state !== 'scored' : r.score?.priorityBand === f.band)) &&
        (!f.duplicates || r.dup) &&
        (!f.overdue || (r.waiting ?? 0) > SLA_DAYS),
    );
    const newest = (a: Row, b: Row) => b.idea.submittedAt.localeCompare(a.idea.submittedAt) || b.idea.id.localeCompare(a.idea.id);
    if (this.sort() === 'priority') return list.sort((a, b) => b.rank - a.rank || newest(a, b));
    if (this.sort() === 'waiting') return list.sort((a, b) => (b.waiting ?? -1) - (a.waiting ?? -1) || -newest(a, b));
    return list.sort(newest);
  });

  constructor() {
    void this.ai.loadScores(true); // fresh scores, recommendations and matches whenever the queue opens
  }

  private dupFlag(m: NonNullable<IdeaScore['topMatch']>): Row['dup'] {
    const how = m.source === 'index'
      ? `Very similar to ${m.ideaId} by the similarity check (the AI has not compared them: this idea was too vague for a full review).`
      : `The AI judged it ${m.relation} with ${m.ideaId}.`;
    return { id: m.ideaId, pct: m.similarity != null ? Math.round(m.similarity * 100) : null, relation: m.relation!, tip: `${how} Open it to compare.` };
  }

  /** A glance tile: the waiting ideas, with one filter. */
  protected show(only: Partial<Filters>): void {
    this.setTab('waiting');
    this.set({ ...NO_FILTERS, ...only });
  }

  /** Which tile matches the current view (highlighted). */
  protected isView(v: 'waiting' | 'overdue' | 'duplicates' | 'p1'): boolean {
    if (this.tab() !== 'waiting') return false;
    const f = this.f();
    const only = (k: keyof Filters, value: unknown) =>
      (Object.keys(NO_FILTERS) as Array<keyof Filters>).every((key) => (key === k ? f[key] === value : f[key] === NO_FILTERS[key]));
    if (v === 'waiting') return !this.filtered();
    if (v === 'overdue') return only('overdue', true);
    if (v === 'duplicates') return only('duplicates', true);
    return only('band', 'P1');
  }

  protected setTab(t: TabKey): void {
    lastTab = t;
    this.tab.set(t);
  }

  protected setSort(s: Sort): void {
    lastSort = s;
    this.sort.set(s);
  }

  protected set(change: Partial<Filters>): void {
    lastFilters = { ...this.f(), ...change };
    this.f.set(lastFilters);
  }
}
