/** Small building blocks shared by every page: icons, avatars, pills, empty states, modals and confirm dialogs. */
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injectable,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { ICONS } from './icon-paths';
import { AuthService } from '../core/auth.service';
import { avatarColor, initials } from '../core/format';
import { statusLabel } from '../core/models';

/** `<svg icon="bulb" class="sm">`: a line icon from the constant set in icon-paths.ts. */
@Component({
  selector: 'svg[icon]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '',
  host: { class: 'icon', '[attr.viewBox]': '"0 0 24 24"', 'aria-hidden': 'true', '[innerHTML]': 'markup()' },
})
export class IconComponent {
  readonly icon = input.required<string>();
  private readonly sanitizer = inject(DomSanitizer);
  // Safe: the markup comes only from the constant ICONS map, never from user input.
  protected readonly markup = computed(() => this.sanitizer.bypassSecurityTrustHtml(ICONS[this.icon()] ?? ICONS['info']));
}

/** `<span [avatar]="name" class="sm">`: initials on a colour picked from the name. */
@Component({
  selector: 'span[avatar]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '{{ text() }}',
  host: { class: 'avatar', '[style.background]': 'color()', '[attr.title]': 'avatar()' },
})
export class AvatarComponent {
  readonly avatar = input.required<string>();
  protected readonly text = computed(() => initials(this.avatar()));
  protected readonly color = computed(() => avatarColor(this.avatar()));
}

export type PillKind = 'status' | 'project' | 'health' | 'priority';
const PILL_PREFIX: Record<PillKind, string> = { status: 's', project: 'p', health: 'h', priority: 'pr' };
const PILL_ICON: Record<string, string> = {
  Draft: 'edit',
  Submitted: 'send',
  'Under Review': 'clock',
  'Needs Revision': 'refresh',
  Approved: 'check_circle',
  Rejected: 'x_circle',
  Parked: 'pause',
  'On Track': 'check_circle',
  'At Risk': 'alert',
  Delayed: 'clock',
};

/** `<span pill="status" [value]="idea.status">`: coloured label for an idea status, project status, health or priority. */
@Component({
  selector: 'span[pill]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `@if (ic(); as i) {<svg [icon]="i"></svg>}{{ label() }}`,
  host: { '[class]': 'cls()' },
})
export class PillComponent {
  readonly pill = input.required<PillKind>();
  readonly value = input.required<string>();
  protected readonly cls = computed(() => `pill ${PILL_PREFIX[this.pill()]}-${this.value().replace(/\s/g, '')}`);
  protected readonly ic = computed(() => (this.pill() === 'status' || this.pill() === 'health' ? PILL_ICON[this.value()] : undefined));
  private readonly auth = inject(AuthService);
  /** D4: submitters see friendly status names ("With committee"); the colour still follows the real status. */
  protected readonly label = computed(() => (this.pill() === 'status' ? statusLabel(this.value(), this.auth.isReviewer()) : this.value()));
}

/** Centered icon and message for empty lists. Extra content (a button) can be projected. */
@Component({
  selector: 'app-empty',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `<svg [icon]="icon()"></svg><div>{{ text() }}</div><ng-content />`,
  host: { class: 'empty' },
})
export class EmptyComponent {
  readonly icon = input('info');
  readonly text = input.required<string>();
}

/** Spinner shown while a page loads. */
@Component({
  selector: 'app-loading',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<span class="spinner"></span>',
  host: { class: 'loading', role: 'status', 'aria-label': 'Loading' },
})
export class LoadingComponent {}

/**
 * Modal dialog (or a drawer from the right). Content goes in the body; put buttons in an element with the
 * `footer` attribute. Closes on Escape, the × button, or a click on the backdrop.
 */
