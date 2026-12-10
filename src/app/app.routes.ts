import { inject } from '@angular/core';
import { Routes } from '@angular/router';
import { AuthService } from './core/auth.service';
import { guestGuard, modeGuard, roleGuard } from './core/auth';
import { LoginComponent } from './pages/login/login.component';

const home = () => inject(AuthService).home();
const anyone = [roleGuard('Submitter', 'Reviewer', 'Admin')];
/** Reviewers and the admin (the admin reviews too); opening a review page switches to Review mode. */
const reviewer = [roleGuard('Reviewer', 'Admin'), modeGuard('review')];
const admin = [roleGuard('Admin'), modeGuard('review')];
/** Submitting an idea switches a reviewer account to My ideas mode. */
const submitting = [...anyone, modeGuard('submit')];

/** Pages load on first visit; the sign-in page is part of the main bundle. */
export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: home },
  { path: 'login', component: LoginComponent, canActivate: [guestGuard], title: 'Sign in · IdeaSphere' },

  // Everyone
  { path: 'dashboard', loadComponent: () => import('./pages/dashboard/dashboard.component').then((m) => m.DashboardComponent), canActivate: anyone, title: 'Dashboard · IdeaSphere' },
  { path: 'ideas', loadComponent: () => import('./pages/ideas/library.component').then((m) => m.LibraryComponent), canActivate: anyone, title: 'Idea Library · IdeaSphere' },
  { path: 'ideas/new', loadComponent: () => import('./pages/ideas/submit-idea.component').then((m) => m.SubmitIdeaComponent), canActivate: submitting, title: 'Submit Idea · IdeaSphere' },
  { path: 'ideas/:ideaId', loadComponent: () => import('./pages/ideas/idea-detail.component').then((m) => m.IdeaDetailComponent), canActivate: anyone, title: 'Idea · IdeaSphere' },
  { path: 'projects', loadComponent: () => import('./pages/projects/portfolio.component').then((m) => m.PortfolioComponent), canActivate: anyone, title: 'Projects · IdeaSphere' },
  { path: 'projects/:projectId', loadComponent: () => import('./pages/projects/project-detail.component').then((m) => m.ProjectDetailComponent), canActivate: anyone, title: 'Project · IdeaSphere' },
  { path: 'tasks', loadComponent: () => import('./pages/tasks/my-tasks.component').then((m) => m.MyTasksComponent), canActivate: anyone, title: 'My Tasks · IdeaSphere' },
  { path: 'reports', loadComponent: () => import('./pages/reports/reports.component').then((m) => m.ReportsComponent), canActivate: anyone, title: 'Reports · IdeaSphere' },
  { path: 'notifications', loadComponent: () => import('./pages/notifications/notifications.component').then((m) => m.NotificationsComponent), canActivate: anyone, title: 'Notifications · IdeaSphere' },
  { path: 'settings', loadComponent: () => import('./pages/settings/settings.component').then((m) => m.SettingsComponent), canActivate: anyone, title: 'Settings · IdeaSphere' },

  // Reviewers and the admin: the review queue and workspace
  { path: 'review', loadComponent: () => import('./pages/review/review-queue.component').then((m) => m.ReviewQueueComponent), canActivate: reviewer, title: 'Reviews · IdeaSphere' },
  { path: 'review/:ideaId', loadComponent: () => import('./pages/review/review-workspace.component').then((m) => m.ReviewWorkspaceComponent), canActivate: reviewer, title: 'Review · IdeaSphere' },

  // Admin: user accounts (the route's data.role is bound to the page's role input)
  { path: 'admin', pathMatch: 'full', redirectTo: 'admin/reviewers' },
  { path: 'admin/reviewers', loadComponent: () => import('./pages/admin/admin-users.component').then((m) => m.AdminUsersComponent), canActivate: admin, data: { role: 'Reviewer' }, title: 'Reviewers · IdeaSphere' },
  { path: 'admin/submitters', loadComponent: () => import('./pages/admin/admin-users.component').then((m) => m.AdminUsersComponent), canActivate: admin, data: { role: 'Submitter' }, title: 'Submitters · IdeaSphere' },

  { path: '**', redirectTo: home },
];
