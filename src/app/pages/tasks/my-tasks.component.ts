import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api } from '../../core/api.service';
import { IdeaStore } from '../../core/idea-store.service';
import { ToastService } from '../../core/toast.service';
import { formatDate, isPast } from '../../core/date';
import { TASK_COLUMNS, type MyTask, type TaskStatus } from '../../core/models';
import { EmptyComponent, IconComponent, LoadingComponent, PillComponent } from '../../ui/ui';

type Filter = 'open' | 'overdue' | 'done' | 'all';
const FILTERS: Array<[Filter, string, string, string]> = [
  ['open', 'Open', 'clock', 'tone-blue'],
  ['overdue', 'Overdue', 'alert', 'tone-red'],
  ['done', 'Completed', 'check_circle', 'tone-green'],
  ['all', 'Total', 'list', 'tone-slate'],
];
let lastFilter: Filter = 'open';

/** Tasks assigned to the signed-in user across all projects. */
@Component({
  selector: 'app-my-tasks',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, IconComponent, PillComponent, EmptyComponent, LoadingComponent],
  template: `
    <div class="page-head">
      <div class="row" style="gap: 14px">
        <span class="title-icon"><svg icon="check_square" class="lg"></svg></span>
        <div><h1>My Tasks</h1><div class="sub">Tasks assigned to you across all projects.</div></div>
      </div>
    </div>

    <div class="grid g-4 mb-16">
      @for (f of filters; track f[0]) {
        <button type="button" class="card kpi clickable" [style.border-color]="filter() === f[0] ? 'var(--primary)' : null"
                [style.box-shadow]="filter() === f[0] ? '0 0 0 3px var(--primary-100)' : null" [attr.aria-pressed]="filter() === f[0]" (click)="setFilter(f[0])">
          <span class="kpi-icon" [class]="f[3]"><svg [icon]="f[2]"></svg></span>
          <div><div class="label">{{ f[1] }}</div><div class="value">{{ counts()[f[0]] }}</div></div>
        </button>
      }
    </div>

    <div class="card flush">
      @if (tasks() === null) {
        <app-loading />
      } @else if (shown().length) {
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th style="width: 40px"></th><th>Task</th><th>Project</th><th>Priority</th><th>Status</th><th>Due</th></tr></thead>
            <tbody>
              @for (t of shown(); track t.projectId + t.id) {
                <tr>
                  <td><input type="checkbox" [checked]="t.status === 'done'" [attr.aria-label]="'Mark ' + t.title + ' done'" (change)="update(t, $any($event.target).checked ? 'done' : 'todo')" /></td>
                  <td class="bold small" [style.text-decoration]="t.status === 'done' ? 'line-through' : null" [style.color]="t.status === 'done' ? 'var(--muted)' : null">{{ t.title }}</td>
                  <td><a class="small" [routerLink]="['/projects', t.projectId]">{{ t.projectName }}</a></td>
                  <td><span pill="priority" [value]="t.priority"></span></td>
                  <td>
                    <select class="select" style="height: 32px; width: 140px" [attr.aria-label]="'Status of ' + t.title" [value]="t.status" (change)="update(t, $any($event.target).value)">
                      @for (c of columns; track c[0]) {
                        <option [value]="c[0]" [selected]="c[0] === t.status">{{ c[1] }}</option>
                      }
                    </select>
                  </td>
                  <td class="small nowrap" [style.color]="overdue(t) ? 'var(--crit-ink)' : null" [style.font-weight]="overdue(t) ? 600 : null">
                    <span class="row gap-4">
                      @if (overdue(t)) {
                        <svg icon="alert" class="sm"></svg>
                      }
                      {{ formatDate(t.due) }}
                    </span>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      } @else {
        <div style="padding: 20px"><app-empty icon="check_square" [text]="tasks()!.length ? 'Nothing in this view.' : 'No tasks are assigned to you yet.'" /></div>
      }
    </div>
  `,
})
export class MyTasksComponent {
  private readonly api = inject(Api);
  private readonly store = inject(IdeaStore);
  private readonly toast = inject(ToastService);

  protected readonly filters = FILTERS;
  protected readonly columns = TASK_COLUMNS;
  protected readonly formatDate = formatDate;
  protected readonly filter = signal<Filter>(lastFilter);
  protected readonly tasks = signal<MyTask[] | null>(null);

  protected readonly counts = computed(() => {
    const t = this.tasks() ?? [];
    return { open: t.filter((x) => x.status !== 'done').length, overdue: t.filter((x) => this.overdue(x)).length, done: t.filter((x) => x.status === 'done').length, all: t.length };
  });
  protected readonly shown = computed(() => {
    const f = this.filter();
    return (this.tasks() ?? []).filter((t) => f === 'all' || (f === 'open' ? t.status !== 'done' : f === 'overdue' ? this.overdue(t) : t.status === 'done'));
  });

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    this.tasks.set((await this.store.call(this.api.myTasks())) ?? []);
  }

  protected overdue(t: MyTask): boolean {
    return t.status !== 'done' && isPast(t.due);
  }

  protected setFilter(f: Filter): void {
    lastFilter = f;
    this.filter.set(f);
  }

  protected async update(t: MyTask, status: TaskStatus): Promise<void> {
    const p = await this.store.call(this.api.updateTask(t.projectId, t.id, { status }));
    if (!p) return void this.load(); // put the checkbox / select back
    this.store.upsertProject(p);
    this.tasks.update((list) => (list ?? []).map((x) => (x.projectId === t.projectId && x.id === t.id ? { ...x, status } : x)));
    this.toast.show('Task updated');
  }
}
