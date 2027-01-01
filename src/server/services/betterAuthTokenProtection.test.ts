import test from 'node:test';
import assert from 'node:assert/strict';
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import {
  BETTER_AUTH_TOKEN_ENVELOPE_PREFIX,
  decryptBetterAuthToken,
  encryptBetterAuthToken,
  isBetterAuthTokenEnvelope,
  protectBetterAuthTokenStorage,
} from './betterAuthTokenProtection.ts';

const SECRET = 'token-protection-test-secret-0123456789abcdef';
const ORIGIN = 'http://localhost:3000';
const BASE = `${ORIGIN}/api/auth`;
const SESSION_COOKIE = 'better-auth.session_token';

// ── Crypto unit tests ────────────────────────────────────────────────────────

test('token envelopes are deterministic, authenticated and bound to model.field and secret', () => {
  const plaintext = 'aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW';
  const first = encryptBetterAuthToken(plaintext, 'session', 'token', SECRET);
  const second = encryptBetterAuthToken(plaintext, 'session', 'token', SECRET);

  assert.equal(first, second, 'same token must map to the same ciphertext for lookup equality');
  assert.ok(first.startsWith(BETTER_AUTH_TOKEN_ENVELOPE_PREFIX));
  assert.equal(isBetterAuthTokenEnvelope(first), true);
  assert.equal(isBetterAuthTokenEnvelope(plaintext), false);
  assert.equal(first.includes(plaintext), false);
  assert.equal(decryptBetterAuthToken(first, 'session', 'token', SECRET), plaintext);

  const otherToken = encryptBetterAuthToken(`${plaintext}x`, 'session', 'token', SECRET);
  assert.notEqual(first, otherToken);

  // AAD binds the ciphertext to its column: moving it to another field/model fails.
  assert.throws(() => decryptBetterAuthToken(first, 'session', 'refreshToken', SECRET), /could not be decrypted/);
  assert.throws(() => decryptBetterAuthToken(first, 'account', 'token', SECRET), /could not be decrypted/);
  // Key is derived from the secret: a different secret fails closed.
  assert.throws(
    () => decryptBetterAuthToken(first, 'session', 'token', 'another-secret-0123456789abcdef0123456789abcdef'),
    /could not be decrypted/,
  );
  // Tampering with the payload fails authentication.
  const raw = Buffer.from(first.slice(BETTER_AUTH_TOKEN_ENVELOPE_PREFIX.length), 'base64url');
  raw[raw.length - 1] ^= 0xff;
  const tampered = `${BETTER_AUTH_TOKEN_ENVELOPE_PREFIX}${raw.toString('base64url')}`;
  assert.throws(() => decryptBetterAuthToken(tampered, 'session', 'token', SECRET), /could not be decrypted/);
  assert.throws(() => decryptBetterAuthToken('not-an-envelope', 'session', 'token', SECRET), /Unsupported/);
});

test('missing secret is a configuration error rather than a silent plaintext fallback', async () => {
  for (const secret of ['', undefined]) {
    const adapter = protectBetterAuthTokenStorage(memoryAdapter({}), { secret })({} as never);
    await assert.rejects(
      () => adapter.findOne({ model: 'session', where: [] } as never),
      /BETTER_AUTH_SECRET or SESSION_SECRET/,
    );
    await assert.rejects(
      () => adapter.create({ model: 'session', data: { token: 'raw-token' } } as never),
      /BETTER_AUTH_SECRET or SESSION_SECRET/,
    );
  }
});

// ── Better Auth integration harness (real Better Auth + in-memory adapter) ───

interface Harness {
  db: Record<string, any[]>;
  auth: any;
  call: (path: string, init?: { method?: string; cookie?: string; body?: unknown }) => Promise<Response>;
  cookiePair: (res: Response) => string | null;
  signUp: (email: string) => Promise<Response>;
  signIn: (email: string) => Promise<{ res: Response; body: any; cookie: string; row: any }>;
  latestSession: (beforeIds: Set<string>) => any;
}

