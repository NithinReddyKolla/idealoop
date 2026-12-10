import { inject } from '@angular/core';
import { HttpErrorResponse, type HttpInterceptorFn } from '@angular/common/http';
import { Router, type CanActivateFn } from '@angular/router';
import { catchError, throwError } from 'rxjs';
import { AuthService, type UserRole, type WorkMode } from './auth.service';
import { API_BASE } from './api.service';
import { ToastService } from './toast.service';

/** Sends the login token with every API call; a 401 (expired or invalid token) logs the user out. */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService);
  const token = auth.token();
  const isApi = req.url.startsWith(API_BASE);
  const isLogin = req.url.startsWith(`${API_BASE}/auth/`);
  // A reviewer account in My ideas mode asks the API to treat it as a submitter. The header can only lower access.
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (auth.actingAsSubmitter()) headers['X-Acting-As'] = 'submitter';
  const sent = token && isApi && !isLogin ? req.clone({ setHeaders: headers }) : req;
  return next(sent).pipe(
    catchError((e: unknown) => {
      if (e instanceof HttpErrorResponse && e.status === 401 && isApi && !isLogin && auth.user()) auth.logout();
      return throwError(() => e);
    }),
  );
};

/** Lets in only a logged-in user of the given types; others go to the login page or their own home page. */
export function roleGuard(...roles: UserRole[]): CanActivateFn {
  return () => {
    const auth = inject(AuthService);
    const router = inject(Router);
    const user = auth.user();
    if (!user) return router.parseUrl('/login');
    return roles.includes(user.role) ? true : router.parseUrl(auth.home());
  };
}

/**
 * Puts a reviewer account in the mode a page needs: the review pages switch to Review mode, Submit Idea to
 * My ideas mode, with a toast so the switch is never silent. Submitter accounts are not affected.
 */
export function modeGuard(mode: WorkMode): CanActivateFn {
  return () => {
    const auth = inject(AuthService);
    if (auth.canReview() && auth.mode() !== mode) {
      auth.setMode(mode);
      inject(ToastService).show(
        mode === 'submit'
          ? 'Switched to My ideas. Your idea goes to the committee like anyone else’s.'
          : 'Switched to Reviewing.',
      );
    }
    return true;
  };
}

/** The login page is only for people who are not logged in. */
export const guestGuard: CanActivateFn = () => {
  const auth = inject(AuthService);
  return auth.user() ? inject(Router).parseUrl(auth.home()) : true;
};
