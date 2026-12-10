import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { filter } from 'rxjs';
import { AuthService, type WorkMode } from '../core/auth.service';
import { IdeaStore } from '../core/idea-store.service';
import { NotificationService } from '../core/notifications.service';
import type { AppNotification } from '../core/models';
import { AvatarComponent, ConfirmHostComponent, IconComponent } from '../ui/ui';
import { NotifRowComponent } from './notif-row.component';
import { AssistantComponent } from './assistant.component';

interface NavItem {
  path: string;
  label: string;
  icon: string;
  reviewer?: boolean;
}

const NAV: NavItem[] = [
  { path: '/dashboard', label: 'Dashboard', icon: 'home' },
  { path: '/ideas', label: 'Ideas', icon: 'bulb' },
  { path: '/review', label: 'Reviews', icon: 'clipboard', reviewer: true },
  { path: '/projects', label: 'Projects', icon: 'folder' },
  { path: '/tasks', label: 'My Tasks', icon: 'check_square' },
  { path: '/reports', label: 'Reports', icon: 'chart' },
  { path: '/settings', label: 'Settings', icon: 'settings' },
];

/** Signed-in layout: navy sidebar, top bar (search, notifications, profile), page outlet and the AI assistant. */
@Component({
  selector: 'app-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet, RouterLink, RouterLinkActive, IconComponent, AvatarComponent, NotifRowComponent, AssistantComponent, ConfirmHostComponent],
  template: `
    <div class="shell">
      <aside class="sidebar" [class.open]="menuOpen()">
        <a class="brand" routerLink="/dashboard" style="color: inherit; text-decoration: none"><span class="brand-mark"><svg icon="bulb"></svg></span>IdeaSphere</a>
        @if (auth.canReview()) {
          <div class="mode-switch" role="radiogroup" aria-label="Work mode">
            <button type="button" role="radio" [class.active]="auth.mode() === 'review'" [attr.aria-checked]="auth.mode() === 'review'" (click)="switchMode('review')"><svg icon="clipboard" class="sm"></svg> Reviewing</button>
            <button type="button" role="radio" [class.active]="auth.mode() === 'submit'" [attr.aria-checked]="auth.mode() === 'submit'" (click)="switchMode('submit')"><svg icon="bulb" class="sm"></svg> My ideas</button>
          </div>
          @if (auth.actingAsSubmitter()) {
            <div class="mode-note">You see the app as an employee does: no scores, your own ideas.</div>
          }
        }
        <nav class="nav" aria-label="Main">
          @for (n of nav(); track n.path) {
            <a [routerLink]="n.path" routerLinkActive="active" (click)="menuOpen.set(false)">
              <svg [icon]="n.icon"></svg><span>{{ n.label }}</span>
              @if (n.path === '/review' && store.pendingCount()) {
                <span class="count">{{ store.pendingCount() }}</span>
              }
            </a>
          }
          @if (auth.isAdmin() && auth.isReviewer()) {
            <div class="nav-label">User accounts</div>
            <a routerLink="/admin/reviewers" routerLinkActive="active" (click)="menuOpen.set(false)"><svg icon="shield"></svg><span>Reviewers</span></a>
            <a routerLink="/admin/submitters" routerLinkActive="active" (click)="menuOpen.set(false)"><svg icon="users"></svg><span>Submitters</span></a>
          }
        </nav>
        <div class="sidebar-foot">
          <a class="btn primary block mb-12" routerLink="/ideas/new" (click)="menuOpen.set(false)"><svg icon="plus"></svg> Submit Idea</a>
          <div class="me-card" role="button" tabindex="0" aria-haspopup="menu" (click)="toggleMe($event)" (keydown.enter)="toggleMe($event)">
            <span [avatar]="name()"></span>
            <div class="grow">
              <div class="name truncate">{{ name() }}</div>
              <div class="role">{{ roleLabel() }}</div>
            </div>
            <svg icon="chevron_down" class="sm"></svg>
            @if (meOpen()) {
              <div class="me-menu" role="menu" (click)="$event.stopPropagation()">
                <button type="button" role="menuitem" (click)="go('/settings')"><svg icon="user" class="sm"></svg> Profile & settings</button>
                <button type="button" role="menuitem" (click)="go('/notifications')"><svg icon="bell" class="sm"></svg> Notifications</button>
                <button type="button" role="menuitem" (click)="auth.logout()"><svg icon="logout" class="sm"></svg> Sign out</button>
              </div>
            }
          </div>
        </div>
      </aside>

      <div class="main">
        <header class="topbar">
          <button type="button" class="icon-btn menu-btn" aria-label="Menu" (click)="menuOpen.set(!menuOpen())"><svg icon="menu"></svg></button>
          <div class="search" (click)="$event.stopPropagation()">
            <svg icon="search"></svg>
            <input placeholder="Search ideas, projects, people…" autocomplete="off" aria-label="Search" [value]="q()"
                   (input)="q.set($any($event.target).value); searchOpen.set(true)" (focus)="searchOpen.set(true)"
                   (keydown.escape)="closeSearch($any($event.target))" (keydown.enter)="openFirst($any($event.target))" />
            @if (searchOpen() && q().trim()) {
              <div class="search-results">
                @if (!results().ideas.length && !results().projects.length) {
                  <div class="muted small" style="padding: 12px">No results for “{{ q().trim() }}”.</div>
                }
                @if (results().ideas.length) {
                  <div class="grp">Ideas</div>
                  @for (i of results().ideas; track i.id) {
                    <a [routerLink]="['/ideas', i.id]" (click)="closeSearch()"><svg icon="bulb" class="sm"></svg><span class="grow truncate">{{ i.title }}</span><span class="xs muted">{{ i.id }}</span></a>
                  }
                }
                @if (results().projects.length) {
                  <div class="grp">Projects</div>
                  @for (p of results().projects; track p.id) {
                    <a [routerLink]="['/projects', p.id]" (click)="closeSearch()"><svg icon="folder" class="sm"></svg><span class="grow truncate">{{ p.name }}</span><span class="xs muted">{{ p.id }}</span></a>
                  }
                }
              </div>
            }
          </div>
          <div class="topbar-actions">
            <div style="position: relative" (click)="$event.stopPropagation()">
              <button type="button" class="icon-btn" aria-label="Notifications" (click)="toggleBell()">
                <svg icon="bell"></svg>
                @if (notes.unread()) {
                  <span class="dot">{{ notes.unread() > 9 ? '9+' : notes.unread() }}</span>
                }
              </button>
              @if (bellOpen()) {
                <div class="notif-pop">
                  <header><b>Notifications</b><button type="button" class="btn ghost xs" (click)="readAll()">Mark all as read</button></header>
                  <div style="max-height: 380px; overflow: auto">
                    @for (n of notes.items().slice(0, 7); track n.id) {
                      <app-notif-row [n]="n" (open)="openNotification($event)" />
                    } @empty {
                      <div class="empty small">You are all caught up.</div>
                    }
                  </div>
                  <footer><a routerLink="/notifications" (click)="bellOpen.set(false)">View all notifications</a></footer>
                </div>
              }
            </div>
            <a routerLink="/settings" class="row" style="gap: 8px; color: inherit; text-decoration: none">
              <span [avatar]="name()"></span><span class="bold small truncate" style="max-width: 140px">{{ firstName() }}</span>
            </a>
          </div>
        </header>
        <main class="content">
          <router-outlet />
        </main>
      </div>
    </div>

    <!-- The review workspace has the assistant inline ("Ask AI about this idea"), so the floating one is hidden there. -->
    @if (!inWorkspace()) {
      @if (assistantOpen()) {
        <app-assistant [ideaId]="currentIdea()" (closed)="assistantOpen.set(false)" />
      }
      <button type="button" class="fab" aria-label="Open AI assistant" data-tip="Ask the IdeaSphere AI assistant" (click)="assistantOpen.set(!assistantOpen())">
        <svg icon="sparkles"></svg>
      </button>
    }
    <app-confirm-host />
  `,
  host: { '(document:click)': 'closePopups()' },
})
export class ShellComponent {
  protected readonly auth = inject(AuthService);
  protected readonly store = inject(IdeaStore);
  protected readonly notes = inject(NotificationService);
  private readonly router = inject(Router);

