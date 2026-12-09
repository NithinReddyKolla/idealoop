import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom, type Observable } from 'rxjs';
import { API_BASE, errorMessage } from '../../core/api.service';
import { ToastService } from '../../core/toast.service';
import { formatDate } from '../../core/date';
import { AvatarComponent, EmptyComponent, IconComponent, LoadingComponent } from '../../ui/ui';

type UserType = 'Submitter' | 'Reviewer';
interface Account {
  id: number;
  name: string;
  role: UserType;
  active: boolean;
  createdAt: string;
  ideas: number;
}

/** Admin page, one per user type (route data.role): create accounts, reset passwords, disable or enable. */
@Component({
  selector: 'app-admin-users',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, IconComponent, AvatarComponent, EmptyComponent, LoadingComponent],
  template: `
    <div class="page-head">
      <div class="row" style="gap: 14px">
        <span class="title-icon"><svg [icon]="role() === 'Reviewer' ? 'shield' : 'users'" class="lg"></svg></span>
        <div><h1>{{ plural() }}</h1><div class="sub">{{ about() }}</div></div>
      </div>
      <span class="tag">{{ activeCount() }} active</span>
    </div>

    <div class="grid g-main-side">
      <div class="card flush">
        <div class="card-head" style="padding: 18px 20px 0"><h3>All {{ plural().toLowerCase() }}</h3></div>
        @switch (state()) {
          @case ('loading') {
            <app-loading />
          }
          @case ('error') {
            <app-empty icon="alert" [text]="error()"><button type="button" class="btn mt-12" (click)="load()">Try again</button></app-empty>
          }
          @default {
            @if (accounts().length) {
              <div class="table-wrap">
                <table class="table">
                  <thead><tr><th>Name</th><th>{{ countLabel() }}</th><th>Created</th><th>Status</th><th></th></tr></thead>
                  <tbody>
                    @for (a of accounts(); track a.id) {
                      <tr [style.opacity]="a.active ? 1 : 0.6">
                        <td><div class="row gap-6"><span [avatar]="a.name" class="sm"></span><b class="small">{{ a.name }}</b></div></td>
                        <td>{{ a.ideas }}</td>
                        <td class="small muted nowrap">{{ formatDate(a.createdAt) }}</td>
                        <td><span class="pill" [class.s-Approved]="a.active" [class.s-Parked]="!a.active">{{ a.active ? 'Active' : 'Disabled' }}</span></td>
                        <td class="right nowrap">
                          <button type="button" class="btn xs" (click)="startReset(a)"><svg icon="key" class="sm"></svg> Reset password</button>
                          <button type="button" class="btn xs" [class.danger]="a.active" style="margin-left: 6px" (click)="toggle(a)">{{ a.active ? 'Disable' : 'Enable' }}</button>
                        </td>
                      </tr>
                      @if (resetting() === a.id) {
                        <tr>
                          <td colspan="5">
                            <form class="row" (ngSubmit)="reset(a)">
                              <input class="input grow" name="newpw" type="password" autocomplete="new-password" [attr.aria-label]="'New password for ' + a.name"
                                     placeholder="New password (6+ characters)" [ngModel]="newPassword()" (ngModelChange)="newPassword.set($event)" />
                              <button type="submit" class="btn primary sm">Save</button>
                              <button type="button" class="btn sm" (click)="resetting.set(null)">Cancel</button>
                            </form>
                          </td>
                        </tr>
                      }
                    }
                  </tbody>
                </table>
              </div>
            } @else {
              <app-empty icon="users" [text]="'No ' + plural().toLowerCase() + ' yet. Create the first one on the right.'" />
            }
          }
        }
      </div>

      <div class="card">
        <div class="card-head"><h3>Create a {{ role().toLowerCase() }}</h3></div>
        <form class="col gap-16" (ngSubmit)="create()" novalidate>
          <div class="field">
            <label for="nu-name">Name</label>
            <input class="input" id="nu-name" name="name" maxlength="100" autocomplete="off" [ngModel]="name()" (ngModelChange)="name.set($event)" />
          </div>
          <div class="field">
            <label for="nu-pw">Password</label>
            <input class="input" id="nu-pw" name="password" type="password" autocomplete="new-password" [ngModel]="password()" (ngModelChange)="password.set($event)" />
            <span class="hint">At least 6 characters. Share it with the person; they sign in with this name and password.</span>
          </div>
          @if (formError()) {
            <div class="callout bad" role="alert"><svg icon="alert" class="sm"></svg><span>{{ formError() }}</span></div>
          }
          <button type="submit" class="btn primary block" [disabled]="busy()"><svg icon="plus"></svg> Create {{ role().toLowerCase() }}</button>
        </form>
        <div class="callout info mt-16"><svg icon="info" class="sm"></svg><span class="small">{{ canDo() }}</span></div>
      </div>
    </div>
  `,
})
export class AdminUsersComponent {
  /** From the route's data: which user type this page manages. */
  readonly role = input<UserType>('Reviewer');

