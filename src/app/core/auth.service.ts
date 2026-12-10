import { Injectable, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { API_BASE } from './api.service';

export type UserRole = 'Submitter' | 'Reviewer';
/** What a reviewer account is doing right now: reviewing, or submitting and tracking their own ideas. */
export type WorkMode = 'review' | 'submit';
export interface SessionUser {
  name: string;
  role: UserRole;
}
interface Session {
  token: string;
  user: SessionUser;
}

const KEY = 'ideasphere-session';
const MODE_KEY = 'ideasphere-mode';

function readMode(): WorkMode {
  try {
    return localStorage.getItem(MODE_KEY) === 'submit' ? 'submit' : 'review';
  } catch {
    return 'review';
  }
}

function readSession(): Session | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Session | null;
    // A session saved for a role that no longer exists (the old Admin) is dropped, so the user signs in again.
    return s?.token && s.user?.name && (s.user.role === 'Submitter' || s.user.role === 'Reviewer') ? s : null;
  } catch {
    return null;
  }
}

/** The logged-in user and their token (kept in localStorage so a reload keeps you logged in). */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly session = signal<Session | null>(readSession());

  readonly user = computed(() => this.session()?.user ?? null);
  readonly token = computed(() => this.session()?.token ?? '');
  /** The account may review (Reviewer role), whichever mode it is in. Use for permissions and the mode switch. */
  readonly canReview = computed(() => this.user()?.role === 'Reviewer');
  /** Reviewer accounts work in one mode at a time; submitter accounts are always in 'submit'. */
  private readonly chosenMode = signal<WorkMode>(readMode());
  readonly mode = computed<WorkMode>(() => (this.canReview() ? this.chosenMode() : 'submit'));
  /** Acting as a reviewer now: a reviewer account in Review mode. Screens use this to show reviewer views. */
  readonly isReviewer = computed(() => this.canReview() && this.mode() === 'review');
  /** Acting as a submitter now: a submitter account, or a reviewer account in My ideas mode. */
  readonly isSubmitter = computed(() => !this.isReviewer());
  /** A reviewer account in My ideas mode: the API is asked to treat it as a submitter (X-Acting-As). */
  readonly actingAsSubmitter = computed(() => this.canReview() && this.mode() === 'submit');

  /** Signs in any account type; the role in the reply decides which sections the app shows. */
  async login(name: string, password: string): Promise<void> {
    this.save(await firstValueFrom(this.http.post<Session>(`${API_BASE}/auth/login`, { name, password })));
  }

  /** Switches a reviewer account between Review mode and My ideas mode (no effect for submitter accounts). */
  setMode(mode: WorkMode): void {
    if (!this.canReview() || this.chosenMode() === mode) return;
    this.chosenMode.set(mode);
    try {
      localStorage.setItem(MODE_KEY, mode);
    } catch {
      /* storage unavailable: the mode lasts until the page reloads */
    }
  }

  logout(): void {
    this.session.set(null);
    try {
      localStorage.removeItem(KEY);
      localStorage.removeItem(MODE_KEY);
    } catch {
      /* storage unavailable */
    }
    this.router.navigate(['/login']);
  }

  /** Everyone starts at their Dashboard (reviewers see all ideas, submitters their own). */
  home(): string {
    return this.user() ? '/dashboard' : '/login';
  }

  private save(s: Session): void {
    this.session.set(s);
    // Every sign-in starts in Review mode (submitter accounts ignore the mode).
    this.chosenMode.set('review');
    try {
      localStorage.removeItem(MODE_KEY);
    } catch {
      /* storage unavailable */
    }
    try {
      localStorage.setItem(KEY, JSON.stringify(s));
    } catch {
      /* storage unavailable: logged in until the page reloads */
    }
  }
}
