import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom, type Observable } from 'rxjs';
import { Api } from './api.service';
import { AuthService } from './auth.service';
import type { AppNotification, Notifications } from './models';

/** The bell: latest notifications and the unread count. Refreshed after each navigation and every minute. */
@Injectable({ providedIn: 'root' })
export class NotificationService {
  private readonly api = inject(Api);
  private readonly auth = inject(AuthService);

  readonly items = signal<AppNotification[]>([]);
  readonly unread = signal(0);
  readonly loaded = signal(false);

  constructor() {
    effect((onCleanup) => {
      const user = this.auth.user();
      untracked(() => {
        this.items.set([]);
        this.unread.set(0);
        this.loaded.set(false);
        if (user) void this.refresh();
      });
      if (user) {
        const timer = setInterval(() => void this.refresh(), 60_000);
        onCleanup(() => clearInterval(timer));
      }
    });
  }

  refresh(): Promise<void> {
    return this.apply(this.api.notifications());
  }

  readAll(): Promise<void> {
    return this.apply(this.api.readAll());
  }

  read(id: number): Promise<void> {
    return this.apply(this.api.read(id));
  }

  private async apply(request: Observable<Notifications>): Promise<void> {
    if (!this.auth.user()) return;
    try {
      const n = await firstValueFrom(request);
      this.items.set(n.items);
      this.unread.set(n.unread);
      this.loaded.set(true);
    } catch {
      /* the bell keeps the last list; pages show their own errors */
    }
  }
}
