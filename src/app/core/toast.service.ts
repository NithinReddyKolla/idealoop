import { Injectable, signal } from '@angular/core';

export interface Toast {
  id: number;
  text: string;
  error: boolean;
}

/** Short messages at the bottom of the screen (3.2 s each). */
@Injectable({ providedIn: 'root' })
export class ToastService {
  readonly toasts = signal<Toast[]>([]);
  private next = 1;

  show(text: string): void {
    this.add(text, false);
  }

  error(text: string): void {
    this.add(text, true);
  }

  private add(text: string, error: boolean): void {
    const t: Toast = { id: this.next++, text, error };
    this.toasts.update((list) => [...list, t]);
    setTimeout(() => this.toasts.update((list) => list.filter((x) => x.id !== t.id)), 3200);
  }
}
