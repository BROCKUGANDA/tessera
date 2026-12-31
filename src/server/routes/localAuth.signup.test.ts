import 'dotenv/config';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import { and, eq, sql } from 'drizzle-orm';
import { createLocalAuthRouter } from './localAuth.ts';
import { withSystemDb } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { emailVerificationCodeService } from '../services/emailVerificationCodes.ts';
import { mintEmailVerificationToken } from '../services/localAuth.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';
const PASSWORD = 'CorrectHorseBattery9!';
const GENERIC_ACCEPTED = { accepted: true, message: 'Check your inbox to continue.' };
const GENERIC_CODE_FAILURE = {
  error: 'That verification code is incorrect or has expired. Request a new code.',
  code: 'INVALID_VERIFICATION_CODE',
};
const CHECKOUT_NEXT = '/org/checkout?plan=professional&cycle=annual&currency=NGN&onboarding=1';

function uniqueEmail(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2)}@example.test`;
}

function ensureSigningSecret(): () => void {
  const previous = process.env['SESSION_SECRET'];
  if (!previous || previous.trim().length < 16) {
    process.env['SESSION_SECRET'] = 'signup-flow-test-session-secret-0123456789abcdef';
  }
  return () => {
    if (previous === undefined) delete process.env['SESSION_SECRET'];
    else process.env['SESSION_SECRET'] = previous;
  };
}

async function startAuthApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/public/auth', createLocalAuthRouter());
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}/api/public/auth`,
    close: async () => {
      (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function postJson(url: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const parsed = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: response.status, body: parsed };
}

async function cleanupEmails(emails: string[]): Promise<void> {
  await withSystemDb(async (sys) => {
    for (const email of emails) {
      const users = await sys
        .select({ id: s.users.id, orgId: s.users.activeOrganizationId })
        .from(s.users)
        .where(sql`lower(${s.users.email}) = ${email}`);
      for (const user of users) {
        if (user.orgId) await sys.delete(s.organizations).where(eq(s.organizations.id, user.orgId));
        await sys.delete(s.users).where(eq(s.users.id, user.id));
      }
      try {
        await sys.delete(s.emailOutbox).where(eq(s.emailOutbox.recipient, email));
      } catch {
        /* outbox cleanup is best-effort */
      }
    }
  }).catch((err) => console.error('signup test cleanup failed:', err instanceof Error ? err.message : err));
}

async function loadSignupState(email: string) {
  return withSystemDb(async (sys) => {
    const [user] = await sys
      .select()
      .from(s.users)
      .where(sql`lower(${s.users.email}) = ${email}`)
      .orderBy(s.users.createdAt)
      .limit(1);
    if (!user) return null;
    const codes = await sys.select().from(s.emailVerificationCodes).where(eq(s.emailVerificationCodes.userId, user.id));
    const [subscription] = await sys
      .select({
        planKey: s.subscriptions.planKey,
        status: s.subscriptions.status,
        seatLimit: s.subscriptions.seatLimit,
      })
      .from(s.subscriptions)
      .where(eq(s.subscriptions.organizationId, user.activeOrganizationId ?? ''))
      .limit(1);
    return { user, codes, subscription: subscription ?? null };
  });
}

async function countUsers(email: string): Promise<number> {
  return withSystemDb(async (sys) => {
    const [row] = await sys
      .select({ count: sql<number>`count(*)::int` })
      .from(s.users)
      .where(sql`lower(${s.users.email}) = ${email}`);
    return Number(row?.count ?? 0);
  });
}

test(
  'sign-up returns the same accepted response for new and existing emails (R3-B-11)',
  { skip: !dbTestsEnabled },
  async () => {
    const email = `b11_${Date.now()}_${Math.random().toString(36).slice(2)}@example.test`;
    const app = express();
    app.use(express.json());
    app.use('/api/public/auth', createLocalAuthRouter());
    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const post = () =>
      fetch(`http://127.0.0.1:${port}/api/public/auth/sign-up`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fullName: 'B11 Probe', email, password: 'CorrectHorseBattery9!', role: 'member', ref: '' }),
      });
    const signIn = () =>
      fetch(`http://127.0.0.1:${port}/api/public/auth/sign-in`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: 'CorrectHorseBattery9!', ref: '' }),
      });

    try {
      const first = await post();
      const firstBody = await first.json();
      const second = await post();
      const secondBody = await second.json();

      assert.equal(first.status, 202);
      assert.equal(second.status, 202);
      assert.deepEqual(firstBody, secondBody);
      assert.equal('token' in firstBody, false);

      const provisioned = await withSystemDb(async (sys) => {
        const [user] = await sys
          .select({ id: s.users.id, orgId: s.users.activeOrganizationId })
          .from(s.users)
          .where(sql`lower(${s.users.email}) = ${email}`)
          .limit(1);
        if (!user?.orgId) return null;
        const [member] = await sys
          .select({ roleKey: s.organizationMembers.roleKey })
          .from(s.organizationMembers)
          .where(and(eq(s.organizationMembers.organizationId, user.orgId), eq(s.organizationMembers.userId, user.id)))
          .limit(1);
        const [profile] = await sys
          .select({ title: s.userProfiles.title })
          .from(s.userProfiles)
          .where(eq(s.userProfiles.userId, user.id))
          .limit(1);
        const [sub] = await sys
          .select({
            planKey: s.subscriptions.planKey,
            seatLimit: s.subscriptions.seatLimit,
            status: s.subscriptions.status,
          })
          .from(s.subscriptions)
          .where(eq(s.subscriptions.organizationId, user.orgId))
          .limit(1);
        return { member, profile, sub };
      });
      assert.equal(provisioned?.member?.roleKey, 'member');
      assert.equal(provisioned?.profile?.title, 'Guest');
      assert.equal(provisioned?.sub?.planKey, 'professional');
      assert.equal(provisioned?.sub?.seatLimit, 1);
      assert.equal(provisioned?.sub?.status, 'trialing');

      const beforeVerify = await signIn();
      const beforeVerifyBody = await beforeVerify.json();
      assert.equal(beforeVerify.status, 403);
      assert.equal(beforeVerifyBody.code, 'EMAIL_NOT_VERIFIED');
    } finally {
      (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await withSystemDb(async (sys) => {
        const [user] = await sys
          .select({ id: s.users.id, orgId: s.users.activeOrganizationId })
          .from(s.users)
          .where(sql`lower(${s.users.email}) = ${email}`)
          .limit(1);
        if (!user) return;
        if (user.orgId) await sys.delete(s.organizations).where(eq(s.organizations.id, user.orgId));
        await sys.delete(s.users).where(eq(s.users.id, user.id));
      }).catch((err) => console.error('B-11 cleanup failed:', err instanceof Error ? err.message : err));
    }
  },
);

