import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildClearSessionCookie,
  buildSessionCookie,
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

test('buildClearSessionCookie expires the session cookie', () => {
  const cleared = buildClearSessionCookie({ secure: true });
  assert.ok(cleared.startsWith('tessera_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'));
  assert.ok(cleared.includes('Expires=Thu, 01 Jan 1970 00:00:00 GMT'));
  assert.ok(cleared.endsWith('; Secure'));
});
