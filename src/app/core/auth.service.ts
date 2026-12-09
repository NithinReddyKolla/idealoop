import { Injectable, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { API_BASE } from './api.service';

export type UserRole = 'Submitter' | 'Reviewer' | 'Admin';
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
    return s?.token && s.user?.name ? s : null;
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
  /** Reviewers and the admin: they review, see every idea and manage projects (the admin also manages accounts). */
  readonly isReviewer = computed(() => this.user()?.role === 'Reviewer' || this.user()?.role === 'Admin');
  readonly isSubmitter = computed(() => this.user()?.role === 'Submitter');
  readonly isAdmin = computed(() => this.user()?.role === 'Admin');

  /** Logs in. With `allowed`, an account of another type is refused (the login page has one tab per type). */
  async login(name: string, password: string, allowed?: UserRole[], refusal = 'This account cannot sign in here.'): Promise<void> {
    const s = await firstValueFrom(this.http.post<Session>(`${API_BASE}/auth/login`, { name, password }));
    if (allowed && !allowed.includes(s.user.role)) throw new Error(refusal);
    this.save(s);
  }

  /** Whether the login page offers the Quick Demo buttons (set on the server with DEMO_LOGINS). */
  async demoAvailable(): Promise<boolean> {
    try {
      return (await firstValueFrom(this.http.get<{ enabled: boolean }>(`${API_BASE}/auth/demo`))).enabled;
    } catch {
      return false;
    }
  }

  /** Quick Demo: signs in to the demo Reviewer or Submitter account without a password. */
  async demoLogin(role: 'Reviewer' | 'Submitter'): Promise<void> {
    this.save(await firstValueFrom(this.http.post<Session>(`${API_BASE}/auth/demo`, { role })));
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
