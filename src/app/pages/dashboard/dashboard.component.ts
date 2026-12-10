import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AiService, scoreText } from '../../core/ai.service';
import { AssistantComponent } from '../../layout/assistant.component';
import { JourneyComponent, inr, type AiState } from '../ideas/journey';
import { Api } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { IdeaStore } from '../../core/idea-store.service';
import { ago, formatDate } from '../../core/date';
import { HEALTH_COLOR, STATUS_COLOR } from '../../core/format';
import type { Dashboard, DateRange, Idea, IdeaSummary } from '../../core/models';
import { AvatarComponent, EmptyComponent, IconComponent, LoadingComponent, PillComponent } from '../../ui/ui';
import { DonutComponent, LegendComponent, type ChartDatum } from '../../ui/charts';

const RANGES: Array<[DateRange, string]> = [
  ['1m', 'Last month'],
  ['3m', 'Last 3 months'],
  ['6m', 'Last 6 months'],
  ['12m', 'Last 12 months'],
];
let lastRange: DateRange = '6m';
const HIDE_NEXT_KEY = 'idealoop.hideWhatHappensNext';

const HEALTH_LOOK = { 'On Track': ['check_circle', 'tone-green'], 'At Risk': ['alert', 'tone-amber'], Delayed: ['clock', 'tone-red'] } as const;

type IdeaTab = 'all' | 'Draft' | 'review' | 'Needs Revision' | 'Approved' | 'closed';
const IDEA_TABS: Array<[IdeaTab, string]> = [
  ['all', 'All'],
  ['Draft', 'Drafts'],
  ['review', 'In review'],
  ['Needs Revision', 'Needs changes'],
  ['Approved', 'Approved'],
  ['closed', 'Rejected / parked'],
];
function inTab(i: Idea, tab: IdeaTab): boolean {
  if (tab === 'all') return true;
  if (tab === 'review') return i.status === 'Submitted' || i.status === 'Under Review';
  if (tab === 'closed') return i.status === 'Rejected' || i.status === 'Parked';
  return i.status === tab;
}

function activityLook(t: string): [string, string] {
  if (/approved|completed|reached/i.test(t)) return ['check_circle', 'tone-green'];
  if (/reject|risk/i.test(t)) return ['alert', 'tone-red'];
  if (/submitted|shared/i.test(t)) return ['send', 'tone-blue'];
  if (/review|revision/i.test(t)) return ['clock', 'tone-amber'];
  return ['activity', 'tone-violet'];
}

