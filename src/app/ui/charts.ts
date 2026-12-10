/**
 * Small SVG charts with hover tooltips (data-tip, see TooltipComponent); no chart library.
 * Palette roles: series blue/orange/aqua, status good/warn/serious/crit, neutral and track (core/format.ts C).
 */
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { C } from '../core/format';

export interface ChartDatum {
  label: string;
  value: number;
  color?: string;
  /** Tooltip text: first line bold. */
  tip?: string;
  /** Shown instead of the value in legends and bar lists. */
  display?: string;
  /** Scale maximum for this row (horizontal bars). */
  max?: number;
}

const r1 = (n: number) => Math.round(n * 10) / 10;

function niceMax(v: number): number {
  if (v <= 0) return 4;
  if (v <= 5) return Math.ceil(v);
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

/** Tick count that divides the axis max into whole-number steps. */
function tickCount(max: number): number {
  if (max <= 5) return Math.max(1, max);
  for (const t of [4, 5, 3, 2]) if (Number.isInteger(max / t)) return t;
  return 4;
}

function arcPath(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M${r1(cx + r * Math.cos(a0))} ${r1(cy + r * Math.sin(a0))} A${r} ${r} 0 ${large} 1 ${r1(cx + r * Math.cos(a1))} ${r1(cy + r * Math.sin(a1))}`;
}

/** Donut with a centred value. With one non-zero segment it draws a full ring. */
@Component({
  selector: 'app-donut',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="ring" [style.width.px]="size()" [style.height.px]="size()">
      <svg class="chart" [attr.viewBox]="'0 0 ' + size() + ' ' + size()" [attr.width]="size()" [attr.height]="size()" role="img" [attr.aria-label]="aria()">
        @if (!segs().length) {
          <circle [attr.cx]="c()" [attr.cy]="c()" [attr.r]="r()" fill="none" [attr.stroke]="track" [attr.stroke-width]="thickness()" />
        } @else if (segs().length === 1) {
          <circle class="seg" [attr.data-tip]="segs()[0].tip" [attr.cx]="c()" [attr.cy]="c()" [attr.r]="r()" fill="none" [attr.stroke]="segs()[0].color" [attr.stroke-width]="thickness()" />
        } @else {
          @for (s of segs(); track $index) {
            <path class="seg" [attr.data-tip]="s.tip" [attr.d]="s.d" fill="none" [attr.stroke]="s.color" [attr.stroke-width]="thickness()" />
          }
        }
      </svg>
      <div class="val">
        <div [style.font-size.px]="size() > 140 ? 28 : size() > 90 ? 20 : 14">{{ top() }}</div>
        @if (bottom()) {
          <div class="muted" style="font-size: 12px; font-weight: 500">{{ bottom() }}</div>
        }
      </div>
    </div>
  `,
})
export class DonutComponent {
  readonly data = input.required<ChartDatum[]>();
  readonly size = input(170);
  readonly thickness = input(22);
  readonly top = input('');
  readonly bottom = input('');
  readonly unit = input('');
  protected readonly track = C.track;
  protected readonly c = computed(() => this.size() / 2);
  protected readonly r = computed(() => (this.size() - this.thickness()) / 2);
  protected readonly aria = computed(() => this.data().map((d) => `${d.label}: ${d.value}`).join(', '));
  protected readonly segs = computed(() => {
    const data = this.data();
    const total = data.reduce((s, d) => s + d.value, 0);
    if (!total) return [];
    const nonZero = data.filter((d) => d.value > 0);
    const gap = nonZero.length > 1 ? 0.035 : 0; // ~2px surface gap between segments
    let a = -Math.PI / 2;
    return nonZero.map((d) => {
      const span = (d.value / total) * Math.PI * 2;
      const seg = {
        d: arcPath(this.c(), this.c(), this.r(), a + gap / 2, a + span - gap / 2),
        color: d.color ?? C.s1,
        tip: d.tip ?? `${d.label}\n${d.value}${this.unit()} · ${Math.round((d.value / total) * 100)}%`,
      };
      a += span;
      return seg;
    });
  });
}

