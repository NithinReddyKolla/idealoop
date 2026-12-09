import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { NotificationService } from '../../core/notifications.service';
import { ToastService } from '../../core/toast.service';
import type { AppNotification, NotificationKind } from '../../core/models';
import { EmptyComponent, IconComponent, LoadingComponent } from '../../ui/ui';
import { NotifRowComponent } from '../../layout/notif-row.component';

type TabKey = 'all' | 'ideas' | 'projects' | 'system';
const TABS: Array<[TabKey, string, NotificationKind[] | null]> = [
  ['all', 'All', null],
  ['ideas', 'Ideas', ['idea', 'comment']],
  ['projects', 'Projects', ['project', 'risk']],
  ['system', 'System', ['system']],
];

@Component({
  selector: 'app-notifications',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent, EmptyComponent, LoadingComponent, NotifRowComponent],
  template: `
    <div class="page-head">
      <div class="row" style="gap: 14px">
        <span class="title-icon"><svg icon="bell" class="lg"></svg></span>
        <div><h1>Notifications</h1><div class="sub">Updates on your ideas, reviews and projects.</div></div>
      </div>
      <button type="button" class="btn" [disabled]="!notes.unread()" (click)="readAll()"><svg icon="check"></svg> Mark all as read</button>
    </div>
    <div class="card flush">
      <div class="tabs" style="padding: 0 16px; margin: 0" role="tablist">
        @for (t of tabs; track t[0]) {
          <button type="button" role="tab" [class.active]="tab() === t[0]" [attr.aria-selected]="tab() === t[0]" (click)="tab.set(t[0])">{{ t[1] }} ({{ of(t[2]).length }})</button>
        }
      </div>
      @if (!notes.loaded()) {
        <app-loading />
      } @else {
        @for (n of shown(); track n.id) {
          <app-notif-row [n]="n" (open)="open($event)" />
        } @empty {
          <div style="padding: 20px"><app-empty icon="bell" text="You're all caught up." /></div>
        }
      }
    </div>
  `,
})
export class NotificationsComponent {
  protected readonly notes = inject(NotificationService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);

  protected readonly tabs = TABS;
  protected readonly tab = signal<TabKey>('all');
  protected readonly shown = computed(() => this.of(TABS.find((t) => t[0] === this.tab())![2]));

  protected of(kinds: NotificationKind[] | null): AppNotification[] {
    const items = this.notes.items();
    return kinds ? items.filter((n) => kinds.includes(n.kind)) : items;
  }

  protected async readAll(): Promise<void> {
    await this.notes.readAll();
    this.toast.show('All notifications marked as read');
  }

  protected async open(n: AppNotification): Promise<void> {
    if (!n.read) await this.notes.read(n.id);
    if (n.link) this.router.navigateByUrl(n.link);
  }
}