@Component({
  selector: 'app-dashboard',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, IconComponent, AvatarComponent, PillComponent, EmptyComponent, LoadingComponent, DonutComponent, LegendComponent, AssistantComponent, JourneyComponent],
  template: `
    <div class="page-head">
      <div>
        <h1>Welcome back, {{ firstName() }} 👋</h1>
        <div class="sub">{{ reviewer() ? "Here's what's happening across the innovation portfolio." : 'Track your ideas, their reviews and the projects they power.' }}</div>
      </div>
      <div class="row" style="gap: 8px">
        <a class="btn primary" routerLink="/ideas/new"><svg icon="plus"></svg> Submit Idea</a>
        <select class="select" style="width: 170px" aria-label="Date range" [value]="range()" (change)="setRange($any($event.target).value)">
          @for (r of ranges; track r[0]) {
            <option [value]="r[0]" [selected]="r[0] === range()">{{ r[1] }}</option>
          }
        </select>
      </div>
    </div>

    @if (reviewer()) {
      <!-- R6: ask anything about the portfolio; counts come from a tool, not the model -->
      <div class="mb-16"><app-assistant [embedded]="true" [ideaId]="null" /></div>
    }

    @if (error()) {
      <div class="card"><app-empty icon="alert" [text]="error()"><button type="button" class="btn mt-12" (click)="load()">Try again</button></app-empty></div>
    } @else if (!data()) {
      <app-loading />
    } @else {
      @let d = data()!;
      @let total = d.kpis.totalIdeas;
      <div class="grid g-2">
        <div class="card">
          <div class="card-head">
            <h3>Idea status overview</h3>
            @if (reviewer()) {
              <a class="link" routerLink="/ideas">Library <svg icon="arrow_right" class="sm"></svg></a>
            }
          </div>
          @if (total) {
            <div class="donut-wrap">
              <app-donut [data]="statusData()" [size]="170" [top]="'' + total" bottom="Total" />
              <app-legend [data]="statusData()" />
            </div>
          } @else {
            <app-empty icon="bulb" text="No ideas yet in this period." />
          }
        </div>
        <div class="card">
          <div class="card-head"><h3>Recent activity</h3><a class="link" routerLink="/notifications">View all <svg icon="arrow_right" class="sm"></svg></a></div>
          @for (a of d.activity.slice(0, 6); track $index) {
            <a class="list-item" style="padding: 9px 0" [routerLink]="[a.kind === 'idea' ? '/ideas' : '/projects', a.ref]">
              <span class="list-icon" [class]="look(a.text)[1]"><svg [icon]="look(a.text)[0]"></svg></span>
              <div class="grow small clamp-2">{{ a.text }}</div>
              <span class="xs muted nowrap">{{ ago(a.at) }}</span>
            </a>
          } @empty {
            <app-empty icon="activity" text="No recent activity." />
          }
        </div>
      </div>

      @if (reviewer()) {
        <div class="grid g-main-side mt-20">
          <div class="card flush">
            <div class="card-head" style="padding: 18px 20px 0">
              <h3>Recent ideas</h3>
              <a class="link" routerLink="/ideas">View all <svg icon="arrow_right" class="sm"></svg></a>
            </div>
            @if (d.recentIdeas.length) {
              <div class="table-wrap">
                <table class="table">
                  <thead><tr><th>Title</th><th>Author</th><th>Status</th><th>Priority</th><th>Submitted</th></tr></thead>
                  <tbody>
                    @for (i of d.recentIdeas; track i.id) {
                      <tr class="click" (click)="open(i)">
                        <td><div class="bold truncate" style="max-width: 230px">{{ i.title }}</div><div class="xs muted">{{ i.id }} · {{ i.department }}</div></td>
                        <td><div class="row" style="gap: 8px"><span [avatar]="i.author" class="sm"></span><span class="small nowrap">{{ i.author }}</span></div></td>
                        <td><span pill="status" [value]="i.status"></span></td>
                        <td class="bold nowrap" data-tip="AI priority score (0-100) and band">{{ prio(i.id) }}</td>
                        <td class="small muted nowrap">{{ formatDate(i.submittedAt) }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            } @else {
              <div style="padding: 0 20px 20px"><app-empty icon="bulb" text="No ideas in this period." /></div>
            }
          </div>
          <div class="card">
            <div class="card-head"><h3>Project health</h3><a class="link" routerLink="/projects">Portfolio <svg icon="arrow_right" class="sm"></svg></a></div>
            <div class="col">
              @for (h of d.projectHealth; track h.health) {
                @let pct = d.activeProjectsTotal ? round((100 * h.count) / d.activeProjectsTotal) : 0;
                <div class="row" [attr.data-tip]="h.health + '\n' + h.count + ' of ' + d.activeProjectsTotal + ' active project(s)'">
                  <span class="list-icon" [class]="healthLook[h.health][1]"><svg [icon]="healthLook[h.health][0]"></svg></span>
                  <div class="grow">
                    <div class="row between small"><b>{{ h.health }}</b><span><b>{{ h.count }}</b> <span class="muted">· {{ pct }}%</span></span></div>
                    <div class="bar thin mt-4"><span [style.width.%]="pct" [style.background]="healthColor[h.health]"></span></div>
                  </div>
                </div>
              }
              <hr class="sep" style="margin: 4px 0" />
              <div class="row between small"><span class="muted row gap-6"><svg icon="folder" class="sm"></svg> Active projects</span><b>{{ d.activeProjectsTotal }}</b></div>
              <div class="row between small"><span class="muted row gap-6"><svg icon="trophy" class="sm"></svg> Completed</span><b>{{ d.kpis.completedProjects }}</b></div>
            </div>
          </div>
        </div>
      } @else {
        <!-- D8: the submitter's home -->
        <div class="card mt-20 home-summary">
          <div class="row wrap between gap-8">
            <div><b>Hi {{ firstName() }},</b> {{ summary() }}</div>
            <a class="btn primary sm" routerLink="/ideas/new"><svg icon="plus" class="sm"></svg> Submit an idea</a>
          </div>
          @if (needsYou().length) {
            <div class="section-title mt-16">Needs you</div>
            @for (n of needsYou(); track n.idea.id) {
              <div class="row between needs-row">
                <span class="small"><b>{{ n.idea.title }}</b> <span class="muted">· {{ n.text }}</span></span>
                <a class="btn sm" [routerLink]="['/ideas', n.idea.id]">{{ n.action }}</a>
              </div>
            }
          }
        </div>
        @if (justSubmitted() && !hideNext()) {
          <div class="callout info mt-20 next-steps">
            <svg icon="info" class="sm"></svg>
            <div class="grow small">
              <b>What happens next:</b> AI feedback in about 20 s → committee review within 5 working days → you'll be notified.
              <a [routerLink]="['/ideas', justSubmitted()]">See {{ justSubmitted() }}</a>
            </div>
            <button type="button" class="btn xs ghost" (click)="dismissNext(false)">Dismiss</button>
            <button type="button" class="btn xs ghost" (click)="dismissNext(true)">Don't show again</button>
          </div>
        }
        <div class="card flush mt-20" id="my-ideas">
          <div class="card-head" style="padding: 18px 20px 0"><h3>My ideas</h3><span class="xs muted">All your ideas, drafts included</span></div>
          <div class="tabs" style="padding: 0 12px; margin: 0" role="tablist">
            @for (t of ideaTabs; track t[0]) {
              <button type="button" role="tab" [class.active]="ideaTab() === t[0]" [attr.aria-selected]="ideaTab() === t[0]" (click)="ideaTab.set(t[0])">{{ t[1] }} ({{ count(t[0]) }})</button>
            }
          </div>
          @if (myIdeas().length) {
            <div class="table-wrap">
              <table class="table">
                <thead><tr><th>Title</th><th>Status</th><th>AI review</th><th>Submitted</th></tr></thead>
                <tbody>
                  @for (i of myIdeas(); track i.id) {
                    <tr class="click" [routerLink]="['/ideas', i.id]">
                      <td>
                        <div class="bold truncate" style="max-width: 420px">{{ i.title }}</div>
                        @if (i.status !== 'Draft') { <div class="mt-4"><app-journey [idea]="i" [ai]="aiOf(i)" [compact]="true" /></div> }
                        <div class="xs muted">{{ i.id }} · {{ i.department }}
                          @if (i.status === 'Needs Revision') { · <span style="color: var(--warn-ink); font-weight: 600">Action needed: update and reshare</span> }
                          @if (i.status === 'Draft') { · <span style="color: var(--primary); font-weight: 600">Not shared yet</span> }
                        </div>
                      </td>
                      <td><span pill="status" [value]="i.status"></span></td>
                      <td class="nowrap">
                        @let c = aiCell(i);
                        @switch (c.kind) {
                          @case ('running') { <span class="tag ai-chip row gap-4"><span class="spinner" style="width: 9px; height: 9px"></span> Reviewing…</span> }
                          @case ('scored') {
                            <b>{{ c.text }}</b><span class="muted xs">/10</span>
                            @if (c.fresh) { <span class="tag ai-chip ready row gap-4"><svg icon="check_circle" class="sm"></svg> AI feedback ready</span> }
                          }
                          @case ('ask') { <span class="xs" style="color: var(--warn-ink); font-weight: 600">Answer the AI's questions</span> }
                          @default { <span class="muted">—</span> }
                        }
                      </td>
                      <td class="small muted nowrap">{{ formatDate(i.submittedAt) }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          } @else {
            <div style="padding: 0 20px 20px">
              <app-empty icon="bulb" [text]="store.mine().length ? 'No ideas with this status.' : 'You have not submitted any ideas yet. Use Submit Idea in the menu to share your first one.'" />
            </div>
          }
        </div>
        <!-- D8: Company wins (title, department and impact only) -->
        <div class="card mt-20">
          <div class="card-head"><h3 class="row gap-6"><svg icon="trophy"></svg> Company wins</h3><span class="xs muted">{{ winsLine() }}</span></div>
          @for (w of wins(); track w.idea.id) {
            <div class="row between needs-row small">
              <span><b>{{ w.idea.title }}</b> <span class="muted">· {{ w.idea.department }}</span></span>
              <span class="muted">{{ w.text }}</span>
            </div>
          } @empty {
            <div class="small muted">Approved ideas from across the company show up here.</div>
          }
        </div>
      }
    }
  `,
})
export class DashboardComponent {
  private readonly api = inject(Api);
  private readonly auth = inject(AuthService);
  protected readonly store = inject(IdeaStore);
  private readonly router = inject(Router);