test(
  'sign-up stores only a hashed 10-minute code, reissues for unverified accounts, and never codes a verified account',
  { skip: !dbTestsEnabled },
  async () => {
    const restoreSecret = ensureSigningSecret();
    const newEmail = uniqueEmail('signup_new');
    const verifiedEmail = uniqueEmail('signup_verified');
    const unknownEmail = uniqueEmail('signup_unknown');
    const { base, close } = await startAuthApp();
    try {
      // 1. New account: 202 generic, hashed code, 10-minute TTL, existing trial provisioning preserved.
      const created = await postJson(`${base}/sign-up`, {
        fullName: 'Sign Up Probe',
        email: newEmail,
        password: PASSWORD,
        role: 'member',
        ref: '',
        plan: 'professional',
        cycle: 'annual',
        currency: 'NGN',
      });
      assert.equal(created.status, 202);
      assert.deepEqual(created.body, GENERIC_ACCEPTED);
      const first = await loadSignupState(newEmail);
      assert.ok(first);
      assert.equal(first!.user.emailVerified, false);
      assert.ok(first!.user.activeOrganizationId);
      assert.equal(first!.user.onboardingCompleted, false);
      assert.equal(first!.codes.length, 1);
      const code = first!.codes[0]!;
      assert.equal(code.email, newEmail);
      assert.match(code.codeHash, /^[0-9a-f]{64}$/);
      assert.equal(/^\d{6}$/.test(code.codeHash), false, 'plaintext 6-digit code must never be stored');
      assert.equal(code.attempts, 0);
      assert.equal(code.maxAttempts, 5);
      assert.equal(code.consumedAt, null);
      const ttlMs = code.expiresAt.getTime() - code.createdAt.getTime();
      assert.ok(Math.abs(ttlMs - 10 * 60 * 1000) < 5_000, `expected ~10 minute TTL, got ${ttlMs}ms`);
      assert.equal(first!.subscription?.planKey, 'professional');
      assert.equal(first!.subscription?.status, 'trialing');
      assert.equal(first!.subscription?.seatLimit, 1);

      // 2. Existing unverified account: same 202, one user, one workspace, fresh code.
      const again = await postJson(`${base}/sign-up`, {
        fullName: 'Sign Up Probe',
        email: newEmail,
        password: PASSWORD,
        role: 'member',
        ref: '',
        plan: 'team',
        cycle: 'monthly',
        currency: 'USD',
      });
      assert.equal(again.status, 202);
      assert.deepEqual(again.body, GENERIC_ACCEPTED);
      assert.equal(await countUsers(newEmail), 1);
      const second = await loadSignupState(newEmail);
      assert.equal(second!.user.id, first!.user.id);
      assert.equal(second!.user.activeOrganizationId, first!.user.activeOrganizationId);
      assert.equal(second!.codes.length, 1, 'resending a fresh code leaves exactly one outstanding code');
      assert.notEqual(second!.codes[0]!.codeHash, code.codeHash, 'a fresh code replaces the previous digest');
      assert.equal(second!.codes[0]!.attempts, 0);

      // 3. Public resend for the unverified address: same 202, fresh code again.
      const resent = await postJson(`${base}/verify-email/resend`, {
        email: newEmail,
        plan: 'professional',
        cycle: 'annual',
        currency: 'NGN',
      });
      assert.equal(resent.status, 202);
      assert.deepEqual(resent.body, GENERIC_ACCEPTED);
      const third = await loadSignupState(newEmail);
      assert.equal(third!.codes.length, 1);
      assert.notEqual(third!.codes[0]!.codeHash, second!.codes[0]!.codeHash);

      // 4. Verified existing account: verify it first, then sign-up/resend must not issue a code.
      const verifiedSignup = await postJson(`${base}/sign-up`, {
        fullName: 'Verified Probe',
        email: verifiedEmail,
        password: PASSWORD,
        role: 'member',
        ref: '',
        plan: 'professional',
        cycle: 'monthly',
        currency: 'USD',
      });
      assert.equal(verifiedSignup.status, 202);
      const beforeVerify = await loadSignupState(verifiedEmail);
      assert.ok(beforeVerify);
      assert.equal(beforeVerify!.codes.filter((row) => row.consumedAt === null).length, 1);
      const issued = await emailVerificationCodeService.issue(beforeVerify!.user.id, verifiedEmail);
      assert.ok(issued);
      const verifiedResponse = await postJson(`${base}/verify-email/code`, { email: verifiedEmail, code: issued!.code });
      assert.equal(verifiedResponse.status, 200);
      assert.deepEqual(verifiedResponse.body, { ok: true, verified: true });
      const verifiedState = await loadSignupState(verifiedEmail);
      assert.equal(verifiedState!.user.emailVerified, true);
      const codeRowsBefore = verifiedState!.codes.length;
      assert.equal(verifiedState!.codes.filter((row) => row.consumedAt === null).length, 0);

      const existingVerifiedSignup = await postJson(`${base}/sign-up`, {
        fullName: 'Verified Probe',
        email: verifiedEmail,
        password: PASSWORD,
        role: 'member',
        ref: '',
        plan: 'team',
        cycle: 'annual',
        currency: 'NGN',
      });
      assert.equal(existingVerifiedSignup.status, 202);
      assert.deepEqual(existingVerifiedSignup.body, GENERIC_ACCEPTED);
      const existingVerifiedResend = await postJson(`${base}/verify-email/resend`, {
        email: verifiedEmail,
        plan: 'team',
        cycle: 'annual',
        currency: 'NGN',
      });
      assert.equal(existingVerifiedResend.status, 202);
      assert.deepEqual(existingVerifiedResend.body, GENERIC_ACCEPTED);
      const afterVerified = await loadSignupState(verifiedEmail);
      assert.equal(await countUsers(verifiedEmail), 1);
      assert.equal(afterVerified!.codes.length, codeRowsBefore, 'verified accounts never receive a new code');

      // 5. Unknown address on public resend gets the exact same 202 and no account is created.
      const unknownResend = await postJson(`${base}/verify-email/resend`, {
        email: unknownEmail,
        plan: 'professional',
        cycle: 'monthly',
        currency: 'USD',
      });
      assert.equal(unknownResend.status, 202);
      assert.deepEqual(unknownResend.body, GENERIC_ACCEPTED);
      assert.equal(await loadSignupState(unknownEmail), null);
    } finally {
      await close();
      await cleanupEmails([newEmail, verifiedEmail, unknownEmail]);
      restoreSecret();
    }
  },
);

