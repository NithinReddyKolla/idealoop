import { Injectable, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { API_BASE } from './api.service';

export type UserRole = 'Submitter' | 'Reviewer';
export interface SessionUser {
  name: string;
  role: UserRole;
}
interface Session {
  token: string;
  user: SessionUser;
}

const KEY = 'ideasphere-session';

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
  /** Reviewers: they review, see every idea and manage projects. */
  readonly isReviewer = computed(() => this.user()?.role === 'Reviewer');
  readonly isSubmitter = computed(() => this.user()?.role === 'Submitter');

  /** Signs in any account type; the role in the reply decides which sections the app shows. */
  async login(name: string, password: string): Promise<void> {
    this.save(await firstValueFrom(this.http.post<Session>(`${API_BASE}/auth/login`, { name, password })));
  }

  logout(): void {
    this.session.set(null);
    try {
      localStorage.removeItem(KEY);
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
    try {
      localStorage.setItem(KEY, JSON.stringify(s));
    } catch {
      /* storage unavailable: logged in until the page reloads */
    }
  }
}
