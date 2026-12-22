import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, mintPasswordResetToken, verifyPasswordResetToken } from './localAuth.ts';

test('password hashing uses unique salts and verifies with constant-time comparison', () => {
  const a = hashPassword('Str0ng!Passw0rd#2026');
  const b = hashPassword('Str0ng!Passw0rd#2026');
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.hash, b.hash);
  assert.equal(verifyPassword('Str0ng!Passw0rd#2026', a.hash, a.salt), true);
  assert.equal(verifyPassword('wrong-password', a.hash, a.salt), false);
  assert.equal(verifyPassword('Str0ng!Passw0rd#2026', null, null), false);
});

test('password reset tokens are signed, expire and reject tampering', () => {
  const previous = process.env['SESSION_SECRET'];
  process.env['SESSION_SECRET'] = 'test-session-secret-with-at-least-32-chars';
  try {
    const token = mintPasswordResetToken('usr_test', 'member@example.com', 60);
    assert.ok(token);
    const claims = verifyPasswordResetToken(token!);
    assert.equal(claims?.sub, 'usr_test');
    assert.equal(claims?.email, 'member@example.com');
    assert.equal(verifyPasswordResetToken(`${token}x`), null);
    assert.equal(verifyPasswordResetToken('not-a-token'), null);
    const expired = mintPasswordResetToken('usr_test', 'member@example.com', -1);
    assert.ok(expired);
    assert.equal(verifyPasswordResetToken(expired!), null);
  } finally {
    if (previous === undefined) delete process.env['SESSION_SECRET'];
    else process.env['SESSION_SECRET'] = previous;
  }
});
