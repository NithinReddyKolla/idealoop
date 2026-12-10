import { ChangeDetectionStrategy, Component, computed, inject, output, signal, type OnInit, type WritableSignal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { IdeaStore } from '../../core/idea-store.service';
import { ToastService } from '../../core/toast.service';
import { addDays, today } from '../../core/date';
import {
  DEPARTMENTS,
  PROJECT_ROLES,
  PROJECT_STATUS_OPTIONS,
  type ProjectRole,
  type ProjectStatus,
  type RoleAllocation,
} from '../../core/models';
import { AvatarComponent, IconComponent, ModalComponent } from '../../ui/ui';
import { AiService, scoreValue } from '../../core/ai.service';

const ROLE_DEFAULTS: Record<ProjectRole, RoleAllocation> = {
  PMO: { count: 1, hours: 30 },
  Devs: { count: 2, hours: 160 },
  QAs: { count: 1, hours: 60 },
  DevOps: { count: 1, hours: 40 },
  'AI Engineers': { count: 1, hours: 80 },
};

/** Drawer to turn one or more ideas into a project (reviewers). */
@Component({
  selector: 'app-create-project',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, ModalComponent, IconComponent, AvatarComponent],
  template: `
    <app-modal title="Create project" [drawer]="true" (closed)="closed.emit()">
      <form class="col gap-16" (ngSubmit)="create()">
        <div class="field">
          <label id="p-ideas-label">Approved ideas <span class="req">*</span></label>
          <div class="multi" (click)="$event.stopPropagation()">
            <button type="button" class="select multi-trigger" aria-haspopup="listbox" aria-labelledby="p-ideas-label"
                    [attr.aria-expanded]="ideasOpen()" (click)="ideasOpen.set(!ideasOpen())">
              <span class="grow truncate" [class.muted]="!ideaIds().length">{{ ideasSummary() }}</span>
              <svg icon="chevron_down" class="sm"></svg>
            </button>
            @if (ideasOpen()) {
              <div class="multi-panel check-list" role="listbox" aria-multiselectable="true">
                @for (i of eligible(); track i.id) {
                  <label>
                    <input type="checkbox" [checked]="ideaIds().includes(i.id)" (change)="toggle(ideaIds, i.id)" />
                    <span class="grow"><b>{{ i.id }}</b> · {{ i.title }}</span>
                  </label>
                } @empty {
                  <span class="small muted">No approved ideas yet. An idea can become a project once the committee approves it.</span>
                }
              </div>
            }
          </div>
          @if (ideaIds().length) {
            <div class="row wrap gap-6 mt-8">
              @for (id of ideaIds(); track id) {
                <span class="tag">{{ id }} <button type="button" class="chip-x" [attr.aria-label]="'Remove ' + id" (click)="toggle(ideaIds, id)">×</button></span>
              }
            </div>
          }
        </div>
        <div class="field">
          <label for="p-name">Project name <span class="req">*</span></label>
          <input class="input" id="p-name" name="name" maxlength="200" placeholder="e.g. Smart Test Planner" [ngModel]="name()" (ngModelChange)="name.set($event)" />
        </div>
        <div class="field">
          <label for="p-desc">Description</label>
          <textarea class="textarea" id="p-desc" name="description" rows="2" maxlength="2000" placeholder="What will this project deliver?" [ngModel]="description()" (ngModelChange)="description.set($event)"></textarea>
        </div>
        <div class="form-grid">
          <div class="field">
            <label for="p-owner">Owner <span class="req">*</span></label>
            <select class="select" id="p-owner" name="owner" [ngModel]="owner()" (ngModelChange)="owner.set($event)">
              @for (p of peopleNames(); track p) {
                <option [value]="p">{{ p }}</option>
              }
            </select>
          </div>
          <div class="field">
            <label for="p-dept">Department</label>
            <select class="select" id="p-dept" name="department" [ngModel]="department()" (ngModelChange)="department.set($event)">
              @for (d of departments; track d) {
                <option [value]="d">{{ d }}</option>
              }
            </select>
          </div>
          <div class="field"><label for="p-start">Start date</label><input class="input" id="p-start" type="date" name="start" [ngModel]="startDate()" (ngModelChange)="startDate.set($event)" /></div>
          <div class="field"><label for="p-target">Target date</label><input class="input" id="p-target" type="date" name="target" [ngModel]="targetDate()" (ngModelChange)="targetDate.set($event)" /></div>
          <div class="field">
            <label for="p-status">Status</label>
            <select class="select" id="p-status" name="status" [ngModel]="status()" (ngModelChange)="status.set($event)">
              @for (s of statuses; track s) {
                <option [value]="s">{{ s }}</option>
              }
            </select>
          </div>
          <div class="field"><label for="p-dur">Duration</label><input class="input" id="p-dur" name="duration" maxlength="30" [ngModel]="duration()" (ngModelChange)="duration.set($event)" /></div>
        </div>
        <div class="field">
          <label>Team members</label>
          <div class="check-list" style="max-height: 140px">
            @for (p of peopleNames(); track p) {
              <label><input type="checkbox" [checked]="team().includes(p)" (change)="toggle(team, p)" /><span [avatar]="p" class="sm"></span><span>{{ p }}</span></label>
            }
          </div>
        </div>
        <div>
          <div class="label mb-8">Team allocation & planned hours</div>
          <table class="table">
            <thead><tr><th>Role</th><th>People</th><th>Hours</th></tr></thead>
            <tbody>
              @for (r of roleNames; track r) {
                <tr>
                  <td class="small bold">{{ r }}</td>
                  <td><input class="input" style="height: 32px" type="number" min="0" max="50" [attr.aria-label]="r + ' people'" [ngModel]="roles()[r].count" (ngModelChange)="setRole(r, 'count', $event)" [ngModelOptions]="{ standalone: true }" /></td>
                  <td><input class="input" style="height: 32px" type="number" min="0" step="10" [attr.aria-label]="r + ' hours'" [ngModel]="roles()[r].hours" (ngModelChange)="setRole(r, 'hours', $event)" [ngModelOptions]="{ standalone: true }" /></td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      </form>
      <div footer>
        <button type="button" class="btn" (click)="closed.emit()">Cancel</button>
        <button type="button" class="btn primary" [disabled]="busy()" (click)="create()"><svg icon="rocket"></svg> Create project</button>
      </div>
    </app-modal>
  `,
  host: { '(document:click)': 'ideasOpen.set(false)' },
})
export class CreateProjectComponent implements OnInit {
  readonly closed = output<void>();