  private readonly http = inject(HttpClient);
  private readonly toast = inject(ToastService);
  private readonly url = `${API_BASE}/admin/users`;

  protected readonly accounts = signal<Account[]>([]);
  protected readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly error = signal('');
  protected readonly name = signal('');
  protected readonly password = signal('');
  protected readonly formError = signal('');
  protected readonly busy = signal(false);
  protected readonly resetting = signal<number | null>(null);
  protected readonly newPassword = signal('');
  protected readonly formatDate = formatDate;

  protected readonly plural = computed(() => (this.role() === 'Reviewer' ? 'Reviewers' : 'Submitters'));
  protected readonly about = computed(() =>
    this.role() === 'Reviewer' ? 'Create and manage reviewer accounts.' : 'Create and manage employee (submitter) accounts.',
  );
  protected readonly canDo = computed(() =>
    this.role() === 'Reviewer'
      ? 'Reviewers see every idea, decide in the review workspace, create projects and track delivery.'
      : 'Employees submit ideas, refine them with AI feedback, support and discuss ideas, and work on project tasks.',
  );
  protected readonly countLabel = computed(() => (this.role() === 'Reviewer' ? 'Decisions' : 'Ideas'));
  protected readonly activeCount = computed(() => this.accounts().filter((a) => a.active).length);

  constructor() {
    // Reload when switching between the Reviewers and Submitters pages.
    effect(() => {
      this.role();
      untracked(() => {
        this.resetting.set(null);
        this.formError.set('');
        void this.load();
      });
    });
  }

  protected async load(): Promise<void> {
    this.state.set('loading');
    try {
      this.accounts.set(await firstValueFrom(this.http.get<Account[]>(this.url, { params: { role: this.role() } })));
      this.state.set('ready');
    } catch (e) {
      this.error.set(errorMessage(e));
      this.state.set('error');
    }
  }

  protected async create(): Promise<void> {
    const name = this.name().trim();
    if (!name) return this.formError.set('Enter a name.');
    if (this.password().length < 6) return this.formError.set('Use at least 6 characters for the password.');
    this.busy.set(true);
    this.formError.set('');
    try {
      const a = await firstValueFrom(this.http.post<Account>(this.url, { name, password: this.password(), role: this.role() }));
      this.accounts.update((list) => [...list, a].sort((x, y) => x.name.localeCompare(y.name)));
      this.name.set('');
      this.password.set('');
      this.toast.show(`${a.name} can now sign in as ${a.role === 'Submitter' ? 'an employee' : 'a reviewer'}`);
    } catch (e) {
      this.formError.set(errorMessage(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected startReset(a: Account): void {
    this.newPassword.set('');
    this.resetting.set(this.resetting() === a.id ? null : a.id);
  }

  protected async reset(a: Account): Promise<void> {
    if (this.newPassword().length < 6) return this.toast.error('Use at least 6 characters for the password.');
    if (await this.save(this.http.put<Account>(`${this.url}/${a.id}/password`, { password: this.newPassword() }))) {
      this.resetting.set(null);
      this.toast.show(`Password changed for ${a.name}`);
    }
  }

  protected async toggle(a: Account): Promise<void> {
    if (await this.save(this.http.put<Account>(`${this.url}/${a.id}/active`, { active: !a.active }))) {
      this.toast.show(`${a.name} ${a.active ? 'disabled: cannot sign in' : 'enabled'}`);
    }
  }

  private async save(req: Observable<Account>): Promise<boolean> {
    try {
      const updated = await firstValueFrom(req);
      this.accounts.update((list) => list.map((x) => (x.id === updated.id ? updated : x)));
      return true;
    } catch (e) {
      this.toast.error(errorMessage(e));
      return false;
    }
  }
}