/** Score ring out of 10, or out of 100 for the reviewers' priority score (green / amber / red by score). */
@Component({
  selector: 'app-score-ring',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DonutComponent],
  template: `<app-donut [data]="data()" [size]="size()" [thickness]="9" [top]="score() == null ? '—' : fmt(score()!)" [bottom]="'/ ' + max()" />`,
})
export class ScoreRingComponent {
  /** Out of max, or null when not scored. */
  readonly score = input.required<number | null>();
  readonly size = input(92);
  /** 10 for criterion averages, 100 for the reviewers' priority score. */
  readonly max = input<10 | 100>(10);
  readonly label = input('Overall score');
  protected readonly fmt = (v: number) => (this.max() === 100 ? String(Math.round(v)) : v.toFixed(1));
  protected readonly data = computed(() => {
    const m = this.max();
    const v = this.score() ?? 0;
    const tenths = (v / m) * 10; // same colour thresholds on either scale
    const color = this.score() == null ? C.neutral : tenths >= 7.5 ? C.good : tenths >= 5.5 ? C.warn : C.crit;
    return [
      { label: this.label(), value: v, color, tip: `${this.label()}\n${this.fmt(v)} / ${m}` },
      { label: 'Remaining', value: Math.max(0, m - v), color: C.track, tip: `Remaining\n${this.fmt(Math.max(0, m - v))}` },
    ];
  });
}

@Component({
  selector: 'app-legend',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (d of data(); track d.label) {
      <div class="li">
        <span class="sw" [style.background]="d.color"></span><span>{{ d.label }}</span>
        @if (showValue()) {
          <span class="v">{{ d.display ?? d.value }}</span>
        }
      </div>
    }
  `,
  host: { class: 'legend', '[class.inline]': 'inline()' },
})
export class LegendComponent {
  readonly data = input.required<ChartDatum[]>();
  readonly inline = input(false);
  readonly showValue = input(true);
}

/** Vertical bars, one series. */
@Component({
  selector: 'app-bars',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg class="chart" [attr.viewBox]="'0 0 ' + width() + ' ' + height()" preserveAspectRatio="xMidYMid meet" role="img" [attr.aria-label]="aria()">
      <g class="grid">
        @for (t of geo().ticks; track $index) {
          <line [attr.x1]="pad.l" [attr.x2]="width() - pad.r" [attr.y1]="t.y" [attr.y2]="t.y" />
        }
      </g>
      <g class="axis">
        @for (t of geo().ticks; track $index) {
          <text [attr.x]="pad.l - 8" [attr.y]="t.y + 4" text-anchor="end">{{ t.v }}</text>
        }
      </g>
      @for (b of geo().bars; track $index) {
        <g class="barmark" [attr.data-tip]="b.tip">
          <rect [attr.x]="b.slotX" [attr.y]="pad.t" [attr.width]="b.slot" [attr.height]="geo().ih" fill="transparent" />
          @if (b.path) {
            <path [attr.d]="b.path" [attr.fill]="b.color" />
          }
          <text [attr.x]="b.cx" [attr.y]="b.y - 6" text-anchor="middle" font-size="12" font-weight="650" fill="#0f172a">{{ b.value }}</text>
          <text [attr.x]="b.cx" [attr.y]="height() - 10" text-anchor="middle" font-size="11.5" fill="#64748b">{{ b.label }}</text>
        </g>
      }
    </svg>
  `,
})
export class BarsComponent {
  readonly data = input.required<ChartDatum[]>();
  readonly height = input(220);
  readonly width = input(520);
  readonly color = input(C.s1);
  protected readonly pad = { l: 34, r: 8, t: 20, b: 30 };
  protected readonly aria = computed(() => this.data().map((d) => `${d.label}: ${d.value}`).join(', '));
  protected readonly geo = computed(() => {
    const data = this.data();
    const { l, r, t, b } = this.pad;
    const max = niceMax(Math.max(...data.map((d) => d.value), 1));
    const iw = this.width() - l - r;
    const ih = this.height() - t - b;
    const slot = iw / Math.max(1, data.length);
    const bw = Math.min(56, slot * 0.55);
    const n = tickCount(max);
    const ticks = Array.from({ length: n + 1 }, (_, i) => {
      const v = (max / n) * i;
      return { v: Math.round(v), y: r1(t + ih - (v / max) * ih) };
    });
    const bars = data.map((d, i) => {
      const h = (d.value / max) * ih;
      const x = l + slot * i + (slot - bw) / 2;
      const y = t + ih - h;
      const rr = Math.min(4, h / 2);
      const path =
        h > 0
          ? `M${r1(x)} ${r1(t + ih)} V${r1(y + rr)} Q${r1(x)} ${r1(y)} ${r1(x + rr)} ${r1(y)} H${r1(x + bw - rr)} Q${r1(x + bw)} ${r1(y)} ${r1(x + bw)} ${r1(y + rr)} V${r1(t + ih)} Z`
          : '';
      return { path, color: d.color ?? this.color(), tip: d.tip ?? `${d.label}\n${d.value}`, value: d.value, label: d.label, slotX: r1(l + slot * i), slot: r1(slot), cx: r1(x + bw / 2), y: r1(y) };
    });
    return { ticks, bars, ih };
  });
}

