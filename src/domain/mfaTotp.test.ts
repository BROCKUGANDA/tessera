import test from 'node:test';
import assert from 'node:assert/strict';
import { generateTotpSecret, totpAt, verifyTotp, base32Decode } from './mfaTotp.ts';
import {
  consumeMfaChallenge,
  mintMfaChallenge,
  verifyMfaChallenge,
} from '../server/services/mfaChallenge.ts';

test('TOTP verification returns the matched time step for replay prevention', () => {
  const secret = generateTotpSecret();
  const now = 1_800_000_000_000;
  const code = totpAt(base32Decode(secret.base32), now);
  const result = verifyTotp(secret.base32, code, 1, 30, 6, now);
  assert.equal(result.valid, true);
  assert.equal(result.matchedDriftSteps, 0);
  assert.equal(result.matchedStep, Math.floor(now / 1000 / 30));
  assert.equal(verifyTotp(secret.base32, '000000', 1, 30, 6, now).valid, false);
});

test('MFA challenge tokens are signed, expire, and are single-use', () => {
  process.env['SESSION_SECRET'] = 'test-session-secret-for-mfa-challenge-0123456789';
  try {
    const token = mintMfaChallenge('usr_test');
    assert.ok(token);
    const claims = verifyMfaChallenge(token!);
    assert.equal(claims?.sub, 'usr_test');
    assert.equal(verifyMfaChallenge(`${token}x`), null);
    assert.equal(consumeMfaChallenge(claims!), true);
    assert.equal(consumeMfaChallenge(claims!), false);

    const expired = mintMfaChallenge('usr_test', -1);
    assert.equal(verifyMfaChallenge(expired!), null);
  } finally {
    delete process.env['SESSION_SECRET'];
  }
});

test('MFA challenge cannot be minted or verified without SESSION_SECRET', () => {
  const previous = process.env['SESSION_SECRET'];
  delete process.env['SESSION_SECRET'];
  try {
    assert.equal(mintMfaChallenge('usr_test'), null);
    assert.equal(verifyMfaChallenge('anything.sig'), null);
  } finally {
    if (previous !== undefined) process.env['SESSION_SECRET'] = previous;
  }
});
