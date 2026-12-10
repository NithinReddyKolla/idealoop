import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { parseDate } from '../../core/date';
import type { Idea } from '../../core/models';
import { IconComponent } from '../../ui/ui';

/** What the AI review is doing for this idea, as far as the page knows. */
export type AiState = 'running' | 'needs_answers' | 'done' | null;

const STEPS = ['Submitted', 'AI feedback', 'With committee', 'Decision', 'In delivery', 'Impact'] as const;

export interface Journey {
  /** Index of the current step; steps before it are done. -1 for a draft. */
  current: number;
  /** A closed idea (not taken forward, on hold) stops at Decision. */
  stopped: boolean;
  waitingOn: 'you' | 'AI' | 'committee' | 'delivery team' | null;
  days: number;
  /** "2/4 milestones · ₹1.2 lakh saved in Nov 2026" once in delivery. */
  delivery: string;
}

export const inr = (n: number) =>
  n >= 100000 ? `₹${(n / 100000).toFixed(1).replace(/\.0$/, '')} lakh` : `₹${Math.round(n).toLocaleString('en-IN')}`;

const monthName = (period: string) => {
  const d = parseDate(`${period}-01`);
  return d ? d.toLocaleString('en-US', { month: 'short', year: 'numeric' }) : period;
};

/** D5: where an idea is and who it is waiting on. N counts calendar days from the last stage change. */
export function journeyOf(idea: Idea, ai: AiState): Journey {
  const since = parseDate(idea.stageSince || idea.submittedAt);
  const days = since ? Math.max(0, Math.floor((Date.now() - since.getTime()) / 86_400_000)) : 0;
  const impl = idea.implementation;
  const done = impl?.milestones.filter((m) => m.done).length ?? 0;
  const delivery = impl
    ? `${done}/${impl.milestones.length} milestones` + (impl.impact ? ` · ${inr(impl.impact.inr)} saved in ${monthName(impl.impact.period)}` : '')
    : '';
  const base = { stopped: false, days, delivery };
  switch (idea.status) {
    case 'Draft':
      return { ...base, current: -1, waitingOn: 'you' };
    case 'Submitted':
    case 'Under Review':
      if (ai === 'running') return { ...base, current: 1, waitingOn: 'AI' };
      if (ai === 'needs_answers') return { ...base, current: 1, waitingOn: 'you' };
      return { ...base, current: 2, waitingOn: 'committee' };
    case 'Needs Revision':
      return { ...base, current: 3, waitingOn: 'you' };
    case 'Approved':
      return { ...base, current: impl?.impact ? 5 : 4, waitingOn: impl?.status === 'Completed' ? null : 'delivery team' };
    default: // Rejected, Parked
      return { ...base, current: 3, stopped: true, waitingOn: null };
  }
}

/** D5: the journey bar, on the author's idea page and (compact) in the My ideas list. */
@Component({
  selector: 'app-journey',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    <ol class="journey" [class.compact]="compact()" aria-label="Where this idea is">
      @for (s of steps; track s; let n = $index) {
        <li [class.done]="n < j().current || (n === j().current && n === steps.length - 1)" [class.now]="n === j().current && n < steps.length - 1"
            [class.stop]="j().stopped && n === j().current" [attr.aria-current]="n === j().current ? 'step' : null">
          <span class="dot">@if (n < j().current) {<svg icon="check" class="sm"></svg>}</span>
          @if (!compact()) { <span class="label">{{ s }}</span> }
        </li>
      }
    </ol>
    <div class="journey-line" [class.xs]="compact()" [class.small]="!compact()">
      @if (compact()) { <b>{{ stepLabel() }}</b> · }
      @if (j().waitingOn; as w) {
        Waiting on: <b>{{ w }}</b>{{ j().days ? ' · ' + j().days + (j().days === 1 ? ' day' : ' days') : '' }}
      } @else if (j().stopped) {
        Closed
      } @else {
        Delivered
      }
      @if (j().delivery) { <span class="muted"> · {{ j().delivery }}</span> }
    </div>
  `,
})
export class JourneyComponent {
  readonly idea = input.required<Idea>();
  readonly ai = input<AiState>(null);
  readonly compact = input(false);
  protected readonly steps = STEPS;
  protected readonly j = computed(() => journeyOf(this.idea(), this.ai()));
  protected readonly stepLabel = computed(() => (this.j().current < 0 ? 'Draft' : STEPS[this.j().current]));
}