@Component({
  selector: 'app-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    <div class="overlay" [class.drawer]="drawer()" (mousedown)="backdrop($event)">
      <div class="modal" [class.wide]="wide()" role="dialog" aria-modal="true" [attr.aria-label]="title()">
        <header>
          <h3>{{ title() }}</h3>
          <button type="button" class="x-btn" aria-label="Close" (click)="closed.emit()"><svg icon="x"></svg></button>
        </header>
        <div class="body"><ng-content /></div>
        <footer><ng-content select="[footer]" /></footer>
      </div>
    </div>
  `,
  host: { '(document:keydown.escape)': 'closed.emit()' },
})
export class ModalComponent {
  readonly title = input.required<string>();
  readonly wide = input(false);
  readonly drawer = input(false);
  readonly closed = output<void>();

  constructor() {
    const el = inject(ElementRef<HTMLElement>);
    afterNextRender(() => (el.nativeElement.querySelector('.body input, .body textarea, .body select') as HTMLElement | null)?.focus());
  }

  protected backdrop(e: MouseEvent): void {
    if (e.target === e.currentTarget) this.closed.emit();
  }
}

interface ConfirmRequest {
  title: string;
  text: string;
  ok: string;
  danger: boolean;
  resolve: (ok: boolean) => void;
}

/** `await confirm.ask(...)`: a yes/no dialog. The shell renders it (ConfirmHostComponent). */
@Injectable({ providedIn: 'root' })
export class ConfirmService {
  readonly request = signal<ConfirmRequest | null>(null);

  ask(title: string, text: string, ok = 'Confirm', danger = false): Promise<boolean> {
    this.request()?.resolve(false);
    return new Promise((resolve) => this.request.set({ title, text, ok, danger, resolve }));
  }

  answer(ok: boolean): void {
    const r = this.request();
    this.request.set(null);
    r?.resolve(ok);
  }
}

@Component({
  selector: 'app-confirm-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent],
  template: `
    @if (confirm.request(); as r) {
      <app-modal [title]="r.title" (closed)="confirm.answer(false)">
        <p class="muted" style="margin: 0">{{ r.text }}</p>
        <div footer>
          <button type="button" class="btn" (click)="confirm.answer(false)">Cancel</button>
          <button type="button" class="btn" [class.primary]="!r.danger" [class.danger]="r.danger" [class.solid]="r.danger" (click)="confirm.answer(true)">
            {{ r.ok }}
          </button>
        </div>
      </app-modal>
    }
  `,
})
export class ConfirmHostComponent {
  protected readonly confirm = inject(ConfirmService);
}

/**
 * One tooltip for the whole app: hovering any element with a data-tip attribute shows its text.
 * The first line is bold; the text is rendered as text, never as HTML.
 */
@Component({
  selector: 'app-tooltip',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (lines().length) {
      <div class="tooltip" [style.left.px]="x()" [style.top.px]="y()">
        @for (l of lines(); track $index) {
          @if ($first) {
            <b>{{ l }}</b>
          } @else {
            <br />{{ l }}
          }
        }
      </div>
    }
  `,
  host: {
    '(document:mouseover)': 'over($event)',
    '(document:mousemove)': 'move($event)',
    '(document:scroll)': 'lines.set([])',
  },
})
export class TooltipComponent {
  protected readonly lines = signal<string[]>([]);
  protected readonly x = signal(0);
  protected readonly y = signal(0);
  private readonly el = inject(ElementRef<HTMLElement>);

  protected over(e: MouseEvent): void {
    const t = (e.target as Element | null)?.closest?.('[data-tip]');
    const tip = t?.getAttribute('data-tip') ?? '';
    this.lines.set(tip ? tip.split('\n') : []);
  }

  protected move(e: MouseEvent): void {
    if (!this.lines().length) return;
    const box = (this.el.nativeElement.firstElementChild as HTMLElement | null) ?? null;
    const w = box?.offsetWidth ?? 160;
    const h = box?.offsetHeight ?? 40;
    let x = e.clientX + 14;
    let y = e.clientY - h - 10;
    if (x + w > innerWidth - 8) x = e.clientX - w - 14;
    if (y < 8) y = e.clientY + 18;
    this.x.set(x);
    this.y.set(y);
  }
}

export const UI = [IconComponent, AvatarComponent, PillComponent, EmptyComponent, LoadingComponent, ModalComponent] as const;
