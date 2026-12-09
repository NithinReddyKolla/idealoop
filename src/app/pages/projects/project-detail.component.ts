import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { Observable } from 'rxjs';
import { Api, type TaskForm } from '../../core/api.service';
import { IdeaStore } from '../../core/idea-store.service';
import { ToastService } from '../../core/toast.service';
import { ago, formatDate, formatDateTime, isPast } from '../../core/date';
import { C, HEALTH_COLOR, moneyFull } from '../../core/format';
import {
  PRIORITIES,
  PROJECT_HEALTH_OPTIONS,
  PROJECT_STATUS_OPTIONS,
  TASK_COLUMNS,
  daysRemaining,
  type Priority,
  type ProjectDetail,
  type ProjectHealth,
  type ProjectStatus,
  type Task,
  type TaskStatus,
} from '../../core/models';
import { AvatarComponent, EmptyComponent, IconComponent, LoadingComponent, ModalComponent, PillComponent } from '../../ui/ui';
import { DonutComponent, LineComponent, type ChartDatum } from '../../ui/charts';

type Tab = 'overview' | 'tasks' | 'milestones' | 'risks' | 'team' | 'activity';
const TABS: Array<[Tab, string]> = [
  ['overview', 'Overview'],
  ['tasks', 'Tasks'],
  ['milestones', 'Milestones'],
  ['risks', 'Risks'],
  ['team', 'Team & budget'],
  ['activity', 'Activity'],
];
const COST_ROWS: Array<['laborCost' | 'infraCost' | 'toolingCost' | 'contingencyCost', string]> = [
  ['laborCost', 'Labor / resources'],
  ['infraCost', 'Infra / cloud'],
  ['toolingCost', 'Tooling / licenses'],
  ['contingencyCost', 'Contingency'],
];
const SEVERITY_TONE: Record<Priority, string> = { High: 'tone-red', Medium: 'tone-amber', Low: 'tone-green' };
/** Last tab opened per project, while the app is open. */
const lastTab = new Map<string, Tab>();

type Dialog = { kind: 'task'; task: Task | null } | { kind: 'status' } | { kind: 'milestone' } | { kind: 'risk' } | null;

