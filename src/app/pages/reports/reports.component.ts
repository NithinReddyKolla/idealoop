import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { Api } from '../../core/api.service';
import { AiService } from '../../core/ai.service';
import { IdeaStore } from '../../core/idea-store.service';
import { monthLabel } from '../../core/date';
import { C, HEALTH_COLOR, money } from '../../core/format';
import type { DateRange, Reports } from '../../core/models';
import { AvatarComponent, EmptyComponent, IconComponent, LoadingComponent } from '../../ui/ui';
import { DonutComponent, HBarsComponent, LegendComponent, LineComponent, PairedRowsComponent, type ChartDatum } from '../../ui/charts';

const RANGES: Array<[DateRange, string]> = [
  ['3m', 'Last 3 months'],
  ['6m', 'Last 6 months'],
  ['12m', 'Last 12 months'],
];
let lastRange: DateRange = '6m';

@Component({
  selector: 'app-reports',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent, AvatarComponent, EmptyComponent, LoadingComponent, DonutComponent, LegendComponent, LineComponent, HBarsComponent, PairedRowsComponent],
  template: `
    <div class="page-head">
      <div class="row" style="gap: 14px">
        <span class="title-icon"><svg icon="chart" class="lg"></svg></span>
        <div><h1>Analytics & Reports</h1><div class="sub">Track progress and measure impact across the innovation portfolio.</div></div>
      </div>
      <div class="row">
        <select class="select" style="width: 170px" aria-label="Date range" [value]="range()" (change)="setRange($any($event.target).value)">
          @for (r of ranges; track r[0]) {
            <option [value]="r[0]" [selected]="r[0] === range()">{{ r[1] }}</option>
          }
        </select>
      </div>
    </div>

    @if (error()) {
      <div class="card"><app-empty icon="alert" [text]="error()"><button type="button" class="btn mt-12" (click)="load()">Try again</button></app-empty></div>
    } @else if (!r()) {
      <app-loading />
    } @else {
      @let d = r()!;
      @let s = d.summary;
      <div class="grid g-5">
        <div class="card kpi"><span class="kpi-icon tone-amber"><svg icon="bulb"></svg></span><div><div class="label">Ideas (all time)</div><div class="value">{{ s.totalIdeas }}</div></div></div>
        <div class="card kpi"><span class="kpi-icon tone-green"><svg icon="check_circle"></svg></span><div><div class="label">Approval rate</div><div class="value">{{ s.approvalRate }}%</div><div class="delta flat">of decided ideas</div></div></div>
        <div class="card kpi"><span class="kpi-icon tone-blue"><svg icon="sparkles"></svg></span><div><div class="label">Avg. AI priority</div><div class="value">{{ aiStats().avgPriority ?? '—' }}<span class="muted" style="font-size: 15px">/100</span></div></div></div>
        <div class="card kpi" data-tip="Decided ideas where the reviewer's decision matched the AI's recommendation (Approve, Changes, Park; a rejection counts as matching Park).">
          <span class="kpi-icon tone-violet"><svg icon="check_circle"></svg></span>
          <div><div class="label">AI–reviewer agreement</div><div class="value">{{ aiStats().agreement === null ? '—' : aiStats().agreement + '%' }}</div>
            <div class="delta flat">{{ aiStats().matched }} of {{ aiStats().compared }} decided ideas</div></div>
        </div>
        <div class="card kpi">
          <span class="kpi-icon tone-violet"><svg icon="dollar"></svg></span>
          <div><div class="label">Budget committed</div><div class="value">{{ money(s.budgetTotal) }}</div><div class="delta flat">{{ money(s.budgetSpent) }} spent · {{ s.projects }} projects</div></div>
        </div>
      </div>

      <div class="grid g-3-1 mt-20">
        <div class="card">
          <div class="card-head">
            <h3>Idea trends</h3>
            <button type="button" class="btn ghost xs data-toggle" (click)="table.set(!table())"><svg icon="table" class="sm"></svg> {{ table() ? 'Show chart' : 'Show table' }}</button>
          </div>
          @if (table()) {
            <table class="table">
              <thead><tr><th>Month</th><th>New ideas</th><th>Approved</th><th>Cumulative</th></tr></thead>
              <tbody>
                @for (t of d.trend; track t.month) {
                  <tr><td>{{ monthLabel(t.month) }} {{ t.month.slice(0, 4) }}</td><td>{{ t.new }}</td><td>{{ t.approved }}</td><td>{{ t.cumulative }}</td></tr>
                }
              </tbody>
            </table>
          } @else {
            <app-line [points]="trend()" [height]="220" [width]="460" [callout]="totalIdeas() + (totalIdeas() === 1 ? ' idea' : ' ideas')" />
          }
          <div class="xs muted mt-8">Cumulative ideas submitted · hover for monthly new & approved</div>
        </div>
        <div class="card">
          <div class="card-head"><h3>Project performance</h3><span class="xs muted">{{ d.projectPerformance.active }} active</span></div>
          @if (d.projectPerformance.active) {
            <div class="donut-wrap">
              <app-donut [data]="performance()" [size]="150" [top]="d.projectPerformance.onTrackPct + '%'" bottom="On track" />
              <app-legend [data]="performance()" />
            </div>
          } @else {
            <app-empty icon="folder" text="No active projects yet." />
          }
        </div>
        <div class="card">
          <div class="card-head"><h3>Top contributors</h3></div>
          @for (c of d.topContributors; track c.name; let k = $index) {
            <div class="list-item" style="padding: 9px 0">
              <span class="xs muted" style="width: 14px">{{ k + 1 }}</span>
              <span [avatar]="c.name"></span>
              <div class="grow"><div class="small bold truncate">{{ c.name }}</div><div class="xs muted">{{ c.approved }} approved</div></div>
              <span class="small muted nowrap">{{ c.ideas }} idea{{ c.ideas === 1 ? '' : 's' }}</span>
            </div>
          } @empty {
            <app-empty icon="users" text="No contributors yet." />
          }
        </div>
      </div>

      <div class="grid g-3 mt-20">
        <div class="card">
          <div class="card-head"><h3>Ideas by department</h3></div>
          @if (departments().length) {
            <app-hbars [rows]="departments()" [labelWidth]="80" />
          } @else {
            <app-empty icon="layers" text="No ideas yet." />
          }
        </div>
        <div class="card">
          <div class="card-head"><h3>Average AI score by criterion</h3></div>
          @if (criteria().length) {
            <app-hbars [rows]="criteria()" [labelWidth]="120" />
          } @else {
            <app-empty icon="sparkles" text="No scored ideas yet." />
          }
          <div class="xs muted mt-8">Scale 0–10 · scored criteria only</div>
        </div>
        <div class="card">
          <div class="card-head">
            <h3>Planned vs realised impact</h3>
            <div class="legend inline xs">
              <div class="li"><span class="sw" [style.background]="s1"></span>Planned</div>
              <div class="li"><span class="sw" [style.background]="s2"></span>Actual</div>
            </div>
          </div>
          @if (d.impact.length) {
            <app-paired-rows [rows]="impact()" />
          } @else {
            <app-empty icon="target" text="Impact metrics appear once ideas are approved." />
          }
        </div>
      </div>
    }
  `,
})
export class ReportsComponent {
  private readonly api = inject(Api);
  private readonly store = inject(IdeaStore);
  private readonly ai = inject(AiService);
  /** R7: how often reviewers' decisions match the AI's recommendation, and the average AI priority. */
  protected readonly aiStats = computed(() => {
    const scores = this.ai.scores();
    const same: Record<string, string[]> = { approved: ['Approved'], needs_revision: ['Needs Revision'], parked: ['Parked', 'Rejected'] };
    const decided = this.store.shared().filter((i) => ['Approved', 'Needs Revision', 'Parked', 'Rejected'].includes(i.status) && scores[i.id]?.recommendation);
    const matched = decided.filter((i) => same[scores[i.id]!.recommendation!]?.includes(i.status)).length;
    const pr = Object.values(scores).filter((s) => s.state === 'scored' && s.priorityScore != null).map((s) => s.priorityScore!);
    return {
      compared: decided.length,
      matched,
      agreement: decided.length ? Math.round((matched / decided.length) * 100) : null,
      avgPriority: pr.length ? Math.round(pr.reduce((a, b) => a + b, 0) / pr.length) : null,
    };
  });

