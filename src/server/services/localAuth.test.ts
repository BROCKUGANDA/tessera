import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  DEFAULT_SCRYPT_PARAMS,
  LEGACY_SCRYPT_PARAMS,
  PasswordWorkBusyError,
  hashPassword,
  parseScryptHash,
  verifyPassword,
  mintPasswordResetToken,
  verifyPasswordResetToken,
  mintEmailVerificationToken,
  verifyEmailVerificationToken,
} from './localAuth.ts';
import {
  encodeLegacyBetterAuthPassword,
  hashBetterAuthPassword,
  verifyBetterAuthPassword,
} from './betterAuthPassword.ts';
import {
  tryMirrorBetterAuthPasswordToUsers,
  tryUpgradePasswordAfterBetterAuthSignIn,
  upgradePasswordAfterBetterAuthSignIn,
  upgradePasswordAfterLegacySignIn,
  type PasswordCredentialSnapshot,
  type PasswordCredentialStore,
  type PasswordUpgradeDecision,
  type PasswordUpgradeOutcome,
} from './passwordCredentials.ts';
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

const TEST_SCRYPT_PARAMS = { N: 1024, r: 8, p: 1 };
const LEGACY_PASSWORD = 'LegacyPassword9!';
const LEGACY_SALT = '00112233445566778899aabbccddeeff';

