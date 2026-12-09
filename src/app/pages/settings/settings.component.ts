import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Api, type Profile } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { IdeaStore } from '../../core/idea-store.service';
import { ToastService } from '../../core/toast.service';
import { DEPARTMENTS } from '../../core/models';
import { AvatarComponent, IconComponent, LoadingComponent } from '../../ui/ui';

@Component({
  selector: 'app-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, RouterLink, IconComponent, AvatarComponent, LoadingComponent],
  template: `
    <div class="page-head">
      <div class="row" style="gap: 14px">
        <span class="title-icon"><svg icon="settings" class="lg"></svg></span>
        <div><h1>Settings</h1><div class="sub">Manage your profile and password.</div></div>
      </div>
    </div>

    @if (!profile()) {
      <app-loading />
    } @else {
      @let u = profile()!;
      <div class="grid g-2">
        <form class="card" (ngSubmit)="saveProfile()">
          <div class="card-head"><h3>Profile</h3></div>
          <div class="row mb-16" style="gap: 14px">
            <span [avatar]="u.name" class="lg"></span>
            <div><div class="bold">{{ u.name }}</div><div class="small muted">{{ roleLabel(u.role) }}{{ u.email ? ' · ' + u.email : '' }}</div></div>
          </div>
          <div class="form-grid">
            <div class="field">
              <label for="s-dept">Department</label>
              <select class="select" id="s-dept" name="department" [(ngModel)]="department">
                <option value="" disabled>Choose your department</option>
                @for (d of departments; track d) {
                  <option [value]="d">{{ d }}</option>
                }
              </select>
            </div>
            <div class="field">
              <label for="s-email">Email</label>
              <input class="input" id="s-email" name="email" type="email" maxlength="200" autocomplete="email" placeholder="you@company.com" [(ngModel)]="email" />
            </div>
          </div>
          <div class="callout info mt-12"><svg icon="info" class="sm"></svg><span class="small">Your name is your sign-in name. Ask the admin if it needs to change.</span></div>
          <button type="submit" class="btn primary mt-16" [disabled]="busy()">Save profile</button>
        </form>

        <form class="card" (ngSubmit)="changePassword()">
          <div class="card-head"><h3 class="row gap-6"><svg icon="key"></svg> Password</h3></div>
          <div class="col gap-16">
            <div class="field"><label for="pw-current">Current password</label><input class="input" id="pw-current" name="current" type="password" autocomplete="current-password" [(ngModel)]="current" /></div>
            <div class="field">
              <label for="pw-new">New password</label>
              <input class="input" id="pw-new" name="new" type="password" autocomplete="new-password" [(ngModel)]="next" />
              <span class="hint">At least 6 characters.</span>
            </div>
            <div class="field"><label for="pw-again">Repeat new password</label><input class="input" id="pw-again" name="again" type="password" autocomplete="new-password" [(ngModel)]="again" /></div>
          </div>
          <button type="submit" class="btn primary mt-16" [disabled]="busy()">Change password</button>
        </form>

        <div class="card">
          <div class="card-head"><h3 class="row gap-6"><svg icon="sparkles"></svg> AI evaluation engine</h3></div>
          <p class="small muted" style="margin-top: 0">
            Ideas are scored by the built-in IdeaSphere AI, which runs in your browser: a transparent six-criterion scorecard, overlap detection
            (TF-IDF text similarity plus shared domain concepts) and rule-based suggestions. No idea text is sent to an outside AI service.
          </p>
          <div class="row wrap gap-6"><span class="tag">Relevance</span><span class="tag">Feasibility</span><span class="tag">Scalability</span><span class="tag">Cost effectiveness</span><span class="tag">Business use</span><span class="tag">Strategic impact</span></div>
        </div>

        @if (auth.isAdmin()) {
          <div class="card">
            <div class="card-head"><h3 class="row gap-6"><svg icon="shield"></svg> User accounts</h3></div>
            <p class="small muted" style="margin-top: 0">Create accounts, reset passwords, and disable or enable sign-in.</p>
            <div class="row">
              <a class="btn" routerLink="/admin/reviewers"><svg icon="shield"></svg> Reviewers</a>
              <a class="btn" routerLink="/admin/submitters"><svg icon="users"></svg> Submitters</a>
            </div>
          </div>
        }

        <div class="card">
          <div class="card-head"><h3>About</h3></div>
          <div class="small muted">IdeaSphere 2.0: idea submission, AI refinement, committee review, project delivery and impact analytics. Angular front end, Python (FastAPI) API, PostgreSQL database.</div>
        </div>
      </div>
    }
  `,
})
export class SettingsComponent {
  private readonly api = inject(Api);
  protected readonly auth = inject(AuthService);
  private readonly store = inject(IdeaStore);
  private readonly toast = inject(ToastService);

  protected readonly departments = DEPARTMENTS;
  protected readonly profile = signal<Profile | null>(null);
  protected readonly busy = signal(false);
  protected department = '';
  protected email = '';
  protected current = '';
  protected next = '';
  protected again = '';

  constructor() {
    void this.store.call(this.api.profile()).then((p) => p && this.show(p));
  }

  protected roleLabel(role: Profile['role']): string {
    return { Admin: 'Admin / Reviewer', Reviewer: 'Reviewer', Submitter: 'Employee' }[role];
  }

  private show(p: Profile): void {
    this.profile.set(p);
    this.department = p.department ?? '';
    this.email = p.email;
  }

  protected async saveProfile(): Promise<void> {
    const email = this.email.trim();
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return this.toast.error('Enter a valid email address.');
    this.busy.set(true);
    const p = await this.store.call(this.api.updateProfile({ department: this.department, email }));
    this.busy.set(false);
    if (p) {
      this.show(p);
      this.toast.show('Profile saved');
    }
  }

  protected async changePassword(): Promise<void> {
    if (!this.current) return this.toast.error('Enter your current password.');
    if (this.next.length < 6) return this.toast.error('Use at least 6 characters for the new password.');
    if (this.next !== this.again) return this.toast.error('The new passwords do not match.');
    this.busy.set(true);
    const ok = await this.store.call(this.api.changePassword(this.current, this.next));
    this.busy.set(false);
    if (!ok) return;
    this.current = this.next = this.again = '';
    this.toast.show('Password changed');
  }
}
