import type { NextFunction, Response } from 'express';
import { requireOrgAdmin, requirePlatformAdmin, type AuthedRequest } from './auth.ts';
import {
  buildCsrfCookie,
  buildSessionCookie,
  issueCsrfToken,
  SESSION_COOKIE_MAX_AGE_SECONDS,
} from '../cookies.ts';
import { SESSION_IDLE_TIMEOUT_SECONDS } from '../sessionTimeout.ts';

/** Centralizes the organization/platform administrator boundary. */
export function requireAdminSurface(surface: 'org' | 'platform') {
  return surface === 'platform' ? requirePlatformAdmin : requireOrgAdmin;
}

/**
 * Re-issue the HttpOnly session cookie and a double-submit CSRF cookie on every
 * administrator surface response. The session token itself is unchanged; only
 * the browser cookie lifetime is refreshed to the session row's remaining life.
 */
export function adminSessionCookie(req: AuthedRequest, res: Response, next: NextFunction): void {
  const actor = req.actor;
  if (!actor) {
    next();
    return;
  }
  // Platform privilege is users.platform_role === 'platform_admin' only; a
  // membership roleKey of platform_admin never refreshes admin-surface cookies.
  const isAdmin =
    actor.role === 'org_admin' ||
    actor.platformRole === 'platform_admin';
  if (!isAdmin) {
    next();
    return;
  }

  if (actor.authSource === 'cookie' && req.sessionToken) {
    const expiresMs = actor.sessionExpiresAt ? new Date(actor.sessionExpiresAt).getTime() : NaN;
    const absoluteRemaining = Number.isFinite(expiresMs)
      ? Math.max(1, Math.floor((expiresMs - Date.now()) / 1000))
      : SESSION_COOKIE_MAX_AGE_SECONDS;
    // The cookie never outlives the idle session timeout: an idle admin
    // surface loses its session cookie at the same moment the server would
    // reject it, and activity re-issues a fresh window on every admin response.
    const maxAgeSeconds = Math.max(1, Math.min(SESSION_COOKIE_MAX_AGE_SECONDS, SESSION_IDLE_TIMEOUT_SECONDS, absoluteRemaining));
    res.append('Set-Cookie', buildSessionCookie(req.sessionToken, { maxAgeSeconds }));
  }
  res.append('Set-Cookie', buildCsrfCookie(issueCsrfToken(req)));
  next();
}