/** Line (with a soft area fill), one series, with a hover guide per point. */
@Component({
  selector: 'app-line',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg class="chart" [attr.viewBox]="'0 0 ' + width() + ' ' + height()" preserveAspectRatio="xMidYMid meet" role="img" [attr.aria-label]="aria()">
      <defs>
        <linearGradient [attr.id]="gid" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" [attr.stop-color]="color()" stop-opacity=".18" />
          <stop offset="1" [attr.stop-color]="color()" stop-opacity="0" />
        </linearGradient>
      </defs>
      <g class="grid">
        @for (t of geo().ticks; track $index) {
          <line [attr.x1]="pad.l" [attr.x2]="width() - pad.r" [attr.y1]="t.y" [attr.y2]="t.y" />
        }
      </g>
      <g class="axis">
        @for (t of geo().ticks; track $index) {
          <text [attr.x]="pad.l - 8" [attr.y]="t.y + 4" text-anchor="end">{{ t.v }}{{ suffix() }}</text>
        }
        @for (x of geo().xLabels; track $index) {
          <text [attr.x]="x.x" [attr.y]="height() - 8" text-anchor="middle">{{ x.label }}</text>
        }
      </g>
      @if (geo().area) {
        <path [attr.d]="geo().area" [attr.fill]="'url(#' + gid + ')'" />
      }
      <path [attr.d]="geo().d" fill="none" [attr.stroke]="color()" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
      @for (p of geo().pts; track $index) {
        <g class="hz" [attr.data-tip]="p.tip">
          <rect class="hit" [attr.x]="p.x - geo().band / 2" [attr.y]="pad.t" [attr.width]="geo().band" [attr.height]="geo().ih" />
          <line class="guide" [attr.x1]="p.x" [attr.x2]="p.x" [attr.y1]="pad.t" [attr.y2]="pad.t + geo().ih" />
          <circle class="pt" [attr.cx]="p.x" [attr.cy]="p.y" r="4" fill="#fff" [attr.stroke]="color()" stroke-width="2" />
        </g>
      }
      @if (geo().callout; as c) {
        <g pointer-events="none">
          <rect [attr.x]="c.x" [attr.y]="c.y" [attr.width]="c.w" height="24" rx="6" fill="#fff" stroke="#e4e9f2" />
          <text [attr.x]="c.x + c.w / 2" [attr.y]="c.y + 16" text-anchor="middle" font-size="12" font-weight="650" fill="#0f172a">{{ callout() }}</text>
        </g>
      }
    </svg>
  `,
})
export class LineComponent {
  readonly points = input.required<ChartDatum[]>();
  readonly height = input(220);
  readonly width = input(520);
  readonly color = input(C.s1);
  readonly yMax = input<number | undefined>(undefined);
  readonly suffix = input('');
  /** Label boxed above the last point. */
  readonly callout = input('');
  protected readonly pad = { l: 36, r: 14, t: 18, b: 28 };
  protected readonly gid = 'g' + Math.random().toString(36).slice(2, 8);
  protected readonly aria = computed(() => this.points().map((p) => `${p.label}: ${p.value}`).join(', '));
  protected readonly geo = computed(() => {
    const pts = this.points();
    const { l, r, t, b } = this.pad;
    const iw = this.width() - l - r;
    const ih = this.height() - t - b;
    const max = this.yMax() ?? niceMax(Math.max(...pts.map((p) => p.value), 1));
    const n = pts.length;
    const xAt = (i: number) => l + (n === 1 ? iw / 2 : (iw * i) / (n - 1));
    const yAt = (v: number) => t + ih - (v / max) * ih;
    const tc = tickCount(max);
    const ticks = Array.from({ length: tc + 1 }, (_, i) => {
      const v = (max / tc) * i;
      return { v: Math.round(v), y: r1(yAt(v)) };
    });
    const every = Math.ceil(n / 8);
    const xLabels = pts.map((p, i) => ({ label: p.label, x: r1(xAt(i)), show: i % every === 0 || i === n - 1 })).filter((x) => x.show);
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${r1(xAt(i))} ${r1(yAt(p.value))}`).join(' ');
    const area = n > 1 ? `${d} L${r1(xAt(n - 1))} ${t + ih} L${r1(xAt(0))} ${t + ih} Z` : '';
    const band = n > 1 ? iw / (n - 1) : iw;
    const points = pts.map((p, i) => ({ x: r1(xAt(i)), y: r1(yAt(p.value)), tip: p.tip ?? `${p.label}\n${p.value}${this.suffix()}` }));
    let callout: { x: number; y: number; w: number } | null = null;
    if (this.callout() && n) {
      const x = xAt(n - 1);
      const w = this.callout().length * 7.2 + 18;
      callout = { x: r1(Math.max(l, Math.min(x - w / 2, this.width() - r - w))), y: r1(Math.max(2, yAt(pts[n - 1].value) - 38)), w: r1(w) };
    }
    return { ticks, xLabels, d, area, band: r1(band), pts: points, ih, callout };
  });
}

