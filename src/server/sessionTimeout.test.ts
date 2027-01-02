
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Response } from 'express';
import {
  appendTimeoutClearCookies,
  idleCappedMaxAgeSeconds,
  idleRemainingSeconds,
  isSessionIdle,
  SESSION_IDLE_TIMEOUT_SECONDS,
  SESSION_TIMEOUT_CODE,
  SESSION_TIMEOUT_ERROR,
} from './sessionTimeout.ts';

test('idle timeout defaults to 30 minutes within bounds', () => {
  assert.equal(SESSION_IDLE_TIMEOUT_SECONDS, 1800);
  assert.ok(SESSION_TIMEOUT_ERROR.includes('timed out'));
  assert.equal(SESSION_TIMEOUT_CODE, 'SESSION_TIMEOUT');
});

test('isSessionIdle fails closed on unknown clocks and open on stale ones', () => {
  assert.equal(isSessionIdle(null), false);
  assert.equal(isSessionIdle(undefined), false);
  assert.equal(isSessionIdle(new Date()), false);
  const stale = new Date(Date.now() - (SESSION_IDLE_TIMEOUT_SECONDS * 1000 + 1));
  assert.equal(isSessionIdle(stale), true);
  assert.equal(isSessionIdle(stale.toISOString()), true);
  const fresh = new Date(Date.now() - 1000);
  assert.equal(isSessionIdle(fresh), false);
});

test('idleRemainingSeconds clamps to the idle window', () => {
  const now = Date.now();
  const fresh = new Date(now).toISOString();
  assert.equal(idleRemainingSeconds(fresh, now), SESSION_IDLE_TIMEOUT_SECONDS);
  const half = new Date(now - (SESSION_IDLE_TIMEOUT_SECONDS * 500)).toISOString();
  const remaining = idleRemainingSeconds(half, now);
  assert.ok(remaining > 0 && remaining < SESSION_IDLE_TIMEOUT_SECONDS);
  assert.equal(idleRemainingSeconds(null, now), SESSION_IDLE_TIMEOUT_SECONDS);
  const overdue = new Date(now - (SESSION_IDLE_TIMEOUT_SECONDS * 1000 + 5000)).toISOString();
  assert.equal(idleRemainingSeconds(overdue, now), 0);
});

test('idleCappedMaxAgeSeconds never exceeds the idle window', () => {
  assert.equal(idleCappedMaxAgeSeconds(604800), SESSION_IDLE_TIMEOUT_SECONDS);
  assert.equal(idleCappedMaxAgeSeconds(60), 60);
  assert.equal(idleCappedMaxAgeSeconds(0), 1);
  assert.ok(idleCappedMaxAgeSeconds(Number.NaN) >= 1);
});

test('appendTimeoutClearCookies clears session, CSRF and better-auth cookies', () => {
  const setCookies: string[] = [];
  const res = {
    append(name: string, value: string) {
      setCookies.push(`${name}=${value}`);
      return this;
    },
  } as unknown as Response;
  appendTimeoutClearCookies(res, ['__Secure-better-auth.session_token']);
  const joined = setCookies.join('\n');
  assert.ok(joined.includes('tessera_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'));
  assert.ok(joined.includes('tessera_csrf=; Path=/; SameSite=Lax; Max-Age=0'));
  assert.ok(joined.includes('__Secure-better-auth.session_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'));
});