@Component({
  selector: 'app-project-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, FormsModule, RouterLink, IconComponent, AvatarComponent, PillComponent, EmptyComponent, LoadingComponent, ModalComponent, DonutComponent, LineComponent],
  template: `
    <a class="crumb" routerLink="/projects"><svg icon="arrow_left" class="sm"></svg> Back to portfolio</a>
    @if (error()) {
      <div class="card"><app-empty icon="alert" [text]="error()"><a class="btn mt-12" routerLink="/projects">Back to portfolio</a></app-empty></div>
    } @else if (!p()) {
      <app-loading />
    } @else {
      @let pr = p()!;
      <div class="page-head">
        <div class="row top" style="gap: 14px">
          <span class="title-icon tone-violet"><svg icon="rocket" class="lg"></svg></span>
          <div>
            <div class="row wrap gap-6"><h1>{{ pr.name }}</h1><span pill="project" [value]="pr.status"></span><span pill="health" [value]="pr.health"></span></div>
            @if (pr.description) {
              <div class="sub">{{ pr.description }}</div>
            }
            <div class="row wrap small muted mt-8" style="gap: 14px">
              <span>{{ pr.id }}</span>
              <span class="row gap-4"><svg icon="user" class="sm"></svg> Owner: <b>{{ pr.owner }}</b></span>
              <span class="row gap-4"><svg icon="calendar" class="sm"></svg> {{ formatDate(pr.startDate) }} → {{ formatDate(pr.targetDate) }}</span>
              <span class="row gap-4">
                <svg icon="bulb" class="sm"></svg>
                @for (i of pr.ideas; track i.id; let last = $last) {
                  <a [routerLink]="['/ideas', i.id]">{{ i.id }}</a>{{ last ? '' : ',' }}
                }
              </span>
            </div>
          </div>
        </div>
        @if (pr.canEdit) {
          <div class="row">
            <button type="button" class="btn" (click)="openTask(null)"><svg icon="plus"></svg> Add task</button>
            <button type="button" class="btn primary" (click)="openStatus()"><svg icon="refresh"></svg> Update status</button>
          </div>
        }
      </div>

      <div class="tabs" role="tablist">
        @for (t of tabs; track t[0]) {
          <button type="button" role="tab" [class.active]="tab() === t[0]" [attr.aria-selected]="tab() === t[0]" (click)="setTab(t[0])">
            {{ t[1] }}{{ t[0] === 'tasks' ? ' (' + pr.tasksTotal + ')' : t[0] === 'risks' ? ' (' + pr.openRisks + ')' : '' }}
          </button>
        }
      </div>

      @switch (tab()) {
        @case ('overview') {
          <div class="grid g-4">
            <div class="card kpi">
              <app-donut [data]="progressRing()" [size]="72" [thickness]="8" [top]="pr.progress + '%'" unit="%" />
              <div><div class="label">Project progress</div><div class="bold mt-4"><span pill="health" [value]="pr.health"></span></div><div class="xs muted mt-4">{{ pr.tasksDone }}/{{ pr.tasksTotal }} tasks done</div></div>
            </div>
            <div class="card kpi">
              <app-donut [data]="budgetRing()" [size]="72" [thickness]="8" [top]="budgetPct() + '%'" />
              <div><div class="label">Budget utilization</div><div class="value" style="font-size: 20px">{{ moneyFull(pr.budgetSpent) }}</div><div class="xs muted">of {{ moneyFull(pr.costing.totalCost) }}</div></div>
            </div>
            <div class="card kpi">
              <span class="kpi-icon" [class.tone-red]="late()" [class.tone-amber]="!late()"><svg icon="calendar"></svg></span>
              <div>
                <div class="label">Days remaining</div>
                <div class="value">{{ days() == null ? '—' : late() ? -days()! + ' late' : days() + ' days' }}</div>
                <div class="xs muted">Until {{ formatDate(pr.targetDate) }}</div>
              </div>
            </div>
            <div class="card kpi">
              <span class="kpi-icon tone-violet"><svg icon="users"></svg></span>
              <div>
                <div class="label">Team members</div>
                <div class="value">{{ pr.team.length }}</div>
                <div class="avatar-stack mt-4">
                  @for (t of pr.team.slice(0, 6); track t) {
                    <span [avatar]="t" class="sm"></span>
                  }
                </div>
              </div>
            </div>
          </div>

          <div class="grid g-2 mt-20">
            <div class="card">
              <div class="card-head"><h3>Milestones</h3><span class="xs muted">{{ doneMilestones() }}/{{ pr.milestones.length }} reached{{ pr.canEdit ? ' · click to toggle' : '' }}</span></div>
              <div class="stepper">
                @for (m of pr.milestones; track m.id; let k = $index) {
                  <div class="step" [class.done]="m.done" [class.current]="k === currentMilestone()" [style.cursor]="pr.canEdit ? 'pointer' : 'default'"
                       [attr.data-tip]="m.name + '\n' + (m.done ? 'Reached' : 'Pending') + ' · due ' + formatDate(m.due)" (click)="toggleMilestone(m.id)">
                    <span class="node">@if (m.done) {<svg icon="check"></svg>}</span>
                    <span class="nm">{{ m.name }}</span>
                    <span class="dt">{{ m.due ? formatDate(m.due, true) : 'TBD' }}</span>
                  </div>
                }
              </div>
            </div>
            <div class="card">
              <div class="card-head"><h3>Progress trend</h3><span class="xs muted">% of tasks completed</span></div>
              @if (history().length > 1) {
                <app-line [points]="history()" [height]="180" [width]="520" [yMax]="100" suffix="%" />
              } @else {
                <app-empty icon="trend_up" text="Progress history will appear as tasks are completed." />
              }
            </div>
          </div>

          <div class="grid g-3-1 mt-20">
            <div class="card">
              <div class="card-head"><h3>Task board</h3><a class="link" href="" (click)="$event.preventDefault(); setTab('tasks')">Open board <svg icon="arrow_right" class="sm"></svg></a></div>
              <div class="grid g-3" style="gap: 10px">
                @for (c of columns; track c[0]) {
                  <div class="kcol" style="min-height: auto; padding: 10px">
                    <h4>{{ c[1] }}<span class="muted">{{ byStatus()[c[0]].length }}</span></h4>
                    @for (t of byStatus()[c[0]].slice(0, 3); track t.id) {
                      <div class="small truncate mb-8" [style.color]="c[0] === 'done' ? 'var(--muted)' : null" [style.text-decoration]="c[0] === 'done' ? 'line-through' : null">{{ t.title }}</div>
                    } @empty {
                      <div class="xs muted">—</div>
                    }
                  </div>
                }
              </div>
            </div>
            <div class="card">
              <div class="card-head"><h3>Risks & blockers</h3><a class="link" href="" (click)="$event.preventDefault(); setTab('risks')">All <svg icon="arrow_right" class="sm"></svg></a></div>
              @for (r of openRisks().slice(0, 4); track r.id) {
                <div class="list-item" style="padding: 8px 0">
                  <span class="list-icon" [class]="severityTone[r.severity]"><svg icon="alert"></svg></span>
                  <div class="grow small">{{ r.text }}</div>
                  <span pill="priority" [value]="r.severity"></span>
                </div>
              } @empty {
                <div class="small muted row gap-4"><svg icon="check_circle" class="sm"></svg> No open risks.</div>
              }
            </div>
            <div class="card">
              <div class="card-head"><h3>Recent activity</h3></div>
              <ng-container *ngTemplateOutlet="activityList; context: { $implicit: 4 }" />
            </div>
          </div>

          <div class="grid g-2 mt-20">
            <div class="card">
              <div class="card-head"><h3>Success metrics</h3></div>
              <div class="prose">{{ pr.successMetrics || '—' }}</div>
              <div class="section-title mt-16">Expected ROI</div>
              <div class="prose">{{ pr.expectedRoi || '—' }}</div>
            </div>
            <div class="card">
              <div class="card-head"><h3>Source ideas</h3></div>
              @for (i of pr.ideas; track i.id) {
                <a class="list-item" style="padding: 8px 0" [routerLink]="['/ideas', i.id]">
                  <span class="list-icon tone-amber"><svg icon="bulb"></svg></span>
                  <div class="grow"><div class="small bold">{{ i.title }}</div><div class="xs muted">{{ i.id }} · {{ i.author }}</div></div>
                  <span pill="status" [value]="i.status"></span>
                </a>
              }
            </div>
          </div>
        }

        @case ('tasks') {
          <div class="row between mb-12">
            <span class="small muted">{{ pr.canEdit ? 'Drag cards between columns or use the move buttons.' : 'Read-only: only the project team, reviewers and assignees can update tasks.' }}</span>
          </div>
          <div class="kanban">
            @for (c of columns; track c[0]) {
              <div class="kcol" [class.drop]="dropCol() === c[0]" (dragover)="dragOver($event, c[0])" (dragleave)="dropCol.set(null)" (drop)="drop($event, c[0])">
                <h4>{{ c[1] }}<span class="muted">{{ byStatus()[c[0]].length }}</span></h4>
                @for (t of byStatus()[c[0]]; track t.id) {
                  <div class="ktask" [class.done]="t.status === 'done'" [class.dragging]="dragging() === t.id" [attr.draggable]="pr.canEdit"
                       (dragstart)="dragStart($event, t)" (dragend)="dragging.set(null); dropCol.set(null)">
                    <div class="row between top">
                      <span class="t">{{ t.title }}</span>
                      @if (pr.canEdit) {
                        <button type="button" class="x-btn" aria-label="Edit task" (click)="openTask(t)"><svg icon="edit" class="sm"></svg></button>
                      }
                    </div>
                    <div class="row between mt-8">
                      <div class="row gap-6">
                        @if (t.assignee) {
                          <span [avatar]="t.assignee" class="sm"></span>
                        }
                        <span class="xs muted">{{ t.assignee || 'Unassigned' }}</span>
                      </div>
                      <div class="row gap-6">
                        <span pill="priority" [value]="t.priority"></span>
                        <span class="xs" [class.bold]="overdue(t)" [class.muted]="!overdue(t)" [style.color]="overdue(t) ? 'var(--crit-ink)' : null">{{ t.due ? formatDate(t.due, true) : '' }}</span>
                      </div>
                    </div>
                    @if (pr.canEdit) {
                      <div class="row gap-6 mt-8">
                        @for (o of columns; track o[0]) {
                          @if (o[0] !== t.status) {
                            <button type="button" class="btn xs" (click)="move(t, o[0])">→ {{ o[1] }}</button>
                          }
                        }
                      </div>
                    }
                  </div>
                } @empty {
                  <div class="xs muted" style="padding: 8px">No tasks</div>
                }
              </div>
            }
          </div>
        }

        @case ('milestones') {
          <div class="card">
            <div class="card-head">
              <h3>Milestones</h3>
              @if (pr.canEdit) {
                <button type="button" class="btn sm" (click)="dialog.set({ kind: 'milestone' })"><svg icon="plus" class="sm"></svg> Add milestone</button>
              }
            </div>
            <table class="table">
              <thead><tr><th>Milestone</th><th>Due</th><th>Status</th></tr></thead>
              <tbody>
                @for (m of pr.milestones; track m.id) {
                  <tr>
                    <td class="bold small">{{ m.name }}</td>
                    <td class="small">{{ formatDate(m.due) }}</td>
                    <td>
                      @if (pr.canEdit) {
                        <button type="button" class="btn xs" [class.success]="m.done" (click)="toggleMilestone(m.id)">
                          @if (m.done) {
                            <svg icon="check" class="sm"></svg> Reached
                          } @else {
                            Mark reached
                          }
                        </button>
                      } @else {
                        <span class="pill" [class.p-Completed]="m.done" [class.p-OnHold]="!m.done">{{ m.done ? 'Reached' : 'Pending' }}</span>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }

        @case ('risks') {
          <div class="card">
            <div class="card-head">
              <h3>Risks & blockers</h3>
              @if (pr.canEdit) {
                <button type="button" class="btn sm" (click)="dialog.set({ kind: 'risk' })"><svg icon="plus" class="sm"></svg> Add risk</button>
              }
            </div>
            @for (r of pr.risks; track r.id) {
              @let resolved = r.status === 'resolved';
              <div class="list-item">
                <span class="list-icon" [class]="resolved ? 'tone-slate' : severityTone[r.severity]"><svg [icon]="resolved ? 'check_circle' : 'alert'"></svg></span>
                <div class="grow small" [style.text-decoration]="resolved ? 'line-through' : null" [style.color]="resolved ? 'var(--muted)' : null">{{ r.text }}</div>
                <span pill="priority" [value]="r.severity"></span>
                @if (pr.canEdit) {
                  <button type="button" class="btn xs" (click)="setRisk(r.id, resolved ? 'open' : 'resolved')">{{ resolved ? 'Reopen' : 'Resolve' }}</button>
                }
              </div>
            } @empty {
              <app-empty icon="shield" text="No risks logged." />
            }
          </div>
        }

        @case ('team') {
          <div class="grid g-2">
            <div class="card">
              <div class="card-head"><h3>Team</h3><span class="xs muted">{{ pr.totalResources }} allocated · {{ pr.totalHours }} planned hrs</span></div>
              @for (t of pr.team; track t) {
                <div class="list-item" style="padding: 8px 0">
                  <span [avatar]="t" class="sm"></span><span class="grow small bold">{{ t }}</span>
                  @if (t === pr.owner) {
                    <span class="tag">Owner</span>
                  }
                </div>
              }
              <div class="section-title mt-16">Role allocation</div>
              <table class="table">
                <thead><tr><th>Role</th><th>Headcount</th><th>Planned hours</th></tr></thead>
                <tbody>
                  @for (r of roles(); track r[0]) {
                    <tr><td class="small">{{ r[0] }}</td><td>{{ r[1].count }}</td><td>{{ r[1].hours }}</td></tr>
                  }
                </tbody>
              </table>
            </div>
            <div class="card">
              <div class="card-head"><h3>Budget</h3><span class="xs muted">{{ moneyFull(pr.budgetSpent) }} spent</span></div>
              @for (c of costRows; track c[0]) {
                <div class="row between small" style="padding: 8px 0; border-bottom: 1px solid var(--border)"><span class="muted">{{ c[1] }}</span><b>{{ moneyFull(pr.costing[c[0]]) }}</b></div>
              }
              <div class="row between" style="padding: 10px 0"><b>Total budget</b><b>{{ moneyFull(pr.costing.totalCost) }}</b></div>
              <div class="bar" [class.red]="pr.budgetSpent > pr.costing.totalCost * 0.9"><span [style.width.%]="min(100, budgetPct())"></span></div>
              <div class="xs muted mt-8">Created by {{ pr.createdBy }} · {{ formatDateTime(pr.createdAt) }}</div>
            </div>
          </div>
        }

        @case ('activity') {
          <div class="card"><ng-container *ngTemplateOutlet="activityList; context: { $implicit: 50 }" /></div>
        }
      }

      <ng-template #activityList let-n>
        @for (a of pr.activity.slice(0, n); track $index) {
          <div class="list-item" style="padding: 8px 0">
            <span [avatar]="a.actor" class="sm"></span>
            <div class="grow small"><b>{{ a.actor }}</b> <span class="muted">·</span> {{ a.text }}</div>
            <span class="xs muted nowrap">{{ ago(a.at) }}</span>
          </div>
        } @empty {
          <div class="small muted">No activity yet.</div>
        }
      </ng-template>

      @switch (dialog()?.kind) {
        @case ('task') {
          <app-modal [title]="taskEditing() ? 'Edit task' : 'Add task'" (closed)="dialog.set(null)">
            <form class="form-grid" (ngSubmit)="saveTask()">
              <div class="field full"><label for="t-title">Title <span class="req">*</span></label><input class="input" id="t-title" name="title" maxlength="200" [(ngModel)]="taskForm.title" /></div>
              <div class="field">
                <label for="t-assignee">Assignee</label>
                <select class="select" id="t-assignee" name="assignee" [(ngModel)]="taskForm.assignee">
                  <option value="">Unassigned</option>
                  @for (m of members(); track m) {
                    <option [value]="m">{{ m }}</option>
                  }
                </select>
              </div>
              <div class="field"><label for="t-due">Due date</label><input class="input" id="t-due" type="date" name="due" [(ngModel)]="taskForm.due" /></div>
              <div class="field">
                <label for="t-priority">Priority</label>
                <select class="select" id="t-priority" name="priority" [(ngModel)]="taskForm.priority">
                  @for (x of priorities; track x) {
                    <option [value]="x">{{ x }}</option>
                  }
                </select>
              </div>
              <div class="field">
                <label for="t-status">Status</label>
                <select class="select" id="t-status" name="status" [(ngModel)]="taskForm.status">
                  @for (c of columns; track c[0]) {
                    <option [value]="c[0]">{{ c[1] }}</option>
                  }
                </select>
              </div>
            </form>
            <div footer>
              @if (taskEditing(); as t) {
                <button type="button" class="btn danger" style="margin-right: auto" [disabled]="busy()" (click)="deleteTask(t)"><svg icon="trash"></svg> Delete</button>
              }
              <button type="button" class="btn" (click)="dialog.set(null)">Cancel</button>
              <button type="button" class="btn primary" [disabled]="busy()" (click)="saveTask()">{{ taskEditing() ? 'Save' : 'Add task' }}</button>
            </div>
          </app-modal>
        }
        @case ('status') {
          <app-modal title="Update project status" (closed)="dialog.set(null)">
            <form class="form-grid" (ngSubmit)="saveStatus()">
              <div class="field">
                <label for="s-status">Status</label>
                <select class="select" id="s-status" name="status" [(ngModel)]="statusForm.status">
                  @for (s of projectStatuses; track s) {
                    <option [value]="s">{{ s }}</option>
                  }
                </select>
              </div>
              <div class="field">
                <label for="s-health">Health</label>
                <select class="select" id="s-health" name="health" [(ngModel)]="statusForm.health">
                  @for (h of healthOptions; track h) {
                    <option [value]="h">{{ h }}</option>
                  }
                </select>
              </div>
              <div class="field"><label for="s-spent">Budget spent (USD)</label><input class="input" id="s-spent" type="number" min="0" step="100" name="spent" [(ngModel)]="statusForm.budgetSpent" /></div>
              <div class="field"><label for="s-target">Target date</label><input class="input" id="s-target" type="date" name="target" [(ngModel)]="statusForm.targetDate" /></div>
              <div class="callout info full"><svg icon="bell" class="sm"></svg><span class="small">Status and health changes notify everyone following the portfolio.</span></div>
            </form>
            <div footer>
              <button type="button" class="btn" (click)="dialog.set(null)">Cancel</button>
              <button type="button" class="btn primary" [disabled]="busy()" (click)="saveStatus()">Save</button>
            </div>
          </app-modal>
        }
        @case ('milestone') {
          <app-modal title="Add milestone" (closed)="dialog.set(null)">
            <form class="form-grid" (ngSubmit)="addMilestone()">
              <div class="field full"><label for="m-name">Name</label><input class="input" id="m-name" name="name" maxlength="200" [(ngModel)]="msForm.name" /></div>
              <div class="field"><label for="m-due">Due date</label><input class="input" id="m-due" type="date" name="due" [(ngModel)]="msForm.due" /></div>
            </form>
            <div footer>
              <button type="button" class="btn" (click)="dialog.set(null)">Cancel</button>
              <button type="button" class="btn primary" [disabled]="busy()" (click)="addMilestone()">Add</button>
            </div>
          </app-modal>
        }
        @case ('risk') {
          <app-modal title="Add risk or blocker" (closed)="dialog.set(null)">
            <form class="col gap-16" (ngSubmit)="addRisk()">
              <div class="field"><label for="r-text">Description</label><textarea class="textarea" id="r-text" name="text" rows="3" maxlength="1000" [(ngModel)]="riskForm.text"></textarea></div>
              <div class="field">
                <label for="r-sev">Severity</label>
                <select class="select" id="r-sev" name="severity" [(ngModel)]="riskForm.severity">
                  @for (x of priorities; track x) {
                    <option [value]="x">{{ x }}</option>
                  }
                </select>
              </div>
            </form>
            <div footer>
              <button type="button" class="btn" (click)="dialog.set(null)">Cancel</button>
              <button type="button" class="btn primary" [disabled]="busy()" (click)="addRisk()">Add risk</button>
            </div>
          </app-modal>
        }
      }
    }
  `,
})
export class ProjectDetailComponent {
  /** From the :projectId route parameter. */
  readonly projectId = input.required<string>();

