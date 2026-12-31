import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hashPassword,
  verifyPassword,
  mintPasswordResetToken,
  verifyPasswordResetToken,
  mintEmailVerificationToken,
  verifyEmailVerificationToken,
} from './localAuth.ts';
import { encodeBetterAuthPassword, hashBetterAuthPassword, verifyBetterAuthPassword } from './betterAuthPassword.ts';
import {
  EMAIL_VERIFICATION_CODE_TTL_MS,
  EMAIL_VERIFICATION_MAX_ATTEMPTS,
  createEmailVerificationCodeService,
  generateEmailVerificationCode,
  hashEmailVerificationCode,
  verifyEmailVerificationCodeHash,
  type EmailVerificationCodeRecord,
  type EmailVerificationCodeStore,
} from './emailVerificationCodes.ts';
import {
  buildSignupCheckoutNext,
  isCheckoutNext,
  isSafeInternalNext,
  normalizeSignupIntent,
} from '../../domain/signupIntent.ts';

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

test('Better Auth password bridge verifies legacy scrypt hashes and fails closed on malformed values', async () => {
  const legacy = hashPassword('BridgePassword9!');
  const encoded = encodeBetterAuthPassword(legacy.salt, legacy.hash);
  assert.equal(encoded.startsWith('scrypt-v1$16384$8$1$'), true);
  assert.equal(await verifyBetterAuthPassword('BridgePassword9!', encoded), true);
  assert.equal(await verifyBetterAuthPassword('wrong-password', encoded), false);

  const newlyHashed = await hashBetterAuthPassword('BridgePassword9!');
  assert.equal(await verifyBetterAuthPassword('BridgePassword9!', newlyHashed), true);
  assert.equal(await verifyBetterAuthPassword('BridgePassword9!', 'not-a-hash'), false);
  assert.equal(await verifyBetterAuthPassword('BridgePassword9!', 'scrypt-v1$16384$8$1$bad$bad'), false);
  assert.equal(await verifyBetterAuthPassword('BridgePassword9!', 'scrypt-v1$16384$8$1$' + '00'.repeat(16) + '$' + '00'.repeat(64)), false);
});

test('sign-up intent allowlists plans, cycles and currencies and never builds a checkout path for Free', () => {
  assert.deepEqual(normalizeSignupIntent({}), { plan: 'free', cycle: 'monthly', currency: 'USD' });
  assert.deepEqual(normalizeSignupIntent({ plan: 'TEAM', cycle: 'ANNUAL', currency: 'ngn' }), {
    plan: 'team',
    cycle: 'annual',
    currency: 'NGN',
  });
  // Unknown / non-self-serve values fall back safely instead of being reflected.
  assert.deepEqual(normalizeSignupIntent({ plan: 'enterprise', cycle: 'weekly', currency: 'XYZ' }), {
    plan: 'free',
    cycle: 'monthly',
    currency: 'USD',
  });
  assert.equal(buildSignupCheckoutNext({ plan: 'free', cycle: 'annual', currency: 'NGN' }), null);
  assert.equal(buildSignupCheckoutNext({ plan: 'enterprise' }), null);
  assert.equal(
    buildSignupCheckoutNext({ plan: 'professional', cycle: 'annual', currency: 'ngn' }),
    '/org/checkout?plan=professional&cycle=annual&currency=NGN&onboarding=1',
  );
  assert.equal(
    buildSignupCheckoutNext({ plan: 'team', cycle: 'weekly', currency: 'XYZ' }),
    '/org/checkout?plan=team&cycle=monthly&currency=USD&onboarding=1',
  );
  assert.equal(isCheckoutNext('/org/checkout?plan=team&onboarding=1'), true);
  assert.equal(isCheckoutNext('/auth/sign-in?next=/org/checkout'), false);
});

test('validated next paths reject open-redirect and protocol-relative inputs', () => {
  for (const unsafe of [
    'https://evil.example/steal',
    '//evil.example/steal',
    '/\\evil.example/steal',
    'javascript:alert(1)',
    ' /org/checkout',
    '/org/checkout\r\nLocation: https://evil.example',
    '',
    null,
    undefined,
  ]) {
    assert.equal(isSafeInternalNext(unsafe), false, `expected unsafe next to be rejected: ${String(unsafe)}`);
  }
  assert.equal(isSafeInternalNext('/org/checkout?plan=team&cycle=annual&currency=USD&onboarding=1'), true);
  assert.equal(isSafeInternalNext('/auth/invitation?token=abc'), true);
});

