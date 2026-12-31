import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildClearCsrfCookie,
  buildClearSessionCookie,
  buildCsrfCookie,
  buildSessionCookie,
  csrfHeaderMatchesCookie,
  issueCsrfToken,
  parseCookies,
  SESSION_COOKIE_NAME,
} from './cookies.ts';

test('parseCookies decodes cookie values and tolerates malformed encoding', () => {
  assert.deepEqual(parseCookies('tessera_session=abc%2Edef; refc_1=1; empty='), {
    tessera_session: 'abc.def',
    refc_1: '1',
    empty: '',
  });
  assert.deepEqual(parseCookies('bad=%E0%A4%A'), { bad: '%E0%A4%A' });
  assert.deepEqual(parseCookies(undefined), {});
});

test('buildSessionCookie emits HttpOnly SameSite=Lax cookie and production Secure attribute', () => {
  const dev = buildSessionCookie('token-123', { secure: false });
  assert.equal(SESSION_COOKIE_NAME, 'tessera_session');
  assert.ok(dev.startsWith('tessera_session=token-123; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800'));
  assert.ok(!dev.includes('; Secure'));
  const prod = buildSessionCookie('token-123', { secure: true });
  assert.ok(prod.endsWith('; Secure'));
});

test('CSRF token is reused from an existing cookie and matched with timing-safe comparison', () => {
  const token = 'a'.repeat(32);
  const req = { headers: { cookie: `tessera_csrf=${token}`, 'x-csrf-token': token } };
  assert.equal(issueCsrfToken(req), token);
  assert.equal(csrfHeaderMatchesCookie(req), true);
  assert.equal(csrfHeaderMatchesCookie({ headers: { cookie: `tessera_csrf=${token}`, 'x-csrf-token': `${token}b` } }), false);
  assert.equal(csrfHeaderMatchesCookie({ headers: { cookie: 'other=1', 'x-csrf-token': token } }), false);
});

test('buildCsrfCookie is readable by the SPA and cleared on logout', () => {
  const cookie = buildCsrfCookie('csrf-token', { secure: true });
  assert.ok(cookie.startsWith('tessera_csrf=csrf-token; Path=/; SameSite=Lax; Max-Age=604800'));
  assert.ok(!cookie.includes('HttpOnly'));
  assert.ok(cookie.endsWith('; Secure'));
  assert.ok(buildClearCsrfCookie({ secure: true }).startsWith('tessera_csrf=; Path=/; SameSite=Lax; Max-Age=0'));
});

test('buildClearSessionCookie expires the session cookie', () => {
  const cleared = buildClearSessionCookie({ secure: true });
  assert.ok(cleared.startsWith('tessera_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'));
  assert.ok(cleared.includes('Expires=Thu, 01 Jan 1970 00:00:00 GMT'));
  assert.ok(cleared.endsWith('; Secure'));
});