  protected readonly nav = computed(() => NAV.filter((n) => !n.reviewer || this.auth.isReviewer()));
  protected readonly name = computed(() => this.auth.user()?.name ?? '');
  protected readonly firstName = computed(() => this.name().split(' ')[0]);
  protected readonly roleLabel = computed(() => {
    const role = ({ Admin: 'Admin / Reviewer', Reviewer: 'Reviewer', Submitter: 'Employee' })[this.auth.user()?.role ?? 'Submitter'];
    return this.auth.actingAsSubmitter() ? `${role} · My ideas` : role;
  });

  protected readonly menuOpen = signal(false);
  protected readonly meOpen = signal(false);
  protected readonly bellOpen = signal(false);
  protected readonly searchOpen = signal(false);
  protected readonly assistantOpen = signal(false);
  protected readonly q = signal('');
  /** IDEA-001 when an idea page is open (the assistant talks about it). */
  protected readonly currentIdea = signal<string | null>(null);
  /** On /review/IDEA-…: the page has its own inline assistant. */
  protected readonly inWorkspace = signal(false);

  protected readonly results = computed(() => {
    const q = this.q().trim().toLowerCase();
    if (!q) return { ideas: [], projects: [] };
    const ideas = this.store
      .ideas()
      .filter((i) => [i.id, i.title, i.department, i.submittedBy].some((x) => x.toLowerCase().includes(q)))
      .slice(0, 6);
    const projects = this.store
      .projects()
      .filter((p) => [p.id, p.name, p.owner, ...p.team].some((x) => x.toLowerCase().includes(q)))
      .slice(0, 5);
    return { ideas, projects };
  });