  protected readonly ranges = RANGES;
  protected readonly range = signal<DateRange>(lastRange);
  protected readonly data = signal<Dashboard | null>(null);
  protected readonly error = signal('');
  protected readonly reviewer = this.auth.isReviewer;
  protected readonly firstName = computed(() => (this.auth.user()?.name ?? '').split(' ')[0]);
  protected readonly healthLook = HEALTH_LOOK;
  protected readonly healthColor = HEALTH_COLOR;
  protected readonly look = activityLook;
  protected readonly ago = ago;
  protected readonly formatDate = formatDate;
  protected readonly round = Math.round;

  /** Employee view: every own idea (drafts included), filtered by the tab. */
  protected readonly ideaTabs = IDEA_TABS;
  protected readonly ideaTab = signal<IdeaTab>('all');
  protected readonly myIdeas = computed(() =>
    this.store
      .mine()
      .filter((i) => inTab(i, this.ideaTab()))
      .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt) || b.id.localeCompare(a.id)),
  );
  protected readonly statusData = computed<ChartDatum[]>(() =>
    (this.data()?.statusBreakdown ?? [])
      .filter((s) => s.count > 0 || ['Submitted', 'Under Review', 'Approved', 'Rejected'].includes(s.status))
      .map((s) => ({ label: s.status, value: s.count, color: STATUS_COLOR[s.status] })),
  );

  private readonly ai = inject(AiService);
  /** D3: the idea just submitted (from ?new=), for the "What happens next" note and its "AI feedback ready" chip. */
  protected readonly justSubmitted = signal<string | null>(inject(ActivatedRoute).snapshot.queryParamMap.get('new'));
  protected readonly hideNext = signal(localStorage.getItem(HIDE_NEXT_KEY) === '1');

  constructor() {
    effect(() => {
      this.range();
      untracked(() => void this.load());
    });
    if (this.reviewer()) {
      void this.ai.loadScores(); // R2: the AI priority in Recent ideas
      return;
    }
    void this.ai.loadMyScores();
    // D3: follow the new idea's AI review, then refresh the column when it has finished.
    const id = this.justSubmitted();
    if (!id) return;
    this.ai.expect(id, 20);
    let refreshed = false;
    effect(() => {
      const st = this.ai.review(id)()?.review?.status;
      if (refreshed || !st || st === 'queued' || st === 'running') return;
      refreshed = true;
      untracked(() => void this.ai.loadMyScores());
    });
  }

  /** D5: the AI state of an own idea for its journey bar (from the my-scores list, or the live review). */
  protected aiOf(i: Idea): AiState {
    const live = this.ai.review(i.id)()?.review?.status;
    if (live === 'queued' || live === 'running') return 'running';
    const s = this.ai.myScores()[i.id]?.state ?? (live === 'needs_clarification' ? 'needs_clarification' : undefined);
    if (s === 'needs_clarification') return 'needs_answers';
    if (s === 'pending' || (i.id === this.justSubmitted() && !s)) return 'running';
    return s ? 'done' : null;
  }

  /** D8: one line, the money first when something is delivered. */
  protected readonly summary = computed(() => {
    const mine = this.store.mine().filter((i) => i.status !== 'Draft');
    const delivered = mine.map((i) => i.implementation?.impact).filter((x): x is NonNullable<typeof x> => !!x);
    if (delivered.length) {
      const latest = delivered.map((x) => x.period).sort().at(-1)!;
      const total = delivered.filter((x) => x.period === latest).reduce((s, x) => s + x.inr, 0);
      const month = new Date(+latest.slice(0, 4), +latest.slice(5) - 1, 1).toLocaleString('en-US', { month: 'long' });
      return `your ideas saved ≈ ${inr(total)} in ${month}.`;
    }
    const withCommittee = mine.filter((i) => i.status === 'Submitted' || i.status === 'Under Review').length;
    return mine.length ? `${mine.length} idea${mine.length === 1 ? '' : 's'} · ${withCommittee} with the committee.` : 'got an idea? It takes 60 seconds.';
  });

  /** D8: what is waiting on the author: AI questions, requested changes, drafts. */
  protected readonly needsYou = computed(() => {
    const scores = this.ai.myScores();
    const out: Array<{ idea: Idea; text: string; action: string }> = [];
    for (const i of this.store.mine()) {
      if (i.status === 'Needs Revision') out.push({ idea: i, text: 'the committee asked for changes', action: 'Revise' });
      else if (i.status === 'Draft') out.push({ idea: i, text: 'draft, not shared yet', action: 'Continue' });
      else if ((i.status === 'Submitted' || i.status === 'Under Review') && scores[i.id]?.state === 'needs_clarification')
        out.push({ idea: i, text: 'the AI has questions for you', action: 'Answer' });
    }
    return out;
  });

  /** D8: approved ideas across the company, most rupees first (title, department, impact only). */
  protected readonly wins = computed(() =>
    this.store
      .shared()
      .filter((i) => i.status === 'Approved')
      .map((i) => {
        const im = i.implementation?.impact;
        const done = i.implementation?.milestones.filter((m) => m.done).length ?? 0;
        return { idea: i, inr: im?.totalInr ?? 0, text: im ? `${inr(im.totalInr)} saved so far` : i.implementation ? `In delivery · ${done}/${i.implementation.milestones.length}` : 'Approved' };
      })
      .sort((a, b) => b.inr - a.inr)
      .slice(0, 5),
  );
  protected readonly winsLine = computed(() => {
    const q = new Date();
    const start = new Date(q.getFullYear(), Math.floor(q.getMonth() / 3) * 3, 1).toISOString().slice(0, 10);
    const approved = this.store.shared().filter((i) => i.status === 'Approved' && (i.stageSince ?? '') >= start).length;
    const saved = this.store.shared().reduce((s, i) => s + (i.implementation?.impact?.totalInr ?? 0), 0);
    return `Employee ideas this quarter: ${approved} approved · ${inr(saved)} saved`;
  });

  /** Reviewers: "68 · P2" from the one reviewer score (R2). */
  protected prio(id: string): string {
    return scoreText(this.ai.scores()[id]);
  }

  /** Employees: the AI review of each own idea, as on its idea page (plain average of the criteria, no priority). */
  protected aiCell(i: Idea): { kind: 'running' | 'scored' | 'ask' | 'none'; text?: string; fresh?: boolean } {
    if (i.status === 'Draft') return { kind: 'none' };
    const live = this.ai.review(i.id)()?.review?.status;
    if (live === 'queued' || live === 'running') return { kind: 'running' };
    const s = this.ai.myScores()[i.id];
    const fresh = i.id === this.justSubmitted() && !!live;
    if (s?.state === 'scored' && s.average != null) return { kind: 'scored', text: s.average.toFixed(1), fresh };
    if (s?.state === 'needs_clarification' || live === 'needs_clarification') return { kind: 'ask' };
    if (i.id === this.justSubmitted() || s?.state === 'pending') return { kind: 'running' };
    return { kind: 'none' };
  }

  protected dismissNext(forever: boolean): void {
    if (forever) localStorage.setItem(HIDE_NEXT_KEY, '1');
    this.hideNext.set(true);
  }

  protected setRange(r: DateRange): void {
    lastRange = r;
    this.range.set(r);
  }

  protected async load(): Promise<void> {
    this.error.set('');
    const d = await this.store.call(this.api.dashboard(this.range()));
    if (d) this.data.set(d);
    else if (!this.data()) this.error.set('The dashboard could not be loaded.');
  }

  protected count(tab: IdeaTab): number {
    return this.store.mine().filter((i) => inTab(i, tab)).length;
  }

  protected open(i: IdeaSummary): void {
    const pending = i.status === 'Submitted' || i.status === 'Under Review';
    this.router.navigate([this.reviewer() && pending ? '/review' : '/ideas', i.id]);
  }
}
