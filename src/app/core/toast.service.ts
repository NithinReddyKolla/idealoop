import { Injectable, signal } from '@angular/core';

export interface Toast {
  id: number;
  text: string;
  error: boolean;
  link?: { label: string; url: string };
}

/** Short messages at the bottom of the screen (3.2 s each). */
@Injectable({ providedIn: 'root' })
export class ToastService {
  readonly toasts = signal<Toast[]>([]);
  private next = 1;

  /** `link` adds an action (e.g. "View" -> /ideas/IDEA-015); such toasts stay a little longer. */
  show(text: string, link?: { label: string; url: string }): void {
    this.add(text, false, link);
  }

  error(text: string): void {
    this.add(text, true);
  }

  private add(text: string, error: boolean, link?: { label: string; url: string }): void {
    const t: Toast = { id: this.next++, text, error, link };
    this.toasts.update((list) => [...list, t]);
    setTimeout(() => this.toasts.update((list) => list.filter((x) => x.id !== t.id)), link ? 6000 : 3200);
  }
}