  protected readonly ranges = RANGES;
  protected readonly range = signal<DateRange>(lastRange);
  protected readonly r = signal<Reports | null>(null);
  protected readonly error = signal('');
  protected readonly table = signal(false);
  protected readonly money = money;
  protected readonly monthLabel = monthLabel;
  protected readonly s1 = C.s1;
  protected readonly s2 = C.s2;

  protected readonly totalIdeas = computed(() => this.r()?.trend.at(-1)?.cumulative ?? 0);
  protected readonly trend = computed<ChartDatum[]>(() =>
    (this.r()?.trend ?? []).map((t) => ({
      label: monthLabel(t.month),
      value: t.cumulative,
      tip: `${monthLabel(t.month)} ${t.month.slice(0, 4)}\n${t.cumulative} ideas total\n+${t.new} new · ${t.approved} approved`,
    })),
  );
  protected readonly performance = computed<ChartDatum[]>(() =>
    (this.r()?.projectPerformance.breakdown ?? []).map((b) => ({ label: b.health, value: b.count, color: HEALTH_COLOR[b.health] })),
  );
  protected readonly departments = computed<ChartDatum[]>(() =>
    (this.r()?.byDepartment ?? []).map((d) => ({ label: d.department, value: d.count, tip: `${d.department}\n${d.count} idea(s)` })),
  );
  protected readonly criteria = computed<ChartDatum[]>(() =>
    (this.r()?.criteria ?? []).map((c) => ({ label: c.name, value: c.avg, max: 10, display: c.avg.toFixed(1) })),
  );
  protected readonly impact = computed(() => (this.r()?.impact ?? []).slice(0, 5).map((m) => ({ label: m.metric, sub: m.idea, planned: m.planned, actual: m.actual })));

  constructor() {
    void this.ai.loadScores(); // R7: recommendations and priorities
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
    const r = await this.store.call(this.api.reports(this.range()));
    if (r) this.r.set(r);
    else if (!this.r()) this.error.set('The reports could not be loaded.');
  }
}