function createHarness(): Harness {
  const db: Record<string, any[]> = {
    users: [],
    better_auth_session: [],
    better_auth_account: [],
    better_auth_verification: [],
  };
  const auth: any = betterAuth({
    appName: 'TesseraTokenProtectionTest',
    baseURL: ORIGIN,
    basePath: '/api/auth',
    secret: SECRET,
    trustedOrigins: [ORIGIN],
    telemetry: { enabled: false },
    rateLimit: { enabled: false },
    // Mirror the production config shape: native joins + mapped model names.
    advanced: { database: { joins: true } },
    database: protectBetterAuthTokenStorage(memoryAdapter(db), { secret: SECRET }),
    user: { modelName: 'users', fields: { name: 'displayName' } },
    session: {
      modelName: 'better_auth_session',
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      cookieCache: { enabled: false },
    },
    account: { modelName: 'better_auth_account' },
    verification: { modelName: 'better_auth_verification' },
    emailAndPassword: {
      enabled: true,
      // Match the app: sign-up itself does not mint a session (our custom
      // /api/public/auth/sign-up provisions the workspace first). Tests sign in
      // explicitly so session counts are unambiguous.
      autoSignIn: false,
      requireEmailVerification: false,
      minPasswordLength: 8,
      maxPasswordLength: 200,
    },
  });

  const setCookiesFrom = (res: Response): string[] => {
    const headers = res.headers as Headers & { getSetCookie?: () => string[] };
    return typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  };
  const cookiePair = (res: Response): string | null => {
    const hit = setCookiesFrom(res).find((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`));
    return hit ? hit.split(';')[0] : null;
  };
  const call = async (path: string, init: { method?: string; cookie?: string; body?: unknown } = {}) => {
    const headers: Record<string, string> = { origin: ORIGIN };
    if (init.cookie) headers['cookie'] = init.cookie;
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    return auth.handler(
      new Request(`${BASE}${path}`, {
        method: init.method ?? 'GET',
        headers,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      }),
    );
  };
  const signUp = (email: string) =>
    call('/sign-up/email', {
      method: 'POST',
      body: { email, password: 'Str0ng!Passw0rd#2026', name: 'Token Test User' },
    });
  const latestSession = (beforeIds: Set<string>) => {
    const row = db.better_auth_session.find((candidate) => !beforeIds.has(candidate.id));
    assert.ok(row, 'expected a new session row');
    return row;
  };
  const signIn = async (email: string) => {
    const beforeIds = new Set(db.better_auth_session.map((row) => row.id));
    const res = await call('/sign-in/email', {
      method: 'POST',
      body: { email, password: 'Str0ng!Passw0rd#2026' },
    });
    const body = await res.json();
    const cookie = cookiePair(res);
    assert.equal(res.status, 200, `sign-in failed: ${JSON.stringify(body)}`);
    assert.ok(cookie, 'sign-in must set the session cookie');
    assert.equal(typeof body.token, 'string');
    return { res, body, cookie, row: latestSession(beforeIds) };
  };
  return { db, auth, call, cookiePair, signUp, signIn, latestSession };
}

function assertNoPlaintext(db: Record<string, any[]>, rawToken: string): void {
  assert.equal(JSON.stringify(db.better_auth_session).includes(rawToken), false, 'raw session token leaked into DB state');
  for (const row of db.better_auth_session) {
    assert.equal(isBetterAuthTokenEnvelope(row.token), true, 'every session token should be encrypted at rest');
  }
}

// ── Session lifecycle tests ──────────────────────────────────────────────────

test('session creation stores ciphertext while the cookie and getSession keep the raw token', async () => {
  const h = createHarness();
  const up = await h.signUp('create@example.com');
  assert.equal(up.status, 200);
  assert.equal(h.db.better_auth_session.length, 0, 'sign-up is configured not to create a session');
  const signedIn = await h.signIn('create@example.com');
  const upBody = signedIn.body;
  const cookie = signedIn.cookie;
  assert.equal(typeof upBody.token, 'string');

  assert.equal(h.db.better_auth_session.length, 1);
  const row = signedIn.row;
  assert.equal(isBetterAuthTokenEnvelope(row.token), true);
  assert.notEqual(row.token, upBody.token);
  assertNoPlaintext(h.db, upBody.token);

  // The signed cookie still carries the raw token, not the stored ciphertext.
  const cookieValue = decodeURIComponent(cookie.split('=').slice(1).join('='));
  assert.equal(cookieValue.includes(upBody.token), true, 'cookie must carry the raw token');
  assert.equal(cookieValue.includes(row.token), false, 'cookie must not carry the stored ciphertext');

  const got = await h.call('/get-session', { cookie });
  const gotBody = await got.json();
  assert.equal(gotBody.user.email, 'create@example.com');
  assert.equal(gotBody.session.token, upBody.token, 'Better Auth must see the raw token after decryption');
  assert.equal(gotBody.session.userId, row.userId);
});

test('sliding-window refresh and revoke-other-sessions work with encrypted tokens', async () => {
  const h = createHarness();
  await h.signUp('refresh@example.com');
  const first = await h.signIn('refresh@example.com');
  const second = await h.signIn('refresh@example.com');
  assert.equal(h.db.better_auth_session.length, 2);
  assert.equal(new Set(h.db.better_auth_session.map((row) => row.token)).size, 2, 'distinct tokens must have distinct ciphertexts');
  assertNoPlaintext(h.db, first.body.token);
  assertNoPlaintext(h.db, second.body.token);

  // Force the 24h refresh branch: expiresAt <= now + (expiresIn - updateAge).
  first.row.expiresAt = new Date(Date.now() + 60 * 60 * 1000);
  const refreshed = await h.call('/get-session', { cookie: first.cookie });
  const refreshedBody = await refreshed.json();
  assert.equal(refreshedBody.user.email, 'refresh@example.com');
  assert.equal(refreshedBody.session.token, first.body.token, 'refresh must return the raw token, not the DB ciphertext');
  assert.ok(first.row.expiresAt.getTime() > Date.now() + 6 * 86400_000, 'refresh should extend expiry');
  assert.equal(isBetterAuthTokenEnvelope(first.row.token), true);
  const refreshedCookie = h.cookiePair(refreshed) ?? first.cookie;
  const afterRefresh = await h.call('/get-session', { cookie: refreshedCookie });
  assert.equal((await afterRefresh.json()).session.token, first.body.token);
  assertNoPlaintext(h.db, first.body.token);

  // revoke-other-sessions lists sessions (findMany -> decrypt), compares raw tokens
  // and deletes by raw token. The current session must survive.
  const revokeOthers = await h.call('/revoke-other-sessions', { method: 'POST', cookie: second.cookie, body: {} });
  assert.equal(revokeOthers.status, 200);
  assert.equal(h.db.better_auth_session.length, 1);
  assert.equal(h.db.better_auth_session[0].id, second.row.id);
  assert.equal(await (await h.call('/get-session', { cookie: first.cookie })).json(), null, 'revoked session cookie must stop working');
  const stillValid = await (await h.call('/get-session', { cookie: second.cookie })).json();
  assert.equal(stillValid.user.email, 'refresh@example.com');
  assert.equal(stillValid.session.token, second.body.token);
});

test('revoke-session, sign-out and expired-session cleanup all delete encrypted rows', async () => {
  const h = createHarness();
  await h.signUp('delete@example.com');
  const first = await h.signIn('delete@example.com');
  const second = await h.signIn('delete@example.com');

  // Revoke a specific session by the raw token the client received (revoke-session route).
  const revoked = await h.call('/revoke-session', { method: 'POST', cookie: first.cookie, body: { token: second.body.token } });
  assert.equal(revoked.status, 200);
  assert.deepEqual(await revoked.json(), { status: true });
  assert.equal(h.db.better_auth_session.length, 1);
  assert.equal(await (await h.call('/get-session', { cookie: second.cookie })).json(), null);
  assert.ok((await (await h.call('/get-session', { cookie: first.cookie })).json()).user.email);

  // Sign-out by cookie deletes the row by raw cookie token.
  const out = await h.call('/sign-out', { method: 'POST', cookie: first.cookie, body: {} });
  assert.equal(out.status, 200);
  assert.equal(h.db.better_auth_session.length, 0);
  assert.equal(await (await h.call('/get-session', { cookie: first.cookie })).json(), null);

  // Expired session: get-session returns null AND the cleanup path deletes the row.
  const third = await h.signIn('delete@example.com');
  third.row.expiresAt = new Date(Date.now() - 60_000);
  const expired = await h.call('/get-session', { cookie: third.cookie });
  assert.equal(await expired.json(), null);
  assert.equal(h.db.better_auth_session.length, 0, 'expired session row should be cleaned up even when stored encrypted');
});

test('legacy plaintext session rows still authenticate, migrate on refresh, and can be revoked', async () => {
  const h = createHarness();
  await h.signUp('legacy@example.com');

  // Simulate a row written before the wrapper existed: same raw token, plaintext in DB.
  const legacy = await h.signIn('legacy@example.com');
  legacy.row.token = legacy.body.token;
  assert.equal(isBetterAuthTokenEnvelope(legacy.row.token), false);

  const got = await h.call('/get-session', { cookie: legacy.cookie });
  const gotBody = await got.json();
  assert.equal(gotBody.user.email, 'legacy@example.com', 'pre-deploy sessions must keep working');
  assert.equal(gotBody.session.token, legacy.body.token);

  // A write through updateSession opportunistically encrypts the legacy row.
  legacy.row.expiresAt = new Date(Date.now() + 60 * 60 * 1000);
  const refreshed = await h.call('/get-session', { cookie: legacy.cookie });
  assert.equal((await refreshed.json()).session.token, legacy.body.token);
  assert.equal(isBetterAuthTokenEnvelope(legacy.row.token), true, 'legacy row should migrate to ciphertext on update');
  assertNoPlaintext(h.db, legacy.body.token);

  // A second legacy row must still be deletable by sign-out (delete matches raw fallback).
  const legacySignOut = await h.signIn('legacy@example.com');
  legacySignOut.row.token = legacySignOut.body.token;
  const before = h.db.better_auth_session.length;
  const out = await h.call('/sign-out', { method: 'POST', cookie: legacySignOut.cookie, body: {} });
  assert.equal(out.status, 200);
  assert.equal(h.db.better_auth_session.length, before - 1, 'sign-out must delete the legacy plaintext row');

  // And revocable by raw token from another session.
  const legacyRevoke = await h.signIn('legacy@example.com');
  legacyRevoke.row.token = legacyRevoke.body.token;
  const current = await h.signIn('legacy@example.com');
  const revoke = await h.call('/revoke-session', { method: 'POST', cookie: current.cookie, body: { token: legacyRevoke.body.token } });
  assert.deepEqual(await revoke.json(), { status: true });
  assert.equal(await (await h.call('/get-session', { cookie: legacyRevoke.cookie })).json(), null);
});

// ── Account OAuth token protection ───────────────────────────────────────────

test('account OAuth tokens are encrypted at rest and decrypted for Better Auth reads', async () => {
  const h = createHarness();
  await h.signUp('oauth@example.com');
  const ctx: any = await h.auth.$context;
  const userId = h.db.users[0].id;

  const created = await ctx.adapter.create({
    model: 'account',
    forceAllowId: true,
    data: {
      id: 'acct_oauth_1',
      userId,
      accountId: 'provider-user-1',
      providerId: 'github',
      accessToken: 'AT-secret-value',
      refreshToken: 'RT-secret-value',
      idToken: 'ID-secret-value',
      accessTokenExpiresAt: new Date(Date.now() + 3600_000),
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  const stored = h.db.better_auth_account.find((row) => row.id === 'acct_oauth_1');
  assert.equal(isBetterAuthTokenEnvelope(stored.accessToken), true);
  assert.equal(isBetterAuthTokenEnvelope(stored.refreshToken), true);
  assert.equal(isBetterAuthTokenEnvelope(stored.idToken), true);
  const serialized = JSON.stringify(stored);
  assert.equal(serialized.includes('AT-secret-value'), false);
  assert.equal(serialized.includes('RT-secret-value'), false);
  assert.equal(serialized.includes('ID-secret-value'), false);
  // Returned row and reads hand plaintext to Better Auth (needed for token refresh / account linking).
  assert.equal(created.accessToken, 'AT-secret-value');
  assert.equal(created.refreshToken, 'RT-secret-value');
  assert.equal(created.idToken, 'ID-secret-value');
  const fetched = await ctx.adapter.findOne({ model: 'account', where: [{ field: 'id', value: 'acct_oauth_1' }] });
  assert.equal(fetched.accessToken, 'AT-secret-value');
  assert.equal(fetched.refreshToken, 'RT-secret-value');
  assert.equal(fetched.idToken, 'ID-secret-value');
  const many = await ctx.adapter.findMany({ model: 'account', where: [{ field: 'userId', value: userId }] });
  assert.equal(many.find((row: any) => row.id === 'acct_oauth_1').accessToken, 'AT-secret-value');

  // A refresh-token rotation write must re-encrypt the new value.
  const updated = await ctx.adapter.update({
    model: 'account',
    where: [{ field: 'id', value: 'acct_oauth_1' }],
    update: { accessToken: 'AT-rotated-value', updatedAt: new Date() },
  });
  const rotated = h.db.better_auth_account.find((row) => row.id === 'acct_oauth_1');
  assert.equal(isBetterAuthTokenEnvelope(rotated.accessToken), true);
  assert.equal(JSON.stringify(rotated).includes('AT-rotated-value'), false);
  assert.equal(isBetterAuthTokenEnvelope(rotated.refreshToken), true, 'untouched token columns must stay encrypted');
  assert.equal(updated.accessToken, 'AT-rotated-value');

  // Credential accounts keep NULL OAuth columns and their (separately hashed) password untouched.
  const credential = await ctx.adapter.create({
    model: 'account',
    forceAllowId: true,
    data: {
      id: 'acct_credential_1',
      userId,
      accountId: 'cred-1',
      providerId: 'credential',
      password: 'already-hashed-password',
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  const storedCredential = h.db.better_auth_account.find((row) => row.id === 'acct_credential_1');
  assert.equal(storedCredential.accessToken ?? null, null);
  assert.equal(storedCredential.refreshToken ?? null, null);
  assert.equal(storedCredential.idToken ?? null, null);
  assert.equal(storedCredential.password, 'already-hashed-password');
  assert.equal(credential.accessToken ?? null, null);
});

// ── Multi-clause lookups (findSessions / onlyActiveSessions shape) ───────────

test('token IN lookups combined with AND clauses match encrypted and legacy rows, and delete both forms', async () => {
  const h = createHarness();
  await h.signUp('multi@example.com');
  const ctx: any = await h.auth.$context;
  const userId = h.db.users[0].id;
  const now = Date.now();
  const rawA = 'MultiTokenA0123456789abcdefABCDEF';
  const rawB = 'MultiTokenB0123456789abcdefABCDEF';
  const rawExpired = 'MultiExpired0123456789abcdefABCDEF';

  await ctx.adapter.create({
    model: 'session',
    forceAllowId: true,
    data: {
      id: 'sess_multi_a',
      token: rawA,
      userId,
      expiresAt: new Date(now + 3600_000),
      createdAt: new Date(),
      updatedAt: new Date(),
      ipAddress: '',
      userAgent: 'multi-test',
    },
  });
  // Legacy plaintext rows written before the wrapper existed.
  h.db.better_auth_session.push(
    {
      id: 'sess_multi_b',
      token: rawB,
      userId,
      expiresAt: new Date(now + 3600_000),
      createdAt: new Date(now - 60_000),
      updatedAt: new Date(now - 60_000),
      ipAddress: '',
      userAgent: 'legacy',
    },
    {
      id: 'sess_multi_expired',
      token: rawExpired,
      userId,
      expiresAt: new Date(now - 60_000),
      createdAt: new Date(now - 7200_000),
      updatedAt: new Date(now - 60_000),
      ipAddress: '',
      userAgent: 'legacy-expired',
    },
  );

  // Same shape as internalAdapter.findSessions(..., { onlyActiveSessions: true }).
  const found = await ctx.adapter.findMany({
    model: 'session',
    where: [
      { field: 'token', value: [rawA, rawB, rawExpired], operator: 'in' },
      { field: 'expiresAt', value: new Date(now), operator: 'gt' },
    ],
    limit: 10,
  });
  assert.deepEqual(found.map((row: any) => row.id).sort(), ['sess_multi_a', 'sess_multi_b']);
  assert.equal(found.find((row: any) => row.id === 'sess_multi_a').token, rawA);
  assert.equal(found.find((row: any) => row.id === 'sess_multi_b').token, rawB);

  // Compound AND predicate (e.g. dash session revoke by id + userId).
  const oneLegacy = await ctx.adapter.findOne({
    model: 'session',
    where: [
      { field: 'token', value: rawB },
      { field: 'userId', value: userId },
    ],
  });
  assert.equal(oneLegacy.id, 'sess_multi_b');
  const oneEncrypted = await ctx.adapter.findOne({
    model: 'session',
    where: [
      { field: 'token', value: rawA },
      { field: 'userId', value: userId },
    ],
  });
  assert.equal(oneEncrypted.id, 'sess_multi_a');

  // deleteSessions(tokens) shape: IN over mixed encrypted + legacy rows.
  const deleted = await ctx.adapter.deleteMany({
    model: 'session',
    where: [{ field: 'token', value: [rawA, rawB], operator: 'in' }],
  });
  assert.equal(deleted, 2);
  assert.deepEqual(h.db.better_auth_session.map((row) => row.id), ['sess_multi_expired']);
  assert.equal(JSON.stringify(h.db.better_auth_session).includes(rawA), false);
  assert.equal(JSON.stringify(h.db.better_auth_session).includes(rawB), false);
});

// ── Transaction wiring ───────────────────────────────────────────────────────

test('transaction-bound adapter writes and reads are protected (commit and rollback)', async () => {
  const h = createHarness();
  await h.signUp('tx@example.com');
  const ctx: any = await h.auth.$context;
  const userId = h.db.users[0].id;
  const rawToken = 'TxRawToken0123456789abcdefABCDEF01';

  // Inside a transaction the adapter callback receives a fresh adapter instance;
  // the wrapper must protect that instance too or writes bypass encryption.
  const inside = await ctx.adapter.transaction(async (trx: any) => {
    await trx.create({
      model: 'session',
      forceAllowId: true,
      data: {
        id: 'sess_tx_1',
        token: rawToken,
        userId,
        expiresAt: new Date(Date.now() + 3600_000),
        createdAt: new Date(),
        updatedAt: new Date(),
        ipAddress: '',
        userAgent: 'tx-test',
      },
    });
    return trx.findOne({ model: 'session', where: [{ field: 'token', value: rawToken }] });
  });
  assert.equal(inside.token, rawToken, 'transaction reads must decrypt');
  const stored = h.db.better_auth_session.find((row) => row.id === 'sess_tx_1');
  assert.equal(isBetterAuthTokenEnvelope(stored.token), true);
  assert.equal(JSON.stringify(stored).includes(rawToken), false);
  assertNoPlaintext(h.db, rawToken);

  // A rolled-back transaction must not leave rows or plaintext behind.
  await assert.rejects(
    ctx.adapter.transaction(async (trx: any) => {
      await trx.create({
        model: 'session',
        forceAllowId: true,
        data: {
          id: 'sess_tx_2',
          token: 'RollbackToken0123456789abcdefABCD',
          userId,
          expiresAt: new Date(Date.now() + 3600_000),
          createdAt: new Date(),
          updatedAt: new Date(),
          ipAddress: '',
          userAgent: 'tx-test',
        },
      });
      throw new Error('rollback probe');
    }),
    /rollback probe/,
  );
  assert.equal(h.db.better_auth_session.some((row) => row.id === 'sess_tx_2'), false);
  assert.equal(JSON.stringify(h.db.better_auth_session).includes('RollbackToken'), false);
});
