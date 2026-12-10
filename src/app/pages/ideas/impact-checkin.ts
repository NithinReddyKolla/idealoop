import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { IdeaStore } from '../../core/idea-store.service';
import { ToastService } from '../../core/toast.service';
import type { Idea } from '../../core/models';
import { IconComponent } from '../../ui/ui';
import { inr } from './journey';

/** Rupees per hour saved; matches the backend's IMPACT_INR_PER_HOUR default (Rs 1.2 lakh per person-week / 40 h). */
export const INR_PER_HOUR = 3000;

function months(n: number): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const d = new Date();
  for (let k = 1; k <= n; k++) {
    const m = new Date(d.getFullYear(), d.getMonth() - k, 1);
    out.push([`${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}`, m.toLocaleString('en-US', { month: 'long', year: 'numeric' })]);
  }
  return out;
}

/** D10: the implementation owner (or a reviewer) reports one month's figures, one number per metric. */
@Component({
  selector: 'app-impact-checkin',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, IconComponent],
  template: `
    @if (idea().implementation; as impl) {
      <div class="card-head"><h3 class="row gap-6"><svg icon="trophy"></svg> Impact check-in</h3>
        @if (impl.impact; as im) { <span class="xs muted">{{ inr(im.totalInr) }} saved so far</span> }
      </div>
      <div class="field">
        <label for="ci-month">Month</label>
        <select class="select" id="ci-month" [ngModel]="period()" (ngModelChange)="period.set($event)">
          @for (m of monthList; track m[0]) { <option [value]="m[0]">{{ m[1] }}</option> }
        </select>
      </div>
      @for (m of impl.metrics; track m.id) {
        <div class="field">
          <label [attr.for]="'ci-' + m.id">{{ m.name }} <span class="muted small">(planned {{ m.planned }})</span></label>
          <input class="input" type="number" min="0" step="0.5" [id]="'ci-' + m.id" [ngModel]="values()[m.id] ?? null" (ngModelChange)="setValue(m.id, $event)" />
        </div>
      }
      <div class="field">
        <label for="ci-note">Note <span class="muted small">(optional)</span></label>
        <input class="input" id="ci-note" maxlength="500" placeholder="e.g. Rolled out to two more squads" [ngModel]="note()" (ngModelChange)="note.set($event)" />
      </div>
      @if (worth()) { <div class="xs muted mb-8">≈ {{ inr(worth()) }} at ₹{{ rate.toLocaleString('en-IN') }} an hour</div> }
      <button type="button" class="btn primary sm" [disabled]="busy() || !filled()" (click)="save()"><svg icon="check"></svg> Save {{ label() }}</button>
      @if (history().length) {
        <div class="section-title mt-16">Reported</div>
        @for (h of history(); track h.period) {
          <div class="row between small mb-4"><span>{{ h.label }}</span><span class="muted">{{ h.text }}</span></div>
        }
      }
    }
  `,
})
export class ImpactCheckinComponent {
  readonly idea = input.required<Idea>();
  private readonly store = inject(IdeaStore);
  private readonly toast = inject(ToastService);
  protected readonly inr = inr;
  protected readonly rate = INR_PER_HOUR;
  protected readonly monthList = months(6);
  protected readonly period = signal(this.monthList[0][0]);
  protected readonly values = signal<Record<number, number | null>>({});
  protected readonly note = signal('');
  protected readonly busy = signal(false);

  protected readonly label = computed(() => this.monthList.find((m) => m[0] === this.period())?.[1] ?? this.period());
  protected readonly filled = computed(() => Object.values(this.values()).some((v) => v !== null && v !== undefined && `${v}` !== ''));
  /** Money for the hours entered (only hour metrics are converted). */
  protected readonly worth = computed(() => {
    const impl = this.idea().implementation;
    return (impl?.metrics ?? []).filter((m) => (m.unit ?? '').startsWith('hour')).reduce((s, m) => s + (Number(this.values()[m.id]) || 0), 0) * INR_PER_HOUR;
  });
  protected readonly history = computed(() => {
    const impl = this.idea().implementation;
    if (!impl?.readings?.length) return [];
    const byPeriod = new Map<string, string[]>();
    for (const r of impl.readings) {
      const m = impl.metrics.find((x) => x.id === r.metricId);
      byPeriod.set(r.period, [...(byPeriod.get(r.period) ?? []), `${r.value} ${m?.unit ?? ''}`.trim()]);
    }
    return [...byPeriod.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([period, parts]) => ({
      period,
      label: new Date(+period.slice(0, 4), +period.slice(5) - 1, 1).toLocaleString('en-US', { month: 'short', year: 'numeric' }),
      text: parts.join(' · '),
    }));
  });

  constructor() {
    // Show what was already reported for the chosen month, so saving again corrects it.
    effect(() => {
      const p = this.period();
      const impl = this.idea().implementation;
      untracked(() => {
        const v: Record<number, number | null> = {};
        for (const r of impl?.readings ?? []) if (r.period === p) v[r.metricId] = r.value;
        this.values.set(v);
      });
    });
  }

  protected setValue(id: number, v: number | null): void {
    this.values.update((all) => ({ ...all, [id]: v }));
  }

  protected async save(): Promise<void> {
    const values = Object.entries(this.values())
      .filter(([, v]) => v !== null && v !== undefined && `${v}` !== '')
      .map(([id, v]) => ({ metricId: Number(id), value: Number(v) }));
    this.busy.set(true);
    const ok = await this.store.reportImpact(this.idea().id, { period: this.period(), values, note: this.note().trim() });
    this.busy.set(false);
    if (ok) this.toast.show(`Impact saved for ${this.label()}.`);
  }
}