  private readonly api = inject(Api);
  private readonly store = inject(IdeaStore);
  private readonly toast = inject(ToastService);

  protected readonly tabs = TABS;
  protected readonly columns = TASK_COLUMNS;
  protected readonly costRows = COST_ROWS;
  protected readonly priorities = PRIORITIES;
  protected readonly projectStatuses = PROJECT_STATUS_OPTIONS;
  protected readonly healthOptions = PROJECT_HEALTH_OPTIONS;
  protected readonly severityTone = SEVERITY_TONE;
  protected readonly formatDate = formatDate;
  protected readonly formatDateTime = formatDateTime;
  protected readonly ago = ago;
  protected readonly moneyFull = moneyFull;
  protected readonly min = Math.min;

  protected readonly p = signal<ProjectDetail | null>(null);
  protected readonly error = signal('');
  protected readonly tab = signal<Tab>('overview');
  protected readonly busy = signal(false);
  protected readonly dialog = signal<Dialog>(null);
  protected readonly dragging = signal<number | null>(null);
  protected readonly dropCol = signal<TaskStatus | null>(null);

  // Modal forms (plain objects bound with ngModel; reset each time a modal opens).
  protected taskForm: TaskForm = { title: '', assignee: '', due: '', priority: 'Medium', status: 'todo' };
  protected statusForm: { status: ProjectStatus; health: ProjectHealth; budgetSpent: number; targetDate: string } = { status: 'Planning', health: 'On Track', budgetSpent: 0, targetDate: '' };
  protected msForm = { name: '', due: '' };
  protected riskForm: { text: string; severity: Priority } = { text: '', severity: 'Medium' };

