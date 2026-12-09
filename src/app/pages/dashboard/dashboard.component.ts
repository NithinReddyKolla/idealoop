import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { Api } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { IdeaStore } from '../../core/idea-store.service';
import { ago, formatDate } from '../../core/date';
import { HEALTH_COLOR, STATUS_COLOR } from '../../core/format';
import type { Dashboard, DateRange, IdeaSummary } from '../../core/models';
import { AvatarComponent, EmptyComponent, IconComponent, LoadingComponent, PillComponent } from '../../ui/ui';
import { BarsComponent, DonutComponent, LegendComponent, type ChartDatum } from '../../ui/charts';

const RANGES: Array<[DateRange, string]> = [
  ['1m', 'Last month'],
  ['3m', 'Last 3 months'],
  ['6m', 'Last 6 months'],
  ['12m', 'Last 12 months'],
];
let lastRange: DateRange = '6m';

const HEALTH_LOOK = { 'On Track': ['check_circle', 'tone-green'], 'At Risk': ['alert', 'tone-amber'], Delayed: ['clock', 'tone-red'] } as const;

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
  imports: [RouterLink, NgTemplateOutlet, IconComponent, AvatarComponent, PillComponent, EmptyComponent, LoadingComponent, DonutComponent, LegendComponent, BarsComponent],
  template: `
    <div class="page-head">
      <div>
        <h1>Welcome back, {{ firstName() }} 👋</h1>
        <div class="sub">{{ reviewer() ? "Here's what's happening across the innovation portfolio." : 'Track your ideas, reviews and the projects they power.' }}</div>
      </div>
      <div class="row">
        <select class="select" style="width: 170px" aria-label="Date range" [value]="range()" (change)="setRange($any($event.target).value)">
          @for (r of ranges; track r[0]) {
            <option [value]="r[0]" [selected]="r[0] === range()">{{ r[1] }}</option>
          }
        </select>
        <a class="btn primary" routerLink="/ideas/new"><svg icon="plus"></svg> Submit Idea</a>
      </div>
    </div>

    @if (error()) {
      <div class="card"><app-empty icon="alert" [text]="error()"><button type="button" class="btn mt-12" (click)="load()">Try again</button></app-empty></div>
    } @else if (!data()) {
      <app-loading />
    } @else {
      @let d = data()!;
      @let k = d.kpis;
      <div class="grid g-4">
        <a class="card clickable kpi" routerLink="/ideas" [queryParams]="reviewer() ? {} : { mine: 1 }">
          <span class="kpi-icon tone-amber"><svg icon="bulb"></svg></span>
          <div class="grow">
            <div class="label">{{ reviewer() ? 'Total ideas' : 'My ideas' }}</div>
            <div class="value">{{ k.totalIdeas }}</div>
            <ng-container *ngTemplateOutlet="delta; context: { $implicit: k.totalIdeasDelta }" />
          </div>
        </a>
        <a class="card clickable kpi" [routerLink]="reviewer() ? '/review' : '/ideas'" [queryParams]="reviewer() ? {} : { mine: 1, status: 'pending' }">
          <span class="kpi-icon tone-orange"><svg icon="clock"></svg></span>
          <div class="grow"><div class="label">Pending review</div><div class="value">{{ k.pendingReview }}</div><span class="delta flat">Submitted + under review</span></div>
        </a>
        <a class="card clickable kpi" routerLink="/ideas" [queryParams]="reviewer() ? { status: 'Approved' } : { status: 'Approved', mine: 1 }">
          <span class="kpi-icon tone-green"><svg icon="check_circle"></svg></span>
          <div class="grow">
            <div class="label">Approved ideas</div>
            <div class="value">{{ k.approved }}</div>
            <ng-container *ngTemplateOutlet="delta; context: { $implicit: k.approvedDelta }" />
          </div>
        </a>
        <a class="card clickable kpi" routerLink="/projects">
          <span class="kpi-icon tone-blue"><svg icon="rocket"></svg></span>
          <div class="grow">
            <div class="label">Active projects</div>
            <div class="value">{{ k.activeProjects }}</div>
            <span class="delta flat"><svg icon="trophy" class="sm"></svg> {{ k.completedProjects }} completed</span>
          </div>
        </a>
      </div>

      <div class="grid g-3-1 mt-20">
        <div class="card">
          <div class="card-head"><h3>Idea status overview</h3><a class="link" routerLink="/ideas">Library <svg icon="arrow_right" class="sm"></svg></a></div>
          @if (k.totalIdeas) {
            <div class="donut-wrap">
              <app-donut [data]="statusData()" [size]="170" [top]="'' + k.totalIdeas" bottom="Total" />
              <app-legend [data]="statusData()" />
            </div>
          } @else {
            <app-empty icon="bulb" text="No ideas yet in this view." />
          }
        </div>
        <div class="card">
          <div class="card-head"><h3>Idea pipeline</h3><span class="xs muted">Selected period · conversion funnel</span></div>
          <app-bars [data]="pipeline()" [height]="200" [width]="360" />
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

      <div class="grid g-main-side mt-20">
        <div class="card flush">
          <div class="card-head" style="padding: 18px 20px 0">
            <h3>{{ reviewer() ? 'Recent ideas' : 'My recent ideas' }}</h3>
            <a class="link" routerLink="/ideas" [queryParams]="reviewer() ? {} : { mine: 1 }">View all <svg icon="arrow_right" class="sm"></svg></a>
          </div>
          @if (d.recentIdeas.length) {
            <div class="table-wrap">
              <table class="table">
                <thead><tr><th>Title</th><th>Author</th><th>Status</th><th>AI score</th><th>Submitted</th></tr></thead>
                <tbody>
                  @for (i of d.recentIdeas; track i.id) {
                    <tr class="click" (click)="open(i)">
                      <td><div class="bold truncate" style="max-width: 300px">{{ i.title }}</div><div class="xs muted">{{ i.id }} · {{ i.department }}</div></td>
                      <td><div class="row" style="gap: 8px"><span [avatar]="i.author" class="sm"></span><span class="small nowrap">{{ i.author }}</span></div></td>
                      <td><span pill="status" [value]="i.status"></span></td>
                      <td class="bold">{{ i.score ?? '—' }}<span class="muted xs">/10</span></td>
                      <td class="small muted nowrap">{{ formatDate(i.submittedAt) }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          } @else {
            <div style="padding: 0 20px 20px">
              <app-empty icon="bulb" text="You haven't submitted any ideas yet." />
              <div class="row" style="justify-content: center"><a class="btn primary" routerLink="/ideas/new"><svg icon="plus"></svg> Submit your first idea</a></div>
            </div>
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
            <div class="row between small"><span class="muted row gap-6"><svg icon="trophy" class="sm"></svg> Completed</span><b>{{ k.completedProjects }}</b></div>
          </div>
        </div>
      </div>
    }

    <ng-template #delta let-v>
      @if (v == null) {
        <span class="delta flat">No prior-period baseline</span>
      } @else {
        <span class="delta" [class.up]="v > 0" [class.down]="v < 0" [class.flat]="v === 0">
          <svg [icon]="v >= 0 ? 'arrow_up' : 'arrow_down'" class="sm"></svg>{{ abs(v) }}% vs prior period
        </span>
      }
    </ng-template>
  `,
})
export class DashboardComponent {
  private readonly api = inject(Api);
  private readonly auth = inject(AuthService);
  private readonly store = inject(IdeaStore);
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
  protected readonly abs = Math.abs;

  protected readonly statusData = computed<ChartDatum[]>(() =>
    (this.data()?.statusBreakdown ?? [])
      .filter((s) => s.count > 0 || ['Submitted', 'Under Review', 'Approved', 'Rejected'].includes(s.status))
      .map((s) => ({ label: s.status, value: s.count, color: STATUS_COLOR[s.status] })),
  );
  protected readonly pipeline = computed<ChartDatum[]>(() => {
    const p = this.data()?.pipeline ?? [];
    const first = p[0]?.count ?? 0;
    return p.map((s, i) => ({
      label: s.stage,
      value: s.count,
      tip: `${s.stage}\n${s.count} idea(s)` + (i ? ` · ${first ? Math.round((100 * s.count) / first) : 0}% of submitted` : ''),
    }));
  });

  constructor() {
    effect(() => {
      this.range();
      untracked(() => void this.load());
    });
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

  protected open(i: IdeaSummary): void {
    const pending = i.status === 'Submitted' || i.status === 'Under Review';
    this.router.navigate([this.reviewer() && pending ? '/review' : '/ideas', i.id]);
  }
}