/** Horizontal bar list (one row per item, label | bar | value). */
@Component({
  selector: 'app-hbars',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (r of rows(); track r.label) {
      <div class="hrow" [style.grid-template-columns]="labelWidth() + 'px 1fr 52px'" [attr.data-tip]="r.tip ?? r.label + '\n' + (r.display ?? r.value)">
        <span class="truncate">{{ r.label }}</span>
        <div class="bar"><span [style.width.%]="(r.value / (r.max ?? max())) * 100" [style.background]="r.color ?? color()"></span></div>
        <span class="right bold">{{ r.display ?? r.value }}</span>
      </div>
    }
  `,
  host: { class: 'col', style: 'gap: 9px' },
})
export class HBarsComponent {
  readonly rows = input.required<ChartDatum[]>();
  readonly color = input(C.s1);
  readonly labelWidth = input(130);
  protected readonly max = computed(() => Math.max(...this.rows().map((r) => r.max ?? r.value), 1));
}

export interface PairedRow {
  label: string;
  sub: string;
  planned: number;
  actual: number;
}

/** Planned vs actual, each row on its own scale (small multiples). */
@Component({
  selector: 'app-paired-rows',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (r of rows(); track $index) {
      <div>
        <div class="row between small"><span class="bold truncate">{{ r.label }}</span><span class="muted xs truncate">{{ r.sub }}</span></div>
        <div class="prow" style="margin-top: 5px" [attr.data-tip]="r.label + '\nPlanned: ' + r.planned">
          <span class="muted">Planned</span>
          <div class="bar thin"><span [style.width.%]="(r.planned / scale(r)) * 100" [style.background]="s1"></span></div>
          <span class="right">{{ r.planned }}</span>
        </div>
        <div class="prow" style="margin-top: 4px" [attr.data-tip]="r.label + '\nActual: ' + r.actual">
          <span class="muted">Actual</span>
          <div class="bar thin"><span [style.width.%]="(r.actual / scale(r)) * 100" [style.background]="s2"></span></div>
          <span class="right">{{ r.actual }}</span>
        </div>
      </div>
    }
  `,
  host: { class: 'col', style: 'gap: 14px' },
})
export class PairedRowsComponent {
  readonly rows = input.required<PairedRow[]>();
  protected readonly s1 = C.s1;
  protected readonly s2 = C.s2;
  protected scale(r: PairedRow): number {
    return Math.max(r.planned, r.actual, 1);
  }
}
