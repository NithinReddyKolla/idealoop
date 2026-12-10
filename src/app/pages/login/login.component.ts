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
          <h2 style="font-size: 24px">Welcome to IdeaSphere</h2>
          <p class="muted mt-4 mb-16">Sign in to continue.</p>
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
            <button class="btn primary block" type="submit" [disabled]="busy()">{{ busy() ? 'Please wait…' : 'Sign in' }} <svg icon="arrow_right"></svg></button>
            <p class="small muted" style="margin: 0; text-align: center">No account? Ask the IdeaSphere team to create one.</p>
          </form>
        </div>
      </section>
    </div>
  `,
})
export class LoginComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  protected readonly year = new Date().getFullYear();

  protected readonly name = signal('');
  protected readonly password = signal('');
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
