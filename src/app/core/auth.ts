import { inject } from '@angular/core';
import { HttpErrorResponse, type HttpInterceptorFn } from '@angular/common/http';
import { Router, type CanActivateFn } from '@angular/router';
import { catchError, throwError } from 'rxjs';
import { AuthService, type UserRole } from './auth.service';
import { API_BASE } from './api.service';

/** Sends the login token with every API call; a 401 (expired or invalid token) logs the user out. */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService);
  const token = auth.token();
  const isApi = req.url.startsWith(API_BASE);
  const isLogin = req.url.startsWith(`${API_BASE}/auth/`);
  const sent = token && isApi && !isLogin ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } }) : req;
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

/** The login page is only for people who are not logged in. */
export const guestGuard: CanActivateFn = () => {
  const auth = inject(AuthService);
  return auth.user() ? inject(Router).parseUrl(auth.home()) : true;
};