/** Produces the exact legacy users.password_hash/salt pair without the current hasher. */
let legacyFixture: { hash: string; salt: string } | null = null;
function getLegacyFixture(): { hash: string; salt: string } {
  if (!legacyFixture) {
    const hash = crypto.scryptSync(LEGACY_PASSWORD, LEGACY_SALT, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
    legacyFixture = { hash, salt: LEGACY_SALT };
  }
  return legacyFixture;
}

/**
 * Non-production override path: harness/CI tests run the valuable formats and
 * queue logic at N=1024 while production defaults stay untouched.
 */
async function withFastScrypt<T>(run: () => Promise<T>): Promise<T> {
  const previousParams = process.env['AUTH_SCRYPT_PARAMS'];
  const previousNodeEnv = process.env['NODE_ENV'];
  process.env['AUTH_SCRYPT_PARAMS'] = '1024,8,1';
  process.env['NODE_ENV'] = 'test';
  try {
    return await run();
  } finally {
    if (previousParams === undefined) delete process.env['AUTH_SCRYPT_PARAMS'];
    else process.env['AUTH_SCRYPT_PARAMS'] = previousParams;
    if (previousNodeEnv === undefined) delete process.env['NODE_ENV'];
    else process.env['NODE_ENV'] = previousNodeEnv;
  }
}

/** In-memory stand-in for the two credential rows so rehash-on-login is testable without Postgres. */
class MemoryCredentialStore implements PasswordCredentialStore {
  userPasswordHash: string | null;
  userPasswordSalt: string | null;
  credentialRowId: string | null;
  credentialPassword: string | null;
  failApply = false;
  mutateCredentialBeforeApply: string | null = null;

  constructor(
    readonly userId: string,
    readonly email: string,
    seed: { userPasswordHash: string | null; userPasswordSalt: string | null; credentialPassword: string | null },
  ) {
    this.userPasswordHash = seed.userPasswordHash;
    this.userPasswordSalt = seed.userPasswordSalt;
    this.credentialPassword = seed.credentialPassword;
    this.credentialRowId = seed.credentialPassword === null ? null : `cred_${userId}`;
  }

  private snapshot(): PasswordCredentialSnapshot {
    return {
      userId: this.userId,
      userPasswordHash: this.userPasswordHash,
      userPasswordSalt: this.userPasswordSalt,
      credentialRowId: this.credentialRowId,
      credentialPassword: this.credentialPassword,
    };
  }

  async readByUserId(userId: string): Promise<PasswordCredentialSnapshot | null> {
    return userId === this.userId ? this.snapshot() : null;
  }

  async readByEmail(email: string): Promise<PasswordCredentialSnapshot | null> {
    return email.trim().toLowerCase() === this.email ? this.snapshot() : null;
  }

  async apply(
    userId: string,
    decide: (current: PasswordCredentialSnapshot | null) => PasswordUpgradeDecision,
  ): Promise<PasswordUpgradeOutcome> {
    if (this.failApply) throw new Error('simulated credential store outage');
    if (userId !== this.userId) throw new Error('unexpected user in memory credential store');
    if (this.mutateCredentialBeforeApply !== null) {
      this.credentialPassword = this.mutateCredentialBeforeApply;
      this.mutateCredentialBeforeApply = null;
    }
    const decision = decide(this.snapshot());
    if (decision.action !== 'write') return { upgraded: false, reason: decision.reason };
    this.userPasswordHash = decision.userPasswordHash;
    this.userPasswordSalt = decision.userPasswordSalt;
    this.credentialPassword = decision.credentialPassword;
    this.credentialRowId ??= `cred_${userId}`;
    return { upgraded: true, reason: decision.outcome };
  }
}

test('password hashing uses unique salts and v2 self-describing hashes verify', async () => {
  const a = await hashPassword('Str0ng!Passw0rd#2026', { params: TEST_SCRYPT_PARAMS });
  const b = await hashPassword('Str0ng!Passw0rd#2026', { params: TEST_SCRYPT_PARAMS });
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.hash, b.hash);
  assert.match(a.hash, /^scrypt-v2\$1024\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.equal(parseScryptHash(a.hash)?.salt, a.salt);
  assert.equal(await verifyPassword('Str0ng!Passw0rd#2026', a.hash, a.salt), true);
  assert.equal(await verifyPassword('Str0ng!Passw0rd#2026', a.hash, null), true, 'self-describing hash does not depend on the salt column');
  assert.equal(await verifyPassword('wrong-password', a.hash, a.salt), false);
  assert.equal(await verifyPassword('Str0ng!Passw0rd#2026', null, null, { params: TEST_SCRYPT_PARAMS }), false);
});

test('production defaults stay OWASP-aligned and AUTH_SCRYPT_PARAMS cannot weaken production', async () => {
  assert.deepEqual({ ...LEGACY_SCRYPT_PARAMS }, { N: 16384, r: 8, p: 1 });
  assert.deepEqual({ ...DEFAULT_SCRYPT_PARAMS }, { N: 32768, r: 8, p: 3 });
  const previousParams = process.env['AUTH_SCRYPT_PARAMS'];
  const previousNodeEnv = process.env['NODE_ENV'];
  try {
    process.env['NODE_ENV'] = 'test';
    process.env['AUTH_SCRYPT_PARAMS'] = '2048,8,1';
    const fast = await hashPassword('OverrideProfile9!');
    assert.deepEqual(parseScryptHash(fast.hash)?.params, { N: 2048, r: 8, p: 1 });
    assert.equal(await verifyPassword('OverrideProfile9!', fast.hash, fast.salt), true);

    process.env['NODE_ENV'] = 'production';
    process.env['AUTH_SCRYPT_PARAMS'] = '1024,8,1';
    const strong = await hashPassword('ProductionProfile9!');
    assert.match(strong.hash, /^scrypt-v2\$32768\$8\$3\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    assert.deepEqual(parseScryptHash(strong.hash)?.params, { ...DEFAULT_SCRYPT_PARAMS });
    assert.equal(await verifyPassword('ProductionProfile9!', strong.hash, strong.salt), true);
  } finally {
    if (previousParams === undefined) delete process.env['AUTH_SCRYPT_PARAMS'];
    else process.env['AUTH_SCRYPT_PARAMS'] = previousParams;
    if (previousNodeEnv === undefined) delete process.env['NODE_ENV'];
    else process.env['NODE_ENV'] = previousNodeEnv;
  }
});

test('bounded scrypt queue rejects excess work instead of piling up', async () => {
  const previous = {
    max: process.env['AUTH_SCRYPT_MAX_CONCURRENCY'],
    queue: process.env['AUTH_SCRYPT_MAX_QUEUE'],
    timeout: process.env['AUTH_SCRYPT_QUEUE_TIMEOUT_MS'],
  };
  process.env['AUTH_SCRYPT_MAX_CONCURRENCY'] = '1';
  process.env['AUTH_SCRYPT_MAX_QUEUE'] = '0';
  process.env['AUTH_SCRYPT_QUEUE_TIMEOUT_MS'] = '5000';
  try {
    const first = hashPassword('QueueFirst9!', { params: TEST_SCRYPT_PARAMS });
    await assert.rejects(
      hashPassword('QueueSecond9!', { params: TEST_SCRYPT_PARAMS }),
      (error: unknown) => error instanceof PasswordWorkBusyError && error.reason === 'queue-full',
    );
    const { hash } = await first;
    assert.equal(parseScryptHash(hash)?.version, 2);
  } finally {
    if (previous.max === undefined) delete process.env['AUTH_SCRYPT_MAX_CONCURRENCY'];
    else process.env['AUTH_SCRYPT_MAX_CONCURRENCY'] = previous.max;
    if (previous.queue === undefined) delete process.env['AUTH_SCRYPT_MAX_QUEUE'];
    else process.env['AUTH_SCRYPT_MAX_QUEUE'] = previous.queue;
    if (previous.timeout === undefined) delete process.env['AUTH_SCRYPT_QUEUE_TIMEOUT_MS'];
    else process.env['AUTH_SCRYPT_QUEUE_TIMEOUT_MS'] = previous.timeout;
  }
});

test('legacy hex users.password_hash + salt verifies and malformed or unknown formats fail closed', async () => {
  const legacy = getLegacyFixture();
  // { params: TEST } only shortens the post-legacy padding work in tests; the
  // legacy derivation itself is always the frozen N=16384,r=8,p=1 profile.
  assert.equal(await verifyPassword(LEGACY_PASSWORD, legacy.hash, legacy.salt, { params: TEST_SCRYPT_PARAMS }), true);
  assert.equal(await verifyPassword('wrong-password', legacy.hash, legacy.salt, { params: TEST_SCRYPT_PARAMS }), false);
  assert.equal(await verifyPassword(LEGACY_PASSWORD, legacy.hash.toUpperCase(), legacy.salt, { params: TEST_SCRYPT_PARAMS }), true);
  assert.equal(await verifyPassword(LEGACY_PASSWORD, null, null, { params: TEST_SCRYPT_PARAMS }), false);

  const zeroSalt = '00'.repeat(16);
  const zeroHash = '00'.repeat(64);
  const malformed: Array<[string | null, string | null]> = [
    ['', null],
    ['not-a-hash', null],
    ['zz'.repeat(64), legacy.salt],
    [legacy.hash.slice(0, -2), legacy.salt],
    [legacy.hash, null],
    [legacy.hash, 'not-a-salt'],
    ['scrypt-v1$16384$8$1$bad$bad', null],
    [`scrypt-v2$1024$8$1$${zeroSalt}$${zeroHash}`, null],
    [`scrypt-v2$999$8$1$${zeroSalt}$${zeroHash}`, null],
    [`scrypt-v2$1073741824$8$1$${zeroSalt}$${zeroHash}`, null],
    [`scrypt-v2$262144$32$1$${zeroSalt}$${zeroHash}`, null],
    [`scrypt-v2$65536$8$9$${zeroSalt}$${zeroHash}`, null],
    [`scrypt-v2$1024$8$1$${zeroSalt}$${'ab'.repeat(63)}`, null],
    [`scrypt-v3$1024$8$1$${zeroSalt}$${zeroHash}`, null],
    ['$argon2id$v=19$m=65536,t=3,p=4$c2FsdA$aGFzaA', null],
  ];
  for (const [badHash, badSalt] of malformed) {
    assert.equal(
      await verifyPassword('Str0ng!Passw0rd#2026', badHash, badSalt, { params: TEST_SCRYPT_PARAMS }),
      false,
      `malformed/unknown hash must fail closed: ${String(badHash).slice(0, 48)}`,
    );
  }

  // Default (production) options also exercise post-legacy timing padding.
  assert.equal(await verifyPassword(LEGACY_PASSWORD, legacy.hash, legacy.salt), true);
});

test('legacy sign-in rehash upgrades users and Better Auth credential in one transaction', async () => {
  const legacy = getLegacyFixture();
  const store = new MemoryCredentialStore('usr_rehash', 'rehash@example.com', {
    userPasswordHash: legacy.hash,
    userPasswordSalt: legacy.salt,
    credentialPassword: encodeLegacyBetterAuthPassword(legacy.salt, legacy.hash),
  });
  const outcome = await withFastScrypt(() =>
    upgradePasswordAfterLegacySignIn(
      { userId: store.userId, password: LEGACY_PASSWORD, verifiedUserHash: legacy.hash, verifiedUserSalt: legacy.salt },
      store,
    ),
  );
  assert.deepEqual(outcome, { upgraded: true, reason: 'upgraded' });
  const upgraded = parseScryptHash(store.userPasswordHash);
  assert.equal(upgraded?.version, 2);
  assert.notEqual(store.userPasswordHash, legacy.hash);
  assert.equal(store.credentialPassword, store.userPasswordHash, 'both stores hold the same v2 hash');
  assert.equal(store.userPasswordSalt, upgraded?.salt);
  assert.equal(await verifyPassword(LEGACY_PASSWORD, store.userPasswordHash, store.userPasswordSalt), true);
  assert.equal(await verifyPassword(LEGACY_PASSWORD, store.credentialPassword, null), true);
  assert.equal(await verifyPassword('wrong-password', store.userPasswordHash, store.userPasswordSalt), false);

  // The next login sees the current format and does not rehash again.
  const again = await withFastScrypt(() =>
    upgradePasswordAfterLegacySignIn(
      {
        userId: store.userId,
        password: LEGACY_PASSWORD,
        verifiedUserHash: store.userPasswordHash,
        verifiedUserSalt: store.userPasswordSalt,
      },
      store,
    ),
  );
  assert.deepEqual(again, { upgraded: false, reason: 'already-current' });
});

test('legacy sign-in rehash repairs a missing credential row and refuses a changed credential', async () => {
  const legacy = getLegacyFixture();
  const missingStore = new MemoryCredentialStore('usr_missing_cred', 'missing@example.com', {
    userPasswordHash: legacy.hash,
    userPasswordSalt: legacy.salt,
    credentialPassword: null,
  });
  const repaired = await withFastScrypt(() =>
    upgradePasswordAfterLegacySignIn(
      { userId: missingStore.userId, password: LEGACY_PASSWORD, verifiedUserHash: legacy.hash, verifiedUserSalt: legacy.salt },
      missingStore,
    ),
  );
  assert.deepEqual(repaired, { upgraded: true, reason: 'upgraded' });
  assert.equal(missingStore.credentialPassword, missingStore.userPasswordHash);
  assert.equal(missingStore.credentialRowId, 'cred_usr_missing_cred');

  // A credential that moved to a different password must never be overwritten.
  const changedLegacyHash = `${legacy.hash.startsWith('0') ? '1' : '0'}${legacy.hash.slice(1)}`;
  const driftedStore = new MemoryCredentialStore('usr_drift', 'drift@example.com', {
    userPasswordHash: legacy.hash,
    userPasswordSalt: legacy.salt,
    credentialPassword: encodeLegacyBetterAuthPassword(legacy.salt, changedLegacyHash),
  });
  const drifted = await withFastScrypt(() =>
    upgradePasswordAfterLegacySignIn(
      { userId: driftedStore.userId, password: LEGACY_PASSWORD, verifiedUserHash: legacy.hash, verifiedUserSalt: legacy.salt },
      driftedStore,
    ),
  );
  assert.deepEqual(drifted, { upgraded: false, reason: 'credential-changed' });
  assert.equal(driftedStore.userPasswordHash, legacy.hash);
  assert.equal(driftedStore.userPasswordSalt, legacy.salt);
});

test('Better Auth sign-in rehashes legacy v1 credentials and syncs drifted rollback columns', async () => {
  const legacy = getLegacyFixture();
  const v1 = encodeLegacyBetterAuthPassword(legacy.salt, legacy.hash);
  const legacyStore = new MemoryCredentialStore('usr_ba_legacy', 'ba-legacy@example.com', {
    userPasswordHash: legacy.hash,
    userPasswordSalt: legacy.salt,
    credentialPassword: v1,
  });
  const upgraded = await withFastScrypt(() =>
    upgradePasswordAfterBetterAuthSignIn({ email: 'BA-Legacy@Example.com', password: LEGACY_PASSWORD }, legacyStore),
  );
  assert.deepEqual(upgraded, { upgraded: true, reason: 'upgraded' });
  assert.equal(legacyStore.credentialPassword, legacyStore.userPasswordHash);
  assert.equal(parseScryptHash(legacyStore.credentialPassword)?.version, 2);
  assert.equal(await verifyPassword(LEGACY_PASSWORD, legacyStore.credentialPassword, null), true);
  assert.equal(await verifyPassword(LEGACY_PASSWORD, legacyStore.userPasswordHash, legacyStore.userPasswordSalt), true);

  await withFastScrypt(async () => {
    const current = await hashPassword('BetterAuthCurrent9!');
    const syncStore = new MemoryCredentialStore('usr_ba_sync', 'ba-sync@example.com', {
      userPasswordHash: legacy.hash,
      userPasswordSalt: legacy.salt,
      credentialPassword: current.hash,
    });
    const synced = await upgradePasswordAfterBetterAuthSignIn({ email: 'ba-sync@example.com', password: 'BetterAuthCurrent9!' }, syncStore);
    assert.deepEqual(synced, { upgraded: true, reason: 'synced' });
    assert.equal(syncStore.userPasswordHash, current.hash, 'users columns are copied from the current credential');
    assert.equal(syncStore.userPasswordSalt, current.salt);
    assert.equal(syncStore.credentialPassword, current.hash);

    const again = await upgradePasswordAfterBetterAuthSignIn({ email: 'ba-sync@example.com', password: 'BetterAuthCurrent9!' }, syncStore);
    assert.deepEqual(again, { upgraded: false, reason: 'already-current' });
  });
});

test('rehash-on-login never overwrites a credential changed after the password was verified', async () => {
  const legacy = getLegacyFixture();
  const v1 = encodeLegacyBetterAuthPassword(legacy.salt, legacy.hash);
  const other = await withFastScrypt(() => hashPassword('OtherPassword9!'));

  const legacyStore = new MemoryCredentialStore('usr_race', 'race@example.com', {
    userPasswordHash: legacy.hash,
    userPasswordSalt: legacy.salt,
    credentialPassword: v1,
  });
  legacyStore.mutateCredentialBeforeApply = other.hash;
  const legacyOutcome = await withFastScrypt(() =>
    upgradePasswordAfterLegacySignIn(
      { userId: legacyStore.userId, password: LEGACY_PASSWORD, verifiedUserHash: legacy.hash, verifiedUserSalt: legacy.salt },
      legacyStore,
    ),
  );
  assert.deepEqual(legacyOutcome, { upgraded: false, reason: 'credential-changed' });
  assert.equal(legacyStore.credentialPassword, other.hash);
  assert.equal(legacyStore.userPasswordHash, legacy.hash, 'users row stays untouched when the credential moved on');
  assert.equal(legacyStore.userPasswordSalt, legacy.salt);

  const baStore = new MemoryCredentialStore('usr_race_ba', 'race-ba@example.com', {
    userPasswordHash: legacy.hash,
    userPasswordSalt: legacy.salt,
    credentialPassword: v1,
  });
  baStore.mutateCredentialBeforeApply = other.hash;
  const baOutcome = await withFastScrypt(() =>
    upgradePasswordAfterBetterAuthSignIn({ email: 'race-ba@example.com', password: LEGACY_PASSWORD }, baStore),
  );
  assert.deepEqual(baOutcome, { upgraded: false, reason: 'credential-changed' });
  assert.equal(baStore.credentialPassword, other.hash);
  assert.equal(baStore.userPasswordHash, legacy.hash);
});

test('post-sign-in upgrade failures are swallowed and never log plaintext or hash material', async () => {
  const legacy = getLegacyFixture();
  const v1 = encodeLegacyBetterAuthPassword(legacy.salt, legacy.hash);
  const password = 'NeverLogThisPlaintext!42';
  const store = new MemoryCredentialStore('usr_log', 'log@example.com', {
    userPasswordHash: legacy.hash,
    userPasswordSalt: legacy.salt,
    credentialPassword: v1,
  });
  store.failApply = true;
  const logs: string[] = [];
  const originalError = console.error;
  const originalWarn = console.warn;
  console.error = (...args: unknown[]) => {
    logs.push(args.map((value) => String(value)).join(' '));
  };
  console.warn = (...args: unknown[]) => {
    logs.push(args.map((value) => String(value)).join(' '));
  };
  try {
    // A rehash storage failure must not reject the caller (the login already succeeded).
    await withFastScrypt(() => tryUpgradePasswordAfterBetterAuthSignIn('log@example.com', password));
    await tryMirrorBetterAuthPasswordToUsers({ providerId: 'credential', userId: 'usr_log', password: 'AlsoNeverLogThis!42' });
  } finally {
    console.error = originalError;
    console.warn = originalWarn;
  }
  const allLogs = logs.join('\n');
  assert.equal(logs.length > 0, true, 'upgrade failures should be logged');
  assert.equal(allLogs.includes(password), false, 'plaintext password must never be logged');
  assert.equal(allLogs.includes('AlsoNeverLogThis!42'), false, 'unrecognized credential material must never be logged');
  assert.equal(allLogs.includes(legacy.hash), false, 'legacy hash material must never be logged');
  assert.equal(allLogs.includes(v1), false, 'legacy credential string must never be logged');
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

test('Better Auth bridge round-trips v2, verifies legacy v1 and fails closed on malformed values', async () => {
  const newlyHashed = await hashBetterAuthPassword('BridgePassword9!', { params: TEST_SCRYPT_PARAMS });
  assert.match(newlyHashed, /^scrypt-v2\$1024\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.equal(await verifyBetterAuthPassword('BridgePassword9!', newlyHashed), true);
  assert.equal(await verifyBetterAuthPassword('wrong-password', newlyHashed), false);

  // Pre-2027 rows were backfilled as scrypt-v1$16384$8$1$<saltHex>$<hashHex>.
  const legacy = getLegacyFixture();
  const encoded = encodeLegacyBetterAuthPassword(legacy.salt, legacy.hash);
  assert.equal(encoded.startsWith('scrypt-v1$16384$8$1$'), true);
  assert.equal(await verifyBetterAuthPassword(LEGACY_PASSWORD, encoded, { params: TEST_SCRYPT_PARAMS }), true);
  assert.equal(await verifyBetterAuthPassword('wrong-password', encoded, { params: TEST_SCRYPT_PARAMS }), false);

  const zeroSalt = '00'.repeat(16);
  const zeroHash = '00'.repeat(64);
  const malformed = [
    'not-a-hash',
    'scrypt-v1$16384$8$1$bad$bad',
    `scrypt-v1$16384$8$1$${zeroSalt}$${zeroHash}`,
    `scrypt-v2$1024$8$1$${zeroSalt}$${zeroHash}`,
    `scrypt-v3$1024$8$1$${zeroSalt}$${zeroHash}`,
    `scrypt-v2$2$8$1$${zeroSalt}$${zeroHash}`,
    `scrypt-v2$1024$8$1$${zeroSalt}$${'00'.repeat(63)}`,
  ];
  for (const bad of malformed) {
    assert.equal(await verifyBetterAuthPassword('BridgePassword9!', bad, { params: TEST_SCRYPT_PARAMS }), false, `malformed accepted: ${bad.slice(0, 48)}`);
  }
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