  protected readonly taskEditing = computed(() => {
    const d = this.dialog();
    return d?.kind === 'task' ? d.task : null;
  });
  protected readonly members = computed(() => {
    const p = this.p();
    return p ? [...new Set([p.owner, ...p.team])] : [];
  });
  protected readonly byStatus = computed(() => {
    const tasks = this.p()?.tasks ?? [];
    return { todo: tasks.filter((t) => t.status === 'todo'), in_progress: tasks.filter((t) => t.status === 'in_progress'), done: tasks.filter((t) => t.status === 'done') };
  });
  protected readonly openRisks = computed(() => (this.p()?.risks ?? []).filter((r) => r.status !== 'resolved'));
  protected readonly doneMilestones = computed(() => (this.p()?.milestones ?? []).filter((m) => m.done).length);
  protected readonly currentMilestone = computed(() => (this.p()?.milestones ?? []).findIndex((m) => !m.done));
  protected readonly days = computed(() => daysRemaining(this.p()?.targetDate ?? ''));
  protected readonly late = computed(() => (this.days() ?? 0) < 0);
  protected readonly budgetPct = computed(() => {
    const p = this.p();
    return p && p.costing.totalCost ? Math.round((100 * p.budgetSpent) / p.costing.totalCost) : 0;
  });
  protected readonly roles = computed(() => Object.entries(this.p()?.roles ?? {}));
  protected readonly progressRing = computed<ChartDatum[]>(() => {
    const p = this.p()!;
    return [
      { label: 'Complete', value: p.progress, color: HEALTH_COLOR[p.health] ?? C.s1 },
      { label: 'Remaining', value: 100 - p.progress, color: C.track },
    ];
  });
  protected readonly budgetRing = computed<ChartDatum[]>(() => {
    const p = this.p()!;
    return [
      { label: 'Spent', value: p.budgetSpent, color: this.budgetPct() > 90 ? C.crit : C.s1, tip: `Spent\n${moneyFull(p.budgetSpent)}` },
      { label: 'Remaining', value: Math.max(0, p.costing.totalCost - p.budgetSpent), color: C.track, tip: `Remaining\n${moneyFull(Math.max(0, p.costing.totalCost - p.budgetSpent))}` },
    ];
  });
  protected readonly history = computed<ChartDatum[]>(() =>
    (this.p()?.progressHistory ?? []).map((h) => ({ label: formatDate(h.date, true), value: h.value, tip: `${formatDate(h.date)}\n${h.value}% complete` })),
  );

