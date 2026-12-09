import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService, type UserRole } from '../../core/auth.service';
import { errorMessage } from '../../core/api.service';
import { IconComponent } from '../../ui/ui';

type Tab = 'user' | 'admin';

const TABS: Record<Tab, { label: string; button: string; allowed: UserRole[]; refusal: string }> = {
  user: {
    label: 'Employee',
    button: 'Sign in as employee',
    allowed: ['Submitter'],
    refusal: 'This is a reviewer account. Use the Admin / Reviewer tab.',
  },
  admin: {
    label: 'Admin / Reviewer',
    button: 'Sign in as reviewer',
    allowed: ['Reviewer', 'Admin'],
    refusal: 'This is an employee account. Use the Employee tab.',
  },
};

/** Sign in: one tab per account type. Accounts are created by the Admin; there is no public sign-up. */
@Component({
  selector: 'app-login',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, IconComponent],
  template: `
    <div class="auth">
      <section class="auth-hero">
        <div class="brand" style="padding: 0"><span class="brand-mark"><svg icon="bulb"></svg></span>IdeaSphere</div>
        <div>
          <h1>Turn ideas<br />into impact.</h1>
          <p>Submit ideas, sharpen them with AI feedback, run committee reviews, and track delivery from approval to measurable results.</p>
          <div class="auth-feats">
            <div class="auth-feat">
              <span class="ic"><svg icon="sparkles"></svg></span>
              <div><b>AI evaluation</b><span>Six-criterion scorecard, overlap detection and improvement tips.</span></div>
            </div>
            <div class="auth-feat">
              <span class="ic"><svg icon="clipboard"></svg></span>
              <div><b>Review workspace</b><span>Approve, request changes, link or merge overlapping ideas.</span></div>
            </div>
            <div class="auth-feat">
              <span class="ic"><svg icon="rocket"></svg></span>
              <div><b>Project delivery</b><span>Tasks, milestones, risks, budget and progress tracking.</span></div>
            </div>
          </div>
        </div>
        <div class="small" style="color: #6b7aa1">© {{ year }} IdeaSphere · Innovation Management</div>
      </section>

      <section class="auth-form">
        <div class="auth-card">
          <h2 style="font-size: 24px">Welcome back</h2>
          <p class="muted mt-4 mb-16">Sign in to continue.</p>
          <div class="tabs" role="tablist">
            @for (k of tabKeys; track k) {
              <button type="button" role="tab" [class.active]="tab() === k" [attr.aria-selected]="tab() === k" (click)="pick(k)">{{ tabs[k].label }}</button>
            }
          </div>
          <form class="col gap-16" (ngSubmit)="go()" novalidate>
            <div class="field">
              <label for="name">Name</label>
              <input class="input" id="name" name="name" autocomplete="username" maxlength="100" placeholder="Your name"
                     [ngModel]="name()" (ngModelChange)="name.set($event)" />
            </div>
            <div class="field">
              <label for="pw">Password</label>
              <input class="input" id="pw" name="password" type="password" autocomplete="current-password" maxlength="200"
                     [ngModel]="password()" (ngModelChange)="password.set($event)" />
            </div>
            @if (error()) {
              <div class="callout bad" role="alert"><svg icon="alert" class="sm"></svg><span>{{ error() }}</span></div>
            }
            <button class="btn primary block" type="submit" [disabled]="busy()">{{ busy() ? 'Please wait…' : tabs[tab()].button }} <svg icon="arrow_right"></svg></button>
            @if (demo()) {
              <div class="row" style="gap: 10px"><hr class="sep grow" /><span class="xs muted">or try a demo account</span><hr class="sep grow" /></div>
              <div class="row">
                <button type="button" class="btn grow" [disabled]="busy()" (click)="quickDemo('Submitter')"><svg icon="user"></svg> Demo employee</button>
                <button type="button" class="btn grow" [disabled]="busy()" (click)="quickDemo('Reviewer')"><svg icon="shield"></svg> Demo reviewer</button>
              </div>
            }
            <p class="small muted" style="margin: 0; text-align: center">No account? Ask your admin to create one.</p>
          </form>
        </div>
      </section>
    </div>
  `,
})
export class LoginComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  protected readonly tabs = TABS;
  protected readonly tabKeys: Tab[] = ['user', 'admin'];
  protected readonly tab = signal<Tab>('user');
  protected readonly year = new Date().getFullYear();

  protected readonly name = signal('');
  protected readonly password = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  /** Demo buttons appear only when the server allows them (DEMO_LOGINS). */
  protected readonly demo = signal(false);

  constructor() {
    void this.auth.demoAvailable().then((on) => this.demo.set(on));
  }

  protected pick(k: Tab): void {
    this.tab.set(k);
    this.error.set('');
  }

  protected async go(): Promise<void> {
    const name = this.name().trim();
    if (!name || !this.password()) return this.error.set('Enter your name and password.');
    const t = TABS[this.tab()];
    await this.run(() => this.auth.login(name, this.password(), t.allowed, t.refusal));
  }

  protected async quickDemo(role: 'Reviewer' | 'Submitter'): Promise<void> {
    await this.run(() => this.auth.demoLogin(role));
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
