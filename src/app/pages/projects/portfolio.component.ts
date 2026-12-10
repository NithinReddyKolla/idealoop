import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { IdeaStore } from '../../core/idea-store.service';
import { formatDate } from '../../core/date';
import { money, moneyFull } from '../../core/format';
import type { Project, ProjectHealth } from '../../core/models';
import { AvatarComponent, EmptyComponent, IconComponent, PillComponent } from '../../ui/ui';
import { CreateProjectComponent } from './create-project.component';

type TabKey = 'all' | 'active' | 'Planning' | 'On Hold' | 'Completed';
const TABS: Array<[TabKey, string]> = [
  ['all', 'All projects'],
  ['active', 'Active'],
  ['Planning', 'Planning'],
  ['On Hold', 'On hold'],
  ['Completed', 'Completed'],
];
let lastTab: TabKey = 'all';

@Component({
  selector: 'app-portfolio',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent, AvatarComponent, PillComponent, EmptyComponent, CreateProjectComponent],
  template: `
    <div class="page-head">
      <div class="row" style="gap: 14px">
        <span class="title-icon"><svg icon="folder" class="lg"></svg></span>
        @if (auth.isReviewer()) {
          <div><h1>Project Portfolio</h1><div class="sub">Turn approved ideas into successful projects.</div></div>
        } @else {
          <div><h1>My Projects</h1><div class="sub">Projects you own, work on, or that grew from your ideas.</div></div>
        }
      </div>
      @if (auth.isReviewer()) {
        <button type="button" class="btn primary" (click)="creating.set(true)"><svg icon="plus"></svg> Create project</button>
      }
    </div>

    <div class="grid mb-16" [class.g-4]="auth.isReviewer()" [class.g-3]="!auth.isReviewer()">
      <div class="card kpi"><span class="kpi-icon tone-blue"><svg icon="folder"></svg></span><div><div class="label">Total projects</div><div class="value">{{ all().length }}</div></div></div>
      <div class="card kpi">
        <span class="kpi-icon tone-green"><svg icon="check_circle"></svg></span>
        <div><div class="label">On track</div><div class="value">{{ health('On Track') }}</div><div class="delta flat">{{ health('At Risk') }} at risk · {{ health('Delayed') }} delayed</div></div>
      </div>
      @if (auth.isReviewer()) {
        <div class="card kpi">
          <span class="kpi-icon tone-violet"><svg icon="dollar"></svg></span>
          <div><div class="label">Total budget</div><div class="value">{{ money(budget().total) }}</div><div class="delta flat">{{ money(budget().spent) }} spent ({{ budget().pct }}%)</div></div>
        </div>
      }
      <div class="card kpi"><span class="kpi-icon tone-amber"><svg icon="trophy"></svg></span><div><div class="label">Completed</div><div class="value">{{ completed() }}</div></div></div>
    </div>

    <div class="card flush">
      <div class="tabs" style="padding: 0 16px; margin: 0" role="tablist">
        @for (t of tabs; track t[0]) {
          <button type="button" role="tab" [class.active]="tab() === t[0]" [attr.aria-selected]="tab() === t[0]" (click)="setTab(t[0])">{{ t[1] }}</button>
        }
      </div>
      @if (list().length) {
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Project</th><th>Owner</th><th>Status</th><th>Health</th><th style="min-width: 160px">Progress</th><th>Budget</th><th>Target date</th></tr></thead>
            <tbody>
              @for (p of list(); track p.id) {
                <tr class="click" (click)="open(p)">
                  <td><div class="bold" style="color: var(--primary)">{{ p.name }}</div><div class="xs muted">{{ p.id }} · {{ p.ideaIds.join(', ') }}</div></td>
                  <td><div class="row gap-6"><span [avatar]="p.owner" class="sm"></span><span class="small nowrap">{{ p.owner }}</span></div></td>
                  <td><span pill="project" [value]="p.status"></span></td>
                  <td><span pill="health" [value]="p.health"></span></td>
                  <td>
                    <div class="row gap-6">
                      <div class="grow"><div class="bar" [class.red]="p.health === 'Delayed'" [class.amber]="p.health === 'At Risk'"><span [style.width.%]="p.progress"></span></div></div>
                      <b class="small">{{ p.progress }}%</b>
                    </div>
                  </td>
                  <td class="small nowrap" [attr.data-tip]="moneyFull(p.budgetSpent) + ' of ' + moneyFull(p.costing.totalCost) + ' spent'">
                    {{ money(p.budgetSpent) }} <span class="muted">/ {{ money(p.costing.totalCost) }}</span>
                  </td>
                  <td class="small nowrap">{{ formatDate(p.targetDate) }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      } @else {
        <div style="padding: 20px">
          <app-empty icon="folder" [text]="all().length ? 'No projects in this view.' : auth.isReviewer() ? 'No projects yet. Approved ideas become projects here.' : 'You are not on any project yet. When one of your ideas becomes a project, it shows up here.'" />
        </div>
      }
    </div>

    @if (creating()) {
      <app-create-project (closed)="creating.set(false)" />
    }
  `,
})
export class PortfolioComponent {
  protected readonly auth = inject(AuthService);
  private readonly store = inject(IdeaStore);
  private readonly router = inject(Router);

  protected readonly tabs = TABS;
  protected readonly tab = signal<TabKey>(lastTab);
  protected readonly creating = signal(false);
  protected readonly money = money;
  protected readonly moneyFull = moneyFull;
  protected readonly formatDate = formatDate;

  protected readonly all = this.store.projects;
  protected readonly list = computed(() => {
    const t = this.tab();
    return this.all().filter((p) => t === 'all' || (t === 'active' ? p.status === 'In Progress' : p.status === t));
  });
  protected readonly completed = computed(() => this.all().filter((p) => p.status === 'Completed').length);
  protected readonly budget = computed(() => {
    const total = this.all().reduce((s, p) => s + p.costing.totalCost, 0);
    const spent = this.all().reduce((s, p) => s + p.budgetSpent, 0);
    return { total, spent, pct: total ? Math.round((100 * spent) / total) : 0 };
  });

  constructor() {
    void this.store.loadProjects(); // progress and health change on project pages and for other users
  }

  protected health(h: ProjectHealth): number {
    return this.all().filter((p) => p.status !== 'Completed' && p.health === h).length;
  }

  protected setTab(t: TabKey): void {
    lastTab = t;
    this.tab.set(t);
  }

  protected open(p: Project): void {
    this.router.navigate(['/projects', p.id]);
  }
}