test(
  'emailed code verifies once, rejects wrong/replayed codes generically and unlocks sign-in',
  { skip: !dbTestsEnabled },
  async () => {
    const restoreSecret = ensureSigningSecret();
    const email = uniqueEmail('signup_otp');
    const unknownEmail = uniqueEmail('signup_otp_unknown');
    const { base, close } = await startAuthApp();
    try {
      const signup = await postJson(`${base}/sign-up`, {
        fullName: 'Otp Probe',
        email,
        password: PASSWORD,
        role: 'member',
        ref: '',
        plan: 'free',
        cycle: 'monthly',
        currency: 'USD',
      });
      assert.equal(signup.status, 202);
      const state = await loadSignupState(email);
      assert.ok(state);
      const user = state!.user;

      // Unknown email and a wrong code produce the identical generic failure.
      const unknownAttempt = await postJson(`${base}/verify-email/code`, { email: unknownEmail, code: '000000' });
      assert.equal(unknownAttempt.status, 400);
      assert.deepEqual(unknownAttempt.body, GENERIC_CODE_FAILURE);

      const issued = await emailVerificationCodeService.issue(user.id, email);
      assert.ok(issued);
      assert.match(issued!.code, /^\d{6}$/);
      const wrongCode = issued!.code === '000000' ? '111111' : '000000';
      const wrongAttempt = await postJson(`${base}/verify-email/code`, { email, code: wrongCode });
      assert.equal(wrongAttempt.status, 400);
      assert.deepEqual(wrongAttempt.body, GENERIC_CODE_FAILURE);
      const afterWrong = await loadSignupState(email);
      assert.equal(afterWrong!.codes[0]!.attempts, 1);
      assert.equal(afterWrong!.user.emailVerified, false);

      // Correct code verifies the email and consumes the code.
      const ok = await postJson(`${base}/verify-email/code`, { email, code: issued!.code });
      assert.equal(ok.status, 200);
      assert.deepEqual(ok.body, { ok: true, verified: true });
      const afterOk = await loadSignupState(email);
      assert.equal(afterOk!.user.emailVerified, true);
      assert.equal(afterOk!.codes.filter((row) => row.consumedAt === null).length, 0);

      // Replay is a generic failure (single-use), and the account still signs in.
      const replay = await postJson(`${base}/verify-email/code`, { email, code: issued!.code });
      assert.equal(replay.status, 400);
      assert.deepEqual(replay.body, GENERIC_CODE_FAILURE);

      const signIn = await postJson(`${base}/sign-in`, { email, password: PASSWORD, ref: '' });
      assert.equal(signIn.status, 200);
      assert.equal(typeof signIn.body.token, 'string');
      assert.equal((signIn.body.user as { email?: string } | undefined)?.email, email);
    } finally {
      await close();
      await cleanupEmails([email, unknownEmail]);
      restoreSecret();
    }
  },
);

