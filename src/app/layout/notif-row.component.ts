import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { IconComponent } from '../ui/ui';
import { ago } from '../core/date';
import type { AppNotification, NotificationKind } from '../core/models';

const KIND: Record<NotificationKind, [string, string]> = {
  idea: ['check_circle', 'tone-green'],
  project: ['rocket', 'tone-blue'],
  comment: ['message', 'tone-amber'],
  risk: ['alert', 'tone-red'],
  system: ['info', 'tone-violet'],
};

/** One notification (bell popover and the Notifications page). */
@Component({
  selector: 'app-notif-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    <div class="list-item notif-row" [class.unread]="!n().read" role="button" tabindex="0" (click)="open.emit(n())" (keydown.enter)="open.emit(n())">
      <span class="list-icon" [class]="look()[1]"><svg [icon]="look()[0]"></svg></span>
      <div class="grow small" [style.color]="n().read ? 'var(--text-2)' : null" [style.font-weight]="n().read ? null : 600">{{ n().text }}</div>
      <span class="xs muted nowrap">{{ when() }}</span>
      @if (!n().read) {
        <span class="unread-dot"></span>
      }
    </div>
  `,
})
export class NotifRowComponent {
  readonly n = input.required<AppNotification>();
  readonly open = output<AppNotification>();
  protected readonly look = computed(() => KIND[this.n().kind] ?? KIND.system);
  protected readonly when = computed(() => ago(this.n().at));
}