test('verification links embed the paid continuation in the signed token only', () => {
  const previous = process.env['SESSION_SECRET'];
  process.env['SESSION_SECRET'] = 'test-session-secret-with-at-least-32-chars';
  try {
    const next = '/org/checkout?plan=professional&cycle=annual&currency=USD&onboarding=1';
    const token = mintEmailVerificationToken('usr_test', 'member@example.com', 3600, next);
    assert.ok(token);
    const claims = verifyEmailVerificationToken(token!);
    assert.equal(claims?.sub, 'usr_test');
    assert.equal(claims?.next, next);

    // An unsafe continuation is dropped at mint time, never signed.
    const unsafe = mintEmailVerificationToken('usr_test', 'member@example.com', 3600, 'https://evil.example/steal');
    assert.ok(unsafe);
    assert.equal(verifyEmailVerificationToken(unsafe!)?.next, undefined);

    // Tampering with the signed payload breaks verification entirely.
    const [payload, sig] = token!.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({ ...claims, next: 'https://evil.example/steal' }),
      'utf8',
    ).toString('base64url');
    assert.equal(verifyEmailVerificationToken(`${forgedPayload}.${sig}`), null);
    assert.equal(verifyEmailVerificationToken(`${payload}.${sig}x`), null);

    // Tokens without next keep the existing shape for other callers.
    const plain = mintEmailVerificationToken('usr_test', 'member@example.com', 3600);
    assert.ok(plain);
    assert.equal(verifyEmailVerificationToken(plain!)?.next, undefined);
  } finally {
    if (previous === undefined) delete process.env['SESSION_SECRET'];
    else process.env['SESSION_SECRET'] = previous;
  }
});

test('verification code generation uses six digits and HMAC binding to secret, user, email and code', () => {
  assert.equal(generateEmailVerificationCode(() => 7), '000007');
  assert.match(generateEmailVerificationCode(), /^\d{6}$/);

  const secret = 'unit-test-secret';
  const hash = hashEmailVerificationCode({ userId: 'usr_a', email: 'Member@Example.com', code: '123456', secret });
  assert.ok(hash);
  assert.equal(hash!.length, 64);
  assert.notEqual(hash, '123456');
  assert.match(hash!, /^[0-9a-f]{64}$/);
  assert.equal(
    hash,
    hashEmailVerificationCode({ userId: 'usr_a', email: 'member@example.com', code: '123456', secret }),
    'email is normalised before hashing',
  );
  assert.notEqual(hash, hashEmailVerificationCode({ userId: 'usr_b', email: 'member@example.com', code: '123456', secret }));
  assert.notEqual(hash, hashEmailVerificationCode({ userId: 'usr_a', email: 'other@example.com', code: '123456', secret }));
  assert.notEqual(hash, hashEmailVerificationCode({ userId: 'usr_a', email: 'member@example.com', code: '654321', secret }));
  assert.notEqual(hash, hashEmailVerificationCode({ userId: 'usr_a', email: 'member@example.com', code: '123456', secret: 'other-secret' }));
  assert.equal(hashEmailVerificationCode({ userId: 'usr_a', email: 'member@example.com', code: '123456', secret: '' }), null);

  assert.equal(verifyEmailVerificationCodeHash({ userId: 'usr_a', email: 'member@example.com', code: '123456', codeHash: hash!, secret }), true);
  assert.equal(verifyEmailVerificationCodeHash({ userId: 'usr_b', email: 'member@example.com', code: '123456', codeHash: hash!, secret }), false);
  assert.equal(verifyEmailVerificationCodeHash({ userId: 'usr_a', email: 'member@example.com', code: '123457', codeHash: hash!, secret }), false);
  assert.equal(verifyEmailVerificationCodeHash({ userId: 'usr_a', email: 'member@example.com', code: '123456', codeHash: 'not-a-hex-digest', secret }), false);
});

function createMemoryVerificationCodeStore(): EmailVerificationCodeStore & { rows: Map<string, EmailVerificationCodeRecord> } {
  const rows = new Map<string, EmailVerificationCodeRecord>();
  let sequence = 0;
  return {
    rows,
    async issue(input) {
      for (const [key, row] of rows) {
        if (row.userId === input.userId) rows.delete(key);
      }
      const row: EmailVerificationCodeRecord = {
        id: `evc_test_${++sequence}`,
        userId: input.userId,
        email: input.email,
        codeHash: input.codeHash,
        attempts: 0,
        maxAttempts: input.maxAttempts,
        expiresAt: input.expiresAt,
        lastAttemptAt: null,
        consumedAt: null,
        createdAt: input.now,
      };
      rows.set(row.id, row);
      return { ...row };
    },
    async findActive(userId) {
      for (const row of rows.values()) {
        if (row.userId === userId && row.consumedAt === null) return { ...row };
      }
      return null;
    },
    async recordFailedAttempt(id, now, maxAttempts) {
      const row = rows.get(id);
      if (!row || row.consumedAt !== null || row.attempts >= maxAttempts) return null;
      row.attempts += 1;
      row.lastAttemptAt = now;
      return { attempts: row.attempts };
    },
    async consume(id, now) {
      const row = rows.get(id);
      if (!row || row.consumedAt !== null || row.attempts >= row.maxAttempts) return null;
      if (row.expiresAt.getTime() <= now.getTime()) return null;
      row.consumedAt = now;
      row.lastAttemptAt = now;
      return { ...row };
    },
    async invalidateActive(userId, now) {
      let count = 0;
      for (const row of rows.values()) {
        if (row.userId === userId && row.consumedAt === null) {
          row.consumedAt = now;
          count += 1;
        }
      }
      return count;
    },
  };
}

