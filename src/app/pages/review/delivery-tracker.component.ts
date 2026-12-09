import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { IdeaStore } from '../../core/idea-store.service';
import { ToastService } from '../../core/toast.service';
import { formatDate, isPast } from '../../core/date';
import { IMPACT_PERIODS, IMPL_STATUSES, type ImpactPeriod, type Idea, type ImplStatus } from '../../core/models';
import { IconComponent } from '../../ui/ui';

/** Approved ideas: delivery form and milestones (left), planned vs realised impact (right); one Save button. */
@Component({
  selector: 'app-delivery-tracker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, IconComponent],
  template: `
    <div class="grid g-2 mt-20">
      <div class="card">
        <div class="card-head"><h3>Delivery tracker</h3><b class="small">{{ progress() }}% complete</b></div>
        <div class="bar green"><span [style.width.%]="progress()"></span></div>
        <div class="form-grid mt-16">
          <div class="field"><label for="d-owner">Owner</label><input class="input" id="d-owner" maxlength="100" [ngModel]="owner()" (ngModelChange)="owner.set($event)" /></div>
          <div class="field">
            <label for="d-status">Execution status</label>
            <select class="select" id="d-status" [ngModel]="status()" (ngModelChange)="status.set($event)">
              @for (s of statuses; track s) {
                <option [value]="s">{{ s }}</option>
              }
            </select>
          </div>
          <div class="field"><label for="d-res">Resources (people)</label><input class="input" id="d-res" type="number" min="1" max="50" [ngModel]="resources()" (ngModelChange)="resources.set($event)" /></div>
          <div class="field"><label for="d-dur">Duration</label><input class="input" id="d-dur" maxlength="30" [ngModel]="duration()" (ngModelChange)="duration.set($event)" /></div>
        </div>
        <div class="section-title mt-16">Milestones</div>
        <div class="col gap-6">
          @for (m of impl().milestones; track m.id; let k = $index) {
            <label class="row small" style="gap: 8px; cursor: pointer">
              <input type="checkbox" [checked]="done()[k]" (change)="tick(k, $any($event.target).checked)" />
              <span class="grow">{{ m.name }}</span>
              @if (!done()[k] && isPast(m.due)) {
                <span class="pill pr-High">Overdue</span>
              }
              <span class="xs muted">{{ formatDate(m.due) }}</span>
            </label>
          }
        </div>
        <button type="button" class="btn primary mt-16" [disabled]="busy()" (click)="save()"><svg icon="check"></svg> Save delivery update</button>
      </div>

      <div class="card">
        <div class="card-head">
          <h3>Planned vs realised impact</h3>
          <select class="select" style="width: 150px" aria-label="Period" [ngModel]="period()" (ngModelChange)="period.set($event)">
            @for (p of periods; track p) {
              <option [value]="p">{{ p }}</option>
            }
          </select>
        </div>
        <table class="table">
          <thead><tr><th>Metric</th><th>Planned</th><th>Actual</th><th>Attainment</th></tr></thead>
          <tbody>
            @for (m of metrics(); track m.id; let k = $index) {
              @let att = m.planned ? round((100 * m.actual) / m.planned) : 0;
              <tr>
                <td class="small bold">{{ m.name }}</td>
                <td><input class="input" style="height: 32px; width: 90px" type="number" min="0" step="any" [attr.aria-label]="m.name + ' planned'" [ngModel]="m.planned" (ngModelChange)="setMetric(k, 'planned', $event)" /></td>
                <td><input class="input" style="height: 32px; width: 90px" type="number" min="0" step="any" [attr.aria-label]="m.name + ' actual'" [ngModel]="m.actual" (ngModelChange)="setMetric(k, 'actual', $event)" /></td>
                <td style="min-width: 120px">
                  <div class="row gap-6">
                    <div class="bar thin grow"><span [style.width.%]="min(100, att)" [style.background]="att >= 100 ? 'var(--good)' : 'var(--series-1)'"></span></div>
                    <span class="xs bold">{{ att }}%</span>
                  </div>
                </td>
              </tr>
            }
          </tbody>
        </table>
        <div class="xs muted mt-8">Attainment = actual ÷ planned. For "lower is better" metrics, read the values directly.</div>
      </div>
    </div>
  `,
})
export class DeliveryTrackerComponent {
  readonly idea = input.required<Idea>();
  private readonly store = inject(IdeaStore);
  private readonly toast = inject(ToastService);

  protected readonly statuses = IMPL_STATUSES;
  protected readonly periods = IMPACT_PERIODS;
  protected readonly formatDate = formatDate;
  protected readonly isPast = isPast;
  protected readonly round = Math.round;
  protected readonly min = Math.min;
  protected readonly impl = computed(() => this.idea().implementation!);

  protected readonly owner = signal('');
  protected readonly status = signal<ImplStatus>('Not started');
  protected readonly resources = signal(2);
  protected readonly duration = signal('');
  protected readonly done = signal<boolean[]>([]);
  protected readonly period = signal<ImpactPeriod>('Demo month');
  protected readonly metrics = signal<Array<{ id: number; name: string; planned: number; actual: number }>>([]);
  protected readonly busy = signal(false);
  protected readonly progress = computed(() => {
    const d = this.done();
    return d.length ? Math.round((d.filter(Boolean).length / d.length) * 100) : 0;
  });

  constructor() {
    // Show the stored values whenever a save comes back.
    effect(() => {
      const impl = this.impl();
      untracked(() => {
        this.owner.set(impl.owner);
        this.status.set(impl.status);
        this.resources.set(impl.resources);
        this.duration.set(impl.duration);
        this.done.set(impl.milestones.map((m) => m.done));
        this.period.set((impl.period as ImpactPeriod) || 'Demo month');
        this.metrics.set(impl.metrics.map((m) => ({ ...m })));
      });
    });
  }

  protected tick(k: number, value: boolean): void {
    this.done.update((d) => d.map((x, i) => (i === k ? value : x)));
  }

  protected setMetric(k: number, field: 'planned' | 'actual', value: number): void {
    this.metrics.update((list) => list.map((m, i) => (i === k ? { ...m, [field]: Number(value) || 0 } : m)));
  }

  protected async save(): Promise<void> {
    const resources = Math.round(Number(this.resources()));
    if (!(resources >= 1 && resources <= 50)) return this.toast.error('Resources must be between 1 and 50 people.');
    if (this.metrics().some((m) => m.planned < 0 || m.actual < 0)) return this.toast.error('Metric values cannot be negative.');
    const id = this.idea().id;
    this.busy.set(true);
    const ok =
      (await this.store.saveDelivery(id, {
        owner: this.owner().trim(),
        status: this.status(),
        resources,
        duration: this.duration().trim() || '6 weeks',
        milestones: this.impl().milestones.map((m, k) => ({ id: m.id, done: this.done()[k] })),
      })) &&
      (await this.store.saveMetrics(id, {
        period: this.period(),
        metrics: this.metrics().map((m) => ({ id: m.id, planned: m.planned, actual: m.actual })),
      }));
    this.busy.set(false);
    if (ok) this.toast.show('Delivery update saved');
  }
}
