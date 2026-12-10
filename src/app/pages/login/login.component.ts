import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { errorMessage } from '../../core/api.service';
import { IconComponent } from '../../ui/ui';

/** One sign-in for everyone; the app then shows the sections for the account's role. Accounts are created by the IdeaSphere team (backend/set_user.py). */
@Component({
  selector: 'app-login',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, IconComponent],
  template: `
    <div class="login">
      <div class="login-glow" aria-hidden="true"></div>
      <div class="login-swoosh" aria-hidden="true"></div>

      <div class="login-brand"><span class="brand-mark"><svg icon="bulb"></svg></span>Idea<span class="accent">Sphere</span></div>

      <section class="login-hero">

        <div class="login-copy">
          <h1>Ideas Today.<br /><span class="grad">Impact</span> Tomorrow.</h1>
          <p class="login-tag">Submit. Collaborate. Innovate.</p>
          <p class="login-lead">Turn your ideas into real business impact with the power of AI.</p>
        </div>

        <ul class="login-feats">
          @for (f of features; track f.label) {
            <li><span class="ic"><svg [icon]="f.icon"></svg></span>{{ f.label }}</li>
          }
        </ul>
      </section>

      <!-- Decorative: a glowing idea bulb with a network inside and orbit rings. -->
      <div class="login-bulb" aria-hidden="true">
        <svg viewBox="0 0 320 380" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <radialGradient id="bulbGlow" cx="50%" cy="42%" r="55%">
              <stop offset="0" stop-color="#7dd3fc" stop-opacity=".95" />
              <stop offset=".45" stop-color="#3b82f6" stop-opacity=".45" />
              <stop offset="1" stop-color="#1e3a8a" stop-opacity="0" />
            </radialGradient>
            <linearGradient id="bulbGlass" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stop-color="#e0f2fe" stop-opacity=".35" />
              <stop offset="1" stop-color="#38bdf8" stop-opacity=".12" />
            </linearGradient>
            <linearGradient id="bulbBase" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stop-color="#94a3b8" />
              <stop offset=".5" stop-color="#e2e8f0" />
              <stop offset="1" stop-color="#64748b" />
            </linearGradient>
          </defs>
          <circle cx="160" cy="150" r="150" fill="url(#bulbGlow)" />
          <ellipse class="orbit o1" cx="160" cy="160" rx="150" ry="42" />
          <ellipse class="orbit o2" cx="160" cy="160" rx="135" ry="36" />
          <path d="M160 40c-56 0-98 42-98 96 0 34 16 58 35 76 12 11 19 24 19 38v14h88v-14c0-14 7-27 19-38 19-18 35-42 35-76 0-54-42-96-98-96z"
                fill="url(#bulbGlass)" stroke="#bae6fd" stroke-width="2.5" />
          <g class="net" stroke="#a5f3fc" stroke-width="1.4" fill="#e0f2fe">
            <path d="M118 112l30-22 34 14 26 30-12 36-36 18-34-14-16-30zM148 90l12 46 36-2M118 112l42 24-14 44M182 104l-22 32 22 44M208 134l-48 2" fill="none" />
            <circle cx="118" cy="112" r="4" /><circle cx="148" cy="90" r="4" /><circle cx="182" cy="104" r="4" />
            <circle cx="208" cy="134" r="4" /><circle cx="196" cy="170" r="4" /><circle cx="160" cy="188" r="4" />
            <circle cx="126" cy="174" r="4" /><circle cx="160" cy="136" r="5" /><circle cx="146" cy="180" r="3" />
          </g>
          <rect x="116" y="266" width="88" height="14" rx="5" fill="url(#bulbBase)" />
          <rect x="120" y="284" width="80" height="12" rx="5" fill="url(#bulbBase)" />
          <rect x="126" y="300" width="68" height="12" rx="5" fill="url(#bulbBase)" />
          <path d="M140 316h40l-8 12h-24z" fill="#64748b" />
          <g class="sparks" fill="#bae6fd">
            <circle cx="40" cy="120" r="2.5" /><circle cx="286" cy="96" r="2" /><circle cx="300" cy="210" r="2.5" />
            <circle cx="22" cy="214" r="2" /><circle cx="250" cy="40" r="1.8" /><circle cx="70" cy="48" r="1.8" />
          </g>
        </svg>
      </div>

      <section class="login-panel">
        <div class="login-card">
          <h2>Welcome to IdeaSphere</h2>
          <p class="sub">Sign in to continue your innovation journey</p>
          <form class="col gap-16" (ngSubmit)="go()" novalidate>
            <label class="login-input">
              <svg icon="user" class="sm"></svg>
              <input name="name" autocomplete="username" maxlength="100" placeholder="Your name" aria-label="Name"
                     [ngModel]="name()" (ngModelChange)="name.set($event)" />
            </label>
            <label class="login-input">
              <svg icon="key" class="sm"></svg>
              <input name="password" [type]="showPassword() ? 'text' : 'password'" autocomplete="current-password" maxlength="200"
                     placeholder="Password" aria-label="Password" [ngModel]="password()" (ngModelChange)="password.set($event)" />
              <button type="button" class="peek" [class.on]="showPassword()" [attr.aria-pressed]="showPassword()"
                      [attr.aria-label]="showPassword() ? 'Hide password' : 'Show password'" (click)="showPassword.set(!showPassword())">
                <svg icon="eye" class="sm"></svg>
              </button>
            </label>
            @if (error()) {
              <div class="callout bad" role="alert"><svg icon="alert" class="sm"></svg><span>{{ error() }}</span></div>
            }
            <button class="login-btn" type="submit" [disabled]="busy()">{{ busy() ? 'Please wait…' : 'Sign In' }} <svg icon="arrow_right" class="sm"></svg></button>
          </form>
          <p class="foot">No account? Ask the IdeaSphere team to create one.</p>
        </div>
      </section>
    </div>
  `,
})
export class LoginComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  protected readonly features = [
    { icon: 'rocket', label: 'Submit Ideas' },
    { icon: 'sparkles', label: 'Get AI Insights' },
    { icon: 'users', label: 'Collaborate & Improve' },
    { icon: 'trend_up', label: 'Track Impact' },
  ];

  protected readonly name = signal('');
  protected readonly password = signal('');
  protected readonly showPassword = signal(false);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected async go(): Promise<void> {
    const name = this.name().trim();
    if (!name || !this.password()) return this.error.set('Enter your name and password.');
    await this.run(() => this.auth.login(name, this.password()));
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      await action();
      this.router.navigateByUrl(this.auth.home());
    } catch (e) {
      this.error.set(errorMessage(e));
    } finally {
      this.busy.set(false);
    }
  }
}