test('verification codes enforce 10-minute TTL, five attempts, single use and resend invalidation', async () => {
  const store = createMemoryVerificationCodeStore();
  let nowMs = Date.UTC(2027, 0, 1, 12, 0, 0);
  let generated = '246810';
  const service = createEmailVerificationCodeService({
    store,
    secret: 'unit-test-secret',
    now: () => new Date(nowMs),
    codeGenerator: () => generated,
  });
  const email = 'Member@Example.com';

  // Issue: 10-minute TTL, normalised email, digest only (plaintext never stored).
  const first = await service.issue('usr_a', email);
  assert.ok(first);
  assert.equal(first!.code, '246810');
  assert.equal(first!.expiresAt.getTime(), nowMs + EMAIL_VERIFICATION_CODE_TTL_MS);
  const active = await store.findActive('usr_a');
  assert.ok(active);
  assert.equal(active!.email, 'member@example.com');
  assert.notEqual(active!.codeHash, '246810');
  assert.equal(active!.codeHash.length, 64);
  assert.equal(active!.attempts, 0);
  assert.equal(active!.maxAttempts, EMAIL_VERIFICATION_MAX_ATTEMPTS);

  // Malformed input and the wrong bound email do not burn attempts.
  assert.deepEqual(await service.verify('usr_a', email, '12ab'), { ok: false, reason: 'invalid' });
  assert.deepEqual(await service.verify('usr_a', 'other@example.com', '246810'), { ok: false, reason: 'invalid' });
  assert.equal((await store.findActive('usr_a'))!.attempts, 0);

  // Five wrong attempts lock the code, even when the next attempt is correct.
  for (let attempt = 0; attempt < EMAIL_VERIFICATION_MAX_ATTEMPTS - 1; attempt += 1) {
    assert.deepEqual(await service.verify('usr_a', email, '000000'), { ok: false, reason: 'invalid' });
  }
  assert.equal((await store.findActive('usr_a'))!.attempts, 4);
  assert.deepEqual(await service.verify('usr_a', email, '000000'), { ok: false, reason: 'locked' });
  assert.equal((await store.findActive('usr_a'))!.attempts, 5);
  assert.deepEqual(await service.verify('usr_a', email, '246810'), { ok: false, reason: 'locked' });

  // Re-issuing (resend) replaces the code and resets the attempt budget.
  generated = '135790';
  const second = await service.issue('usr_a', email);
  assert.ok(second);
  assert.equal(second!.code, '135790');
  assert.equal((await store.findActive('usr_a'))!.attempts, 0);
  assert.deepEqual(await service.verify('usr_a', email, '246810'), { ok: false, reason: 'invalid' });
  assert.deepEqual(await service.verify('usr_a', email, '135790'), { ok: true, userId: 'usr_a' });
  // Single use: the same code cannot verify twice.
  assert.deepEqual(await service.verify('usr_a', email, '135790'), { ok: false, reason: 'invalid' });
  assert.equal(await store.findActive('usr_a'), null);

  // A resend invalidates the previous live code.
  generated = '112233';
  assert.ok(await service.issue('usr_a', email));
  generated = '445566';
  assert.ok(await service.issue('usr_a', email));
  assert.deepEqual(await service.verify('usr_a', email, '112233'), { ok: false, reason: 'invalid' });
  assert.deepEqual(await service.verify('usr_a', email, '445566'), { ok: true, userId: 'usr_a' });

  // Expiry: after the 10-minute TTL the code is rejected and invalidated.
  generated = '778899';
  assert.ok(await service.issue('usr_a', email));
  nowMs += EMAIL_VERIFICATION_CODE_TTL_MS + 1;
  assert.deepEqual(await service.verify('usr_a', email, '778899'), { ok: false, reason: 'expired' });
  assert.equal(await store.findActive('usr_a'), null);

  // A fresh issue after expiry works again.
  generated = '998877';
  assert.ok(await service.issue('usr_a', email));
  assert.deepEqual(await service.verify('usr_a', email, '998877'), { ok: true, userId: 'usr_a' });

  // Invalidate helper (used when the fallback link verifies the email).
  generated = '102030';
  assert.ok(await service.issue('usr_a', email));
  assert.equal(await service.invalidate('usr_a'), 1);
  assert.deepEqual(await service.verify('usr_a', email, '102030'), { ok: false, reason: 'invalid' });
});

test('verification code service fails closed without a signing secret', async () => {
  const store = createMemoryVerificationCodeStore();
  const service = createEmailVerificationCodeService({ store, secret: '', now: () => new Date(), codeGenerator: () => '246810' });
  assert.equal(await service.issue('usr_a', 'member@example.com'), null);
  assert.deepEqual(await service.verify('usr_a', 'member@example.com', '246810'), { ok: false, reason: 'unavailable' });
  assert.equal(store.rows.size, 0);
});