  private readonly store = inject(IdeaStore);
  private readonly auth = inject(AuthService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly ai = inject(AiService);

  protected readonly departments = DEPARTMENTS;
  protected readonly statuses = PROJECT_STATUS_OPTIONS;
  protected readonly roleNames = PROJECT_ROLES;

  /** Only ideas the committee approved can become a project; highest AI priority first (R2). */
  protected readonly eligible = computed(() => {
    const s = this.ai.scores();
    return this.store.shared().filter((i) => i.status === 'Approved').sort((a, b) => scoreValue(s[b.id]) - scoreValue(s[a.id]));
  });
  protected readonly ideasOpen = signal(false);
  protected readonly ideasSummary = computed(() => {
    const ids = this.ideaIds();
    if (!ids.length) return 'Select approved ideas';
    if (ids.length === 1) return `${ids[0]} · ${this.store.byId(ids[0])?.title ?? ''}`;
    return `${ids.length} ideas selected`;
  });

  constructor() {
    void this.ai.loadScores();
  }
  protected readonly peopleNames = computed(() => {
    const names = this.store.people().map((p) => p.name);
    const me = this.auth.user()?.name ?? '';
    return names.includes(me) || !me ? names : [me, ...names];
  });

  protected readonly ideaIds = signal<string[]>([]);
  protected readonly name = signal('');
  protected readonly description = signal('');
  protected readonly owner = signal('');
  protected readonly department = signal(DEPARTMENTS[0]);
  protected readonly startDate = signal(today());
  protected readonly targetDate = signal(addDays(today(), 56));
  protected readonly status = signal<ProjectStatus>('Planning');
  protected readonly duration = signal('8 weeks');
  protected readonly team = signal<string[]>([]);
  protected readonly roles = signal<Record<ProjectRole, RoleAllocation>>(structuredClone(ROLE_DEFAULTS));
  protected readonly busy = signal(false);

  ngOnInit(): void {
    this.owner.set(this.auth.user()?.name ?? '');
    void this.store.loadPeople();
  }

  protected toggle(list: WritableSignal<string[]>, value: string): void {
    list.update((l) => (l.includes(value) ? l.filter((x) => x !== value) : [...l, value]));
  }

  protected setRole(r: ProjectRole, field: 'count' | 'hours', value: number): void {
    this.roles.update((all) => ({ ...all, [r]: { ...all[r], [field]: Math.max(0, Math.round(Number(value) || 0)) } }));
  }

  protected async create(): Promise<void> {
    if (!this.name().trim() || !this.ideaIds().length) return this.toast.error('Add a project name and select at least one idea.');
    if (!this.owner()) return this.toast.error('Pick an owner.');
    this.busy.set(true);
    const p = await this.store.createProject({
      name: this.name().trim(),
      ideaIds: this.ideaIds(),
      description: this.description().trim(),
      owner: this.owner(),
      department: this.department(),
      status: this.status(),
      duration: this.duration().trim() || '8 weeks',
      startDate: this.startDate() || '',
      targetDate: this.targetDate() || '',
      team: this.team(),
      roles: this.roles(),
      // Budget, success metrics and ROI are not collected for now.
      costing: { laborCost: 0, infraCost: 0, toolingCost: 0, contingencyCost: 0 },
      successMetrics: '',
      expectedRoi: '',
    });
    this.busy.set(false);
    if (!p) return;
    this.toast.show('Project created');
    this.closed.emit();
    this.router.navigate(['/projects', p.id]);
  }
}