  constructor() {
    effect(() => {
      const id = this.projectId();
      untracked(() => {
        this.p.set(null);
        this.error.set('');
        this.tab.set(lastTab.get(id) ?? 'overview');
        void this.load(id);
      });
    });
  }

  private async load(id: string): Promise<void> {
    const p = await this.store.call(this.api.project(id));
    if (id !== this.projectId()) return;
    if (p) this.apply(p);
    else this.error.set(`Project ${id} could not be loaded.`);
  }

  private apply(p: ProjectDetail): void {
    this.p.set(p);
    this.store.upsertProject(p);
  }

  /** Runs a project write; on success shows the returned page. */
  private async run(request: Observable<ProjectDetail>, done?: string): Promise<boolean> {
    this.busy.set(true);
    const p = await this.store.call(request);
    this.busy.set(false);
    if (!p) return false;
    this.apply(p);
    if (done) this.toast.show(done);
    return true;
  }

  protected setTab(t: Tab): void {
    lastTab.set(this.projectId(), t);
    this.tab.set(t);
  }

  protected overdue(t: Task): boolean {
    return t.status !== 'done' && isPast(t.due);
  }

  // ---------- tasks ----------
  protected openTask(task: Task | null): void {
    this.taskForm = task
      ? { title: task.title, assignee: task.assignee, due: task.due, priority: task.priority, status: task.status }
      : { title: '', assignee: '', due: '', priority: 'Medium', status: 'todo' };
    void this.store.loadPeople();
    this.dialog.set({ kind: 'task', task });
  }

