
import type { Response } from 'express';
import { readBoundedIntEnv } from '../db/index.ts';
import { buildClearCsrfCookie, buildClearSessionCookie, SESSION_COOKIE_MAX_AGE_SECONDS } from './cookies.ts';

/**
 * Idle session timeout. A session that sees no authenticated request for this
 * window is treated as timed out even when its absolute expiry (cookie /
 * better-auth expiresAt) is still in the future. Operators tune it with
 * SESSION_IDLE_TIMEOUT_SECONDS; the fallback is 30 minutes, clamped to
 * [60s, 24h] so a typo cannot lock everyone out or disable the timeout.
 */
export const SESSION_IDLE_TIMEOUT_SECONDS = readBoundedIntEnv('SESSION_IDLE_TIMEOUT_SECONDS', 1800, 60, 86_400);

/** How often an active session's activity clock may be persisted (seconds). */
export const SESSION_IDLE_TOUCH_INTERVAL_SECONDS = 60;

export const SESSION_TIMEOUT_ERROR = 'Your session timed out due to inactivity. Please sign in again.';
export const SESSION_TIMEOUT_CODE = 'SESSION_TIMEOUT';

function toTime(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  const ms = date.getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function sessionIdleMs(now = Date.now()): number {
  return SESSION_IDLE_TIMEOUT_SECONDS * 1000;
}

/** True when the session's last activity is older than the idle timeout. */
export function isSessionIdle(
  lastActiveAt: Date | string | null | undefined,
  now: number = Date.now(),
): boolean {
  const active = toTime(lastActiveAt);
  if (active === null) return false;
  return now - active > SESSION_IDLE_TIMEOUT_SECONDS * 1000;
}

/** Wall-clock deadline after which the session counts as idle (null when unknown). */
export function idleDeadlineAt(lastActiveAt: Date | string | null | undefined): Date | null {
  const active = toTime(lastActiveAt);
  if (active === null) return null;
  return new Date(active + SESSION_IDLE_TIMEOUT_SECONDS * 1000);
}

/** Seconds left before the idle timeout, clamped to [0, idle window]. */
export function idleRemainingSeconds(lastActiveAt: Date | string | null | undefined, now: number = Date.now()): number {
  const deadline = idleDeadlineAt(lastActiveAt);
  if (!deadline) return SESSION_IDLE_TIMEOUT_SECONDS;
  return Math.max(0, Math.min(SESSION_IDLE_TIMEOUT_SECONDS, Math.floor((deadline.getTime() - now) / 1000)));
}

/**
 * Cookie Max-Age cap so a browser cookie never outlives the idle timeout: the
 * cookie is re-issued on activity (sliding), so an idle browser drops it at
 * the same moment the server would reject the session.
 */
export function idleCappedMaxAgeSeconds(absoluteRemainingSeconds: number, now: number = Date.now()): number {
  const idle = SESSION_IDLE_TIMEOUT_SECONDS;
  const remainingAbsolute = Number.isFinite(absoluteRemainingSeconds) ? Math.max(1, Math.floor(absoluteRemainingSeconds)) : SESSION_COOKIE_MAX_AGE_SECONDS;
  return Math.max(1, Math.min(idle, remainingAbsolute, SESSION_COOKIE_MAX_AGE_SECONDS));
}

/** Clears every auth cookie on a timed-out response (session, CSRF, better-auth). */
export function appendTimeoutClearCookies(res: Response, betterAuthCookieNames: readonly string[]): void {
  try {
    res.append('Set-Cookie', buildClearSessionCookie());
  } catch {
    // Response already committed; cookie clearing is best-effort.
  }
  try {
    res.append('Set-Cookie', buildClearCsrfCookie());
  } catch {
    // Ignore committed-response failures.
  }
  const secure = process.env['NODE_ENV'] === 'production';
  for (const name of betterAuthCookieNames) {
    if (!name) continue;
    try {
      res.append(
        'Set-Cookie',
        `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secure ? '; Secure' : ''}`,
      );
    } catch {
      // Ignore committed-response failures.
    }
  }
}