  constructor() {
    this.router.events
      .pipe(
        filter((e): e is NavigationEnd => e instanceof NavigationEnd),
        takeUntilDestroyed(),
      )
      .subscribe((e) => {
        this.currentIdea.set(e.urlAfterRedirects.match(/IDEA-\d+/)?.[0] ?? null);
        this.inWorkspace.set(/^\/review\/IDEA-\d+/.test(e.urlAfterRedirects));
        void this.notes.refresh();
      });
  }

  /** The sidebar switch: change mode and start at the dashboard, which shows the new mode's view. */
  protected switchMode(mode: WorkMode): void {
    if (this.auth.mode() === mode) return;
    this.auth.setMode(mode);
    this.menuOpen.set(false);
    void this.router.navigateByUrl('/dashboard');
  }

  protected toggleMe(e: Event): void {
    e.stopPropagation();
    this.bellOpen.set(false);
    this.meOpen.set(!this.meOpen());
  }

  protected async toggleBell(): Promise<void> {
    this.meOpen.set(false);
    this.searchOpen.set(false);
    if (this.bellOpen()) return this.bellOpen.set(false);
    this.bellOpen.set(true);
    await this.notes.refresh();
  }

  protected closePopups(): void {
    this.meOpen.set(false);
    this.bellOpen.set(false);
    this.searchOpen.set(false);
  }

  protected go(path: string): void {
    this.meOpen.set(false);
    this.router.navigateByUrl(path);
  }

  protected closeSearch(input?: HTMLInputElement): void {
    this.q.set('');
    this.searchOpen.set(false);
    input?.blur();
  }

  protected openFirst(input: HTMLInputElement): void {
    const r = this.results();
    const target = r.ideas[0] ? ['/ideas', r.ideas[0].id] : r.projects[0] ? ['/projects', r.projects[0].id] : null;
    if (!target) return;
    this.closeSearch(input);
    this.router.navigate(target);
  }

  protected async readAll(): Promise<void> {
    await this.notes.readAll();
    this.bellOpen.set(false);
  }

  protected async openNotification(n: AppNotification): Promise<void> {
    this.bellOpen.set(false);
    if (!n.read) await this.notes.read(n.id);
    if (n.link) this.router.navigateByUrl(n.link);
  }
}