  protected async saveTask(): Promise<void> {
    const f = { ...this.taskForm, title: this.taskForm.title.trim() };
    if (!f.title) return this.toast.error('Task title is required.');
    const t = this.taskEditing();
    const id = this.projectId();
    if (await this.run(t ? this.api.updateTask(id, t.id, f) : this.api.addTask(id, f), t ? 'Task updated' : 'Task added')) this.dialog.set(null);
  }

  protected async deleteTask(t: Task): Promise<void> {
    if (await this.run(this.api.deleteTask(this.projectId(), t.id), 'Task deleted')) this.dialog.set(null);
  }

  protected move(t: Task, status: TaskStatus): void {
    void this.run(this.api.updateTask(this.projectId(), t.id, { status }));
  }

  protected dragStart(e: DragEvent, t: Task): void {
    if (!this.p()?.canEdit) return;
    e.dataTransfer?.setData('text/plain', String(t.id));
    this.dragging.set(t.id);
  }

  protected dragOver(e: DragEvent, col: TaskStatus): void {
    if (this.dragging() == null) return;
    e.preventDefault();
    this.dropCol.set(col);
  }

  protected drop(e: DragEvent, col: TaskStatus): void {
    e.preventDefault();
    this.dropCol.set(null);
    const id = Number(e.dataTransfer?.getData('text/plain') || this.dragging());
    this.dragging.set(null);
    const t = this.p()?.tasks.find((x) => x.id === id);
    if (t && t.status !== col) this.move(t, col);
  }