test(
  'fallback link verification returns the signed checkout next and invalidates outstanding codes',
  { skip: !dbTestsEnabled },
  async () => {
    const restoreSecret = ensureSigningSecret();
    const email = uniqueEmail('signup_link');
    const { base, close } = await startAuthApp();
    try {
      const signup = await postJson(`${base}/sign-up`, {
        fullName: 'Link Probe',
        email,
        password: PASSWORD,
        role: 'member',
        ref: '',
        plan: 'professional',
        cycle: 'annual',
        currency: 'NGN',
      });
      assert.equal(signup.status, 202);
      const state = await loadSignupState(email);
      assert.ok(state);
      const user = state!.user;
      assert.equal(state!.codes.filter((row) => row.consumedAt === null).length, 1);

      const token = mintEmailVerificationToken(user.id, email, 3600, CHECKOUT_NEXT);
      assert.ok(token);
      const verified = await postJson(`${base}/verify-email`, { token });
      assert.equal(verified.status, 200);
      assert.equal(verified.body.ok, true);
      assert.equal(verified.body.next, CHECKOUT_NEXT);
      assert.equal(verified.body.alreadyVerified, undefined);

      const afterLink = await loadSignupState(email);
      assert.equal(afterLink!.user.emailVerified, true);
      assert.equal(afterLink!.codes.filter((row) => row.consumedAt === null).length, 0, 'link verification invalidates pending codes');

      // A code issued after link verification cannot be redeemed (generic failure).
      const stale = await emailVerificationCodeService.issue(user.id, email);
      assert.ok(stale);
      const codeAttempt = await postJson(`${base}/verify-email/code`, { email, code: stale!.code });
      assert.equal(codeAttempt.status, 400);
      assert.deepEqual(codeAttempt.body, GENERIC_CODE_FAILURE);
      const afterAttempt = await loadSignupState(email);
      assert.equal(afterAttempt!.codes.filter((row) => row.consumedAt === null).length, 0);

      // A link token without a continuation keeps the original response shape.
      const plainToken = mintEmailVerificationToken(user.id, email, 3600);
      assert.ok(plainToken);
      const already = await postJson(`${base}/verify-email`, { token: plainToken });
      assert.equal(already.status, 200);
      assert.equal(already.body.ok, true);
      assert.equal(already.body.alreadyVerified, true);
      assert.equal('next' in already.body, false);
    } finally {
      await close();
      await cleanupEmails([email]);
      restoreSecret();
    }
  },
);