  // ---------- status, milestones, risks ----------
  protected openStatus(): void {
    const p = this.p()!;
    this.statusForm = { status: p.status, health: p.health, budgetSpent: p.budgetSpent, targetDate: p.targetDate };
    this.dialog.set({ kind: 'status' });
  }

  protected async saveStatus(): Promise<void> {
    const f = this.statusForm;
    const spent = Number(f.budgetSpent);
    if (!(spent >= 0)) return this.toast.error('Budget spent cannot be negative.');
    if (await this.run(this.api.updateProject(this.projectId(), { status: f.status, health: f.health, budgetSpent: spent, targetDate: f.targetDate || '' }), 'Project updated')) {
      this.dialog.set(null);
    }
  }

  protected toggleMilestone(id: number): void {
    if (this.p()?.canEdit && !this.busy()) void this.run(this.api.toggleMilestone(this.projectId(), id));
  }

  protected async addMilestone(): Promise<void> {
    const name = this.msForm.name.trim();
    if (!name) return this.toast.error('Name the milestone.');
    if (await this.run(this.api.addMilestone(this.projectId(), name, this.msForm.due || ''), 'Milestone added')) {
      this.msForm = { name: '', due: '' };
      this.dialog.set(null);
    }
  }

  protected async addRisk(): Promise<void> {
    const text = this.riskForm.text.trim();
    if (!text) return this.toast.error('Describe the risk.');
    if (await this.run(this.api.addRisk(this.projectId(), text, this.riskForm.severity), 'Risk added')) {
      this.riskForm = { text: '', severity: 'Medium' };
      this.dialog.set(null);
    }
  }

  protected setRisk(id: number, status: 'open' | 'resolved'): void {
    void this.run(this.api.updateRisk(this.projectId(), id, status));
  }
}