test(
  'per-email signup and resend budgets enforce generic 429 responses',
  { skip: !dbTestsEnabled },
  async () => {
    const restoreSecret = ensureSigningSecret();
    const email = uniqueEmail('signup_budget');
    const { base, close } = await startAuthApp();
    try {
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const response = await postJson(`${base}/sign-up`, {
          fullName: 'Budget Probe',
          email,
          password: PASSWORD,
          role: 'member',
          ref: '',
          plan: 'free',
          cycle: 'monthly',
          currency: 'USD',
        });
        statuses.push(response.status);
        if (attempt < 3) assert.deepEqual(response.body, GENERIC_ACCEPTED);
        else {
          assert.equal(typeof response.body.error, 'string');
          assert.equal(response.body.error, 'Too many attempts. Please wait a moment and try again.');
        }
      }
      assert.deepEqual(statuses, [202, 202, 202, 429]);

      const resendStatuses: number[] = [];
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const response = await postJson(`${base}/verify-email/resend`, { email });
        resendStatuses.push(response.status);
        if (attempt < 3) assert.deepEqual(response.body, GENERIC_ACCEPTED);
        else assert.equal(typeof response.body.error, 'string');
      }
      assert.deepEqual(resendStatuses, [202, 202, 202, 429]);
    } finally {
      await close();
      await cleanupEmails([email]);
      restoreSecret();
    }
  },
);
