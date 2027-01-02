import { friendlyReason } from './introductions.ts';
import crypto from 'node:crypto';
import { Router, type Response } from 'express';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { firstFieldMessage } from '../zodFriendly.ts';
import { localDevOrigin } from '../devOrigin.ts';
import { db, scopeRequestTenant, withSystemDb } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { provisionRealUserWorkspace } from '../../db/seed.ts';
import { dashboardPathForRole } from '../../lib/dashboard.ts';
import { shouldBootstrapPlatformAdmin } from '../services/adminBootstrap.ts';
import { appendAuditEvent, recordSecurityEvent } from '../services/audit.ts';
import { fireAndForget, sendAccountExistsEmail, sendFounderAccountEventEmail, sendOpsNotificationEmail, sendPasswordChangedEmail, sendPasswordResetEmail, sendVerificationEmail, sendWelcomeEmail, supportOpsEmail } from '../services/email.ts';
import { PasswordWorkBusyError, hashPassword, mintEmailVerificationToken, mintPasswordResetToken, timingEqualizer, verifyEmailVerificationToken, verifyPassword, verifyPasswordResetToken } from '../services/localAuth.ts';
import { emailVerificationCodeService, verifyEmailVerificationCodeHash, type VerifyEmailVerificationCodeResult } from '../services/emailVerificationCodes.ts';
import { upgradePasswordAfterLegacySignIn } from '../services/passwordCredentials.ts';
import { isLocked, recordFailure, resetFailures } from '../services/lockout.ts';
import { verifyMfaStepUpCode } from '../services/mfaStepUp.ts';
import { getDefaultRateLimitStore, rateLimit, type RateLimitStore } from '../middleware/rateLimit.ts';
import { mintBoundSessionJwt } from '../services/sessionJwt.ts';
import { creditReferralSignup } from '../services/referral.ts';
import { buildCsrfCookie, buildSessionCookie, issueCsrfToken } from '../cookies.ts';
import { buildSignupCheckoutNext } from '../../domain/signupIntent.ts';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Sign-up / resend / code-verification responses are deliberately identical for
// new, existing-unverified, existing-verified and unknown addresses (B-11).
const GENERIC_SIGNUP_ACCEPTED = { accepted: true, message: 'Check your inbox to continue.' } as const;
const GENERIC_VERIFY_CODE_FAILURE = {
  error: 'That verification code is incorrect or has expired. Request a new code.',
  code: 'INVALID_VERIFICATION_CODE',
} as const;
const GENERIC_EMAIL_RATE_LIMIT = 'Too many attempts. Please wait a moment and try again.';

// Per-email budgets complement the per-IP route middleware. Emails are hashed
// before they become bucket keys so the shared store never holds addresses.
const SIGNUP_EMAIL_RATE_LIMIT = { capacity: 3, refillPerSecond: 0.05 };
const VERIFY_CODE_EMAIL_RATE_LIMIT = { capacity: 10, refillPerSecond: 0.1 };
const RESEND_EMAIL_RATE_LIMIT = { capacity: 3, refillPerSecond: 1 / 30 };
const FORGOT_PASSWORD_EMAIL_RATE_LIMIT = { capacity: 3, refillPerSecond: 1 / 60 };

async function enforceEmailRateLimit(
  res: Response,
  store: RateLimitStore,
  scope: string,
  email: string,
  policy: { capacity: number; refillPerSecond: number },
): Promise<boolean> {
  const emailHash = crypto.createHash('sha256').update(`${scope}\0${email.trim().toLowerCase()}`).digest('hex');
  let decision: { allowed: boolean; retryAfterSeconds: number };
  try {
    decision = await store.consume(`${scope}\0email:${emailHash}`, policy);
  } catch (err) {
    console.error('Email rate limit store failed:', err instanceof Error ? err.message : err);
    if (!res.headersSent) res.status(503).json({ error: 'Service temporarily unavailable.' });
    return false;
  }
  if (decision.allowed) return true;
  res.setHeader('Retry-After', String(Math.max(1, Math.ceil(decision.retryAfterSeconds))));
  res.setHeader('X-RateLimit-Limit', String(policy.capacity));
  res.setHeader('X-RateLimit-Remaining', '0');
  res.status(429).json({ error: GENERIC_EMAIL_RATE_LIMIT });
  return false;
}

const linkHeaderSchema = z.object({
  host: z.preprocess((v) => (Array.isArray(v) ? v[0] : v), z.string().max(256).optional()),
  'x-forwarded-proto': z.preprocess((v) => (Array.isArray(v) ? v[0] : v), z.string().max(32).optional()),
});

/** W-11: hash-chained record of a failed password sign-in (denied outcome). */
async function auditSignInFailure(user: { id?: string; activeOrganizationId?: string | null; displayName?: string | null } | null, req: unknown, reason: string): Promise<void> {
  try {
    const correlationId = (req as { correlationId?: string }).correlationId;
    const orgId = user?.activeOrganizationId ?? null;
    if (orgId) {
      await appendAuditEvent({
        organizationId: orgId,
        actorUserId: user?.id ?? null,
        actorLabel: String(user?.displayName ?? 'Unknown account').slice(0, 120) || 'Unknown account',
        action: 'auth.password_login_failed',
        resourceType: 'user',
        resourceId: user?.id ?? 'unknown',
        outcome: 'denied',
        summary: `Password sign-in denied: ${reason}.`,
        correlationId,
        isDemo: false,
      }).catch(() => undefined);
    } else {
      await recordSecurityEvent({ organizationId: null, severity: 'low', eventType: 'auth.password_login_failed', summary: `Password sign-in denied for an unknown account: ${reason}.`, isDemo: false }).catch(() => undefined);
    }
  } catch {
    /* audit is best-effort */
  }
}

function verificationLink(userId: string, email: string, req?: { headers?: unknown; protocol?: unknown }, next?: string | null): string {
  // Sign-up/resend fallback links expire after one hour. The continuation path
  // (paid checkout) is validated and signed inside the token, so the verify
  // page never has to trust a raw `next` query parameter from the email link.
  const token = mintEmailVerificationToken(userId, email, 60 * 60, next || undefined);
  if (!token) return '';
  const configured = (process.env['APP_URL'] || 'https://tessera.aiazimara.com').replace(/\/$/, '');
  const base = req ? localDevOrigin(req) ?? configured : configured;
  return `${base}/auth/verify?token=${encodeURIComponent(token)}`;
}

async function findUserByEmail(email: string) {
  // Deterministic across duplicate rows (defence in depth behind the unique
  // users.email index): oldest account first, never an arbitrary first match.
  const [row] = await db
    .select()
    .from(s.users)
    .where(sql`lower(${s.users.email}) = ${email}`)
    .orderBy(asc(s.users.createdAt))
    .limit(1);
  return row ?? null;
}

/**
 * Issues a fresh code (replacing any previous one) and emails it together with
 * the signed fallback link. Never throws into the caller: a code-issue failure
 * still lets the link fallback go out, and delivery is fire-and-forget.
 */
const signupVerificationInFlight = new Map<string, Promise<void>>();

async function sendSignupVerificationEmail(params: {
  userId: string;
  email: string;
  req: { headers?: unknown; protocol?: unknown };
  checkoutNext: string | null;
}): Promise<void> {
  // A5: a resend racing the original sign-up email (or another resend) must not
  // replace the outstanding code mid-flight; concurrent duplicates share one
  // issue so exactly one redeemable code exists and every email carries it.
  const flightKey = `${params.userId}:${String(params.email).toLowerCase()}`;
  const inFlight = signupVerificationInFlight.get(flightKey);
  if (inFlight) {
    await inFlight.catch(() => undefined);
    return;
  }
  const run = (async () => {
    let verificationCode: string | undefined;
    try {
      const issued = await emailVerificationCodeService.issue(params.userId, params.email);
      verificationCode = issued?.code;
    } catch (err) {
      console.error('Email verification code issue failed:', err instanceof Error ? err.message : err);
    }
    const link = verificationLink(params.userId, params.email, params.req, params.checkoutNext);
    if (!verificationCode && !link) return;
    fireAndForget('verify-email', () => sendVerificationEmail(params.email, link, verificationCode));
  })();
  signupVerificationInFlight.set(flightKey, run);
  try {
    await run;
  } finally {
    signupVerificationInFlight.delete(flightKey);
  }
}

/**
 * Marks an active account's email verified exactly once: applies the existing
 * first-admin bootstrap rule, invalidates any outstanding emailed code, and
 * writes the existing audit event. Shared by the link and inline-code paths.
 */
async function markEmailVerified(
  userRow: typeof s.users.$inferSelect,
  req: unknown,
  source: 'link' | 'code',
): Promise<{ promoted: boolean; alreadyVerified: boolean }> {
  const auditOrgId = userRow.activeOrganizationId ?? `org_${userRow.id}`;
  // Public verification requests have no actor yet, so no tenant GUC is set on
  // the request client. The audit append and code invalidation hit RLS-covered
  // tables and must be scoped to the account's organization first, otherwise
  // the insert is rejected and silently dropped by the best-effort catch.
  await scopeRequestTenant(auditOrgId);
  // A3/A4: the verify+mark step is single-flight per user and atomic inside one
  // transaction: the emailVerified flip is conditional (email_verified=false
  // returning) and the platform-admin bootstrap is a conditional UPDATE with a
  // NOT EXISTS first-admin guard returning its row, so two simultaneous verifies
  // cannot double-bootstrap or duplicate the bootstrap audit/emails.
  const outcome = await db.transaction(async (tx) => {
    const [fresh] = await tx.select().from(s.users).where(eq(s.users.id, userRow.id)).limit(1).for('update');
    if (!fresh) throw new Error('Email verification lost the account row.');
    if (fresh.emailVerified) {
      await emailVerificationCodeService.invalidate(userRow.id).catch(() => undefined);
      return { promoted: false, alreadyVerified: true };
    }
    const [flipped] = await tx
      .update(s.users)
      .set({ emailVerified: true, updatedAt: new Date() })
      .where(and(eq(s.users.id, userRow.id), eq(s.users.emailVerified, false)))
      .returning({ id: s.users.id });
    if (!flipped) {
      await emailVerificationCodeService.invalidate(userRow.id).catch(() => undefined);
      return { promoted: false, alreadyVerified: true };
    }
    // Verified email granted platform-admin only when creating the first admin
    // account; once any platform admin exists, a matching email is never
    // silently promoted (R3-B-09). The conditional UPDATE with NOT EXISTS is
    // atomic: exactly one concurrent verifier can claim the bootstrap.
    const [bootstrapped] = await tx
      .update(s.users)
      .set({ platformRole: 'platform_admin' })
      .where(
        and(
          eq(s.users.id, userRow.id),
          eq(s.users.platformRole, 'user'),
          sql`not exists (select 1 from users u where u.platform_role = 'platform_admin' and u.id <> ${s.users.id})`,
        ),
      )
      .returning({ id: s.users.id });
    const promoted =
      Boolean(bootstrapped) &&
      shouldBootstrapPlatformAdmin(fresh.email, true, process.env['PLATFORM_ADMIN_EMAIL'], true);
    // The address is now verified; no outstanding code may remain redeemable.
    await emailVerificationCodeService.invalidate(userRow.id).catch(() => undefined);
    return { promoted, alreadyVerified: false };
  });
  if (outcome.alreadyVerified) return { promoted: false, alreadyVerified: true };
  const promoted = outcome.promoted;
  await appendAuditEvent({
    organizationId: auditOrgId,
    actorUserId: userRow.id,
    actorLabel: userRow.displayName,
    action: promoted ? 'auth.email_verified_platform_bootstrap' : 'auth.email_verified',
    resourceType: 'user',
    resourceId: userRow.id,
    outcome: 'allowed',
    summary: promoted
      ? 'Email verified; platform-admin bootstrap granted.'
      : source === 'code'
        ? 'Email verified with the emailed one-time code.'
        : 'Email verified.',
    correlationId: (req as { correlationId?: string }).correlationId,
    isDemo: Boolean(userRow.isDemo),
  }).catch(() => undefined);
  return { promoted: Boolean(promoted), alreadyVerified: false };
}

/**
 * A4: single-flight per user around verify+mark so two concurrent verifications
 * (link tab + inline code, double-click) serialize: the second observes the
 * first's conditional flips instead of racing consume-then-mark.
 */
async function withEmailVerificationLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const lockKey = `email_verification:${userId}`;
  await db.execute(sql`SELECT pg_advisory_lock(hashtext(${lockKey}))`);
  try {
    return await fn();
  } finally {
    await db.execute(sql`SELECT pg_advisory_unlock(hashtext(${lockKey}))`).catch(() => undefined);
  }
}

export function createLocalAuthRouter(): Router {
  const router = createSafeRouter();
  // One store per router keeps in-memory test/dev buckets consistent across the
  // sign-up, resend and verify-code email policies; production uses Postgres.
  const emailRateLimitStore = getDefaultRateLimitStore();

  // POST /api/public/auth/sign-up
  router.post('/sign-up', rateLimit({ name: 'auth.signup', capacity: 10, refillPerSecond: 0.2 }), async (req, res) => {
    try {
      const schema = z.object({
        fullName: z.string().min(2).max(120),
        email: z.string().max(160).regex(EMAIL_RE, 'Enter a valid email address.'),
        password: z.string().min(8, 'Password must be at least 8 characters.').max(200),
        role: z.enum(['member', 'relationship_manager', 'org_admin']).default('member'),
        ref: z.string().max(40).optional().default(''),
        // UX-only pricing hints. The server validates them against allowlists
        // and never accepts a client price or amount.
        plan: z.string().max(32).optional(),
        cycle: z.string().max(16).optional(),
        currency: z.string().max(8).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Complete all required fields.') });
        return;
      }
      const linkHeaders = linkHeaderSchema.safeParse(req.headers);
      if (!linkHeaders.success) {
        res.status(400).json({ error: firstFieldMessage(linkHeaders.error, 'Invalid request headers.') });
        return;
      }
      const email = parsed.data.email.trim().toLowerCase();
      const fullName = parsed.data.fullName.trim();
      if (!(await enforceEmailRateLimit(res, emailRateLimitStore, 'auth.signup.email', email, SIGNUP_EMAIL_RATE_LIMIT))) return;
      // Paid intent is UX-only: validated plan/cycle/currency become a signed,
      // same-origin continuation for the email-link fallback. Free → null.
      const checkoutNext = buildSignupCheckoutNext({
        plan: parsed.data.plan,
        cycle: parsed.data.cycle,
        currency: parsed.data.currency,
      });
      const existing = await findUserByEmail(email);
      if (existing) {
        // B-11: never reveal whether an email is registered. The same accepted
        // response is returned for new and existing addresses. A verified
        // existing account gets a sign-in reminder and never a new code; an
        // unverified existing account gets a fresh code/link with no duplicate
        // user or workspace.
        if (existing.emailVerified || existing.status !== 'active') {
          fireAndForget('account-exists', () => sendAccountExistsEmail(email));
        } else {
          await sendSignupVerificationEmail({ userId: existing.id, email: existing.email, req, checkoutNext });
          // F10: a returning unverified account honors the picked sign-up role by
          // re-provisioning the personal workspace membership so the radio choice
          // is applied, not silently ignored. Response stays the identical 202.
          const picked = parsed.data.role;
          if (picked === 'org_admin' || picked === 'relationship_manager' || picked === 'member') {
            await scopeRequestTenant(`org_${existing.id}`).catch(() => undefined);
            await db
              .update(s.organizationMembers)
              .set({ roleKey: picked })
              .where(
                and(
                  eq(s.organizationMembers.organizationId, `org_${existing.id}`),
                  eq(s.organizationMembers.userId, existing.id),
                ),
              )
              .catch(() => undefined);
          }
        }
        res.status(202).json(GENERIC_SIGNUP_ACCEPTED);
        return;
      }

      const { hash, salt } = await hashPassword(parsed.data.password);
      const userId = `usr_${crypto.randomBytes(10).toString('hex')}`;
      const uid = `local_${crypto.randomBytes(12).toString('hex')}`;
      // Sign-up never marks the email verified: the account starts unverified and
      // platform_admin bootstrap only happens after the email is verified (see
      // POST /api/public/auth/verify-email). An unverified registration can never
      // be promoted.
      // users + Better Auth credential are inserted in one transaction so a
      // failure can never leave an account with only one store populated.
      const userRow = await db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(s.users)
          .values({
            id: userId,
            uid,
            email,
            passwordHash: hash,
            passwordSalt: salt,
            displayName: fullName,
            emailVerified: false,
            platformRole: 'user',
            // G-05: new password accounts must land on the 5-step onboarding flow,
            // not start fully onboarded.
            onboardingCompleted: false,
            isDemo: false,
          })
          .returning();
        if (!inserted) return null;
        // Keep Better Auth's credential account in lockstep with the legacy
        // users.password_hash/password_salt columns so the Better Auth sign-in
        // cutover works for accounts created after the migration. Both stores
        // hold the same self-describing scrypt-v2 string.
        await tx.insert(s.betterAuthAccounts).values({
          id: `bacct_${crypto.randomBytes(10).toString('hex')}`,
          accountId: userId,
          providerId: 'credential',
          userId,
          password: hash,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        return inserted;
      });
      if (!userRow) {
        res.status(500).json({ error: 'Unable to create your account.' });
        return;
      }

      await scopeRequestTenant(`org_${userId}`);
      const workspaceRole = parsed.data.role;
      const orgId = await provisionRealUserWorkspace(userId, email, fullName, workspaceRole);
      await db.update(s.users).set({ activeOrganizationId: orgId, updatedAt: new Date() }).where(eq(s.users.id, userId));
      void creditReferralSignup(parsed.data.ref || undefined, orgId);
      fireAndForget('welcome', () => sendWelcomeEmail(email, fullName));
      await sendSignupVerificationEmail({ userId, email, req, checkoutNext });
      fireAndForget('founder-signup', () => sendFounderAccountEventEmail('New account created', email, fullName, 'Email & password'));
      await appendAuditEvent({
        organizationId: orgId,
        actorUserId: userId,
        actorLabel: fullName,
        action: 'auth.local_signup',
        resourceType: 'user',
        resourceId: userId,
        summary: `Created a first-party Tessera account and provisioned its workspace as ${workspaceRole}.`,
        correlationId: (req as { correlationId?: string }).correlationId,
        isDemo: false,
      }).catch(() => undefined);

      // B-11: no session is issued before email ownership is verified. The
      // response is deliberately identical to the existing-address branch.
      res.status(202).json(GENERIC_SIGNUP_ACCEPTED);
    } catch (err) {
      console.error('Local sign-up failed:', err instanceof Error ? err.message : err);
      // A1: two concurrent sign-ups for the same normalized email race the
      // check-then-insert; the loser's insert hits the unique users.email index
      // inside the sign-up transaction. Answer the existing-address branch
      // (B-11 identical 202) instead of a 500, mirroring the sequential retry.
      if ((err as { code?: string })?.code === '23505') {
        const rawEmail =
          typeof (req.body as { email?: unknown })?.email === 'string'
            ? String((req.body as { email?: unknown }).email).trim().toLowerCase()
            : '';
        if (rawEmail) {
          const duplicateExisting = await findUserByEmail(rawEmail);
          if (duplicateExisting) {
            if (duplicateExisting.emailVerified || duplicateExisting.status !== 'active') {
              fireAndForget('account-exists', () => sendAccountExistsEmail(rawEmail));
            } else {
              await sendSignupVerificationEmail({ userId: duplicateExisting.id, email: duplicateExisting.email, req, checkoutNext: buildSignupCheckoutNext() });
            }
            res.status(202).json(GENERIC_SIGNUP_ACCEPTED);
            return;
          }
        }
      }
      res.status(500).json({ error: 'Unable to create your account right now.' });
    }
  });

  // POST /api/public/auth/sign-in
  router.post('/sign-in', rateLimit({ name: 'auth.signin', capacity: 5, refillPerSecond: 0.4 }), async (req, res) => {
    try {
      const schema = z.object({
        email: z.string().max(160).regex(EMAIL_RE, 'Enter a valid email address.'),
        password: z.string().min(1).max(200),
        ref: z.string().max(40).optional().default(''),
        code: z.string().max(8).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Enter your email and password.') });
        return;
      }
      const email = parsed.data.email.trim().toLowerCase();
      const lockKey = `signin:${email}`;
      if (await isLocked(lockKey)) {
        await recordSecurityEvent({ organizationId: null, severity: 'low', eventType: 'auth.password_login_locked', summary: 'Sign-in blocked: temporary lockout active for this account.', isDemo: false }).catch(() => undefined);
        res.status(401).json({ error: 'Invalid email address or password.' });
        return;
      }
      const user = await findUserByEmail(email);
      // Unknown emails still pay the current scrypt work so response timing does
      // not reveal whether the account exists. Both checks are async and share
      // the bounded scrypt queue; saturation fails both alike with 503 instead
      // of being recorded as a bad password.
      let passwordOk = false;
      try {
        if (user) {
          passwordOk = await verifyPassword(parsed.data.password, user.passwordHash, user.passwordSalt);
        } else {
          await timingEqualizer(parsed.data.password);
        }
      } catch (err) {
        if (err instanceof PasswordWorkBusyError) {
          res.setHeader('Retry-After', '2');
          res.status(503).json({ error: 'Sign-in is temporarily unavailable. Please try again shortly.' });
          return;
        }
        throw err;
      }
      if (!user || !passwordOk) {
        await recordFailure(lockKey);
        await auditSignInFailure(user ?? null, req, 'invalid credentials');
        res.status(401).json({ error: 'Invalid email address or password.' });
        return;
      }
      if (user.status === 'deactivated' || user.status === 'pending_deletion') {
        await recordFailure(lockKey);
        await auditSignInFailure(user, req, `account ${user.status}`);
        res.status(401).json({ error: 'Invalid email address or password.' });
        return;
      }
      if (!user.emailVerified) {
        res.status(403).json({ error: 'Verify your email before signing in. Check your inbox for the verification link.', code: 'EMAIL_NOT_VERIFIED' });
        return;
      }

      await scopeRequestTenant(user.activeOrganizationId ?? `org_${user.id}`);
      let orgId = user.activeOrganizationId;
      if (!orgId) {
        const [personal] = await db
          .select({ roleKey: s.organizationMembers.roleKey })
          .from(s.organizationMembers)
          .where(
            and(
              eq(s.organizationMembers.organizationId, `org_${user.id}`),
              eq(s.organizationMembers.userId, user.id),
            ),
          )
          .limit(1);
        const stored = String(personal?.roleKey ?? '');
        const workspaceRole =
          stored === 'org_admin' || stored === 'relationship_manager' || stored === 'member' ? stored : 'member';
        orgId = await provisionRealUserWorkspace(user.id, user.email, user.displayName, workspaceRole as 'org_admin' | 'member' | 'relationship_manager');
        await db.update(s.users).set({ activeOrganizationId: orgId, updatedAt: new Date() }).where(eq(s.users.id, user.id));
      }
      const isPlatformAdmin = user.platformRole === 'platform_admin';
      const [membership] = await db
        .select()
        .from(s.organizationMembers)
        .where(and(eq(s.organizationMembers.organizationId, orgId), eq(s.organizationMembers.userId, user.id)));
      if ((!membership || membership.status !== 'active') && !isPlatformAdmin) {
        await appendAuditEvent({
          organizationId: orgId,
          actorUserId: user.id,
          actorLabel: String(user.displayName ?? 'Unknown').slice(0, 120) || 'Unknown',
          action: 'auth.password_login_failed',
          resourceType: 'user',
          resourceId: user.id,
          outcome: 'denied',
          summary: membership ? 'Password sign-in denied: workspace membership is not active.' : 'Password sign-in denied: account is no longer a member of the workspace.',
          correlationId: (req as { correlationId?: string }).correlationId,
          isDemo: false,
        }).catch(() => undefined);
        res.status(403).json({
          error: membership
            ? 'Your membership in this workspace is not active. Contact your workspace administrator.'
            : 'Your account is no longer a member of this workspace.',
        });
        return;
      }
      const role = isPlatformAdmin ? 'platform_admin' : (membership?.roleKey || 'member');
      const platformRole = isPlatformAdmin ? 'platform_admin' : 'user';
      // MFA step-up: an account with TOTP enabled must present a valid code before
      // a session JWT is minted, on every login path.
      if (user.mfaEnabled) {
        const outcome = await verifyMfaStepUpCode(user.id, user.mfaSecret, parsed.data.code);
        if (!outcome.ok) {
          await appendAuditEvent({
            organizationId: orgId,
            actorUserId: user.id,
            actorLabel: String(user.displayName ?? 'Unknown').slice(0, 120) || 'Unknown',
            action: 'auth.password_login_failed',
            resourceType: 'user',
            resourceId: user.id,
            outcome: 'denied',
            summary: 'Password sign-in denied: MFA step-up code missing or invalid.',
            correlationId: (req as { correlationId?: string }).correlationId,
            isDemo: false,
          }).catch(() => undefined);
          res.status(401).json({ error: friendlyReason(outcome.reason) || 'Authenticator code required.', mfaRequired: true });
          return;
        }
      }
      await resetFailures(lockKey);
      // Transparent rehash-on-login: legacy hex/v1 credentials are upgraded to
      // the current scrypt-v2 format in BOTH users and better_auth_account.
      // Storage failure never fails the login; the next login/reset retries.
      try {
        const upgrade = await upgradePasswordAfterLegacySignIn({
          userId: user.id,
          password: parsed.data.password,
          verifiedUserHash: user.passwordHash,
          verifiedUserSalt: user.passwordSalt,
        });
        if (!upgrade.upgraded && upgrade.reason !== 'already-current') {
          console.warn('Password credential upgrade skipped after sign-in:', upgrade.reason);
        }
      } catch (err) {
        console.error('Password credential upgrade failed after sign-in:', err instanceof Error ? err.message : 'unknown error');
      }
      await appendAuditEvent({
        organizationId: orgId,
        actorUserId: user.id,
        actorLabel: String(user.displayName ?? 'Unknown').slice(0, 120) || 'Unknown',
        action: 'auth.password_login',
        resourceType: 'user',
        resourceId: user.id,
        outcome: 'allowed',
        summary: 'Signed in with email and password.',
        correlationId: (req as { correlationId?: string }).correlationId,
        isDemo: false,
      }).catch(() => undefined);
      const { token } = await mintBoundSessionJwt({ sub: user.id, org: orgId, role, name: user.displayName, email: user.email }, 'password');
      res.append('Set-Cookie', buildSessionCookie(token));
      res.append('Set-Cookie', buildCsrfCookie(issueCsrfToken(req)));
      res.json({
        token,
        user: { id: user.id, email: user.email, displayName: user.displayName, organizationId: orgId, role, platformRole },
        redirectTo: dashboardPathForRole(role, platformRole),
      });
    } catch (err) {
      console.error('Local sign-in failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to sign in right now.' });
    }
  });

  // POST /api/public/auth/verify-email — confirm ownership of the sign-up address.
  router.post('/verify-email', rateLimit({ name: 'auth.verify_email', capacity: 10, refillPerSecond: 0.2 }), async (req, res) => {
    try {
      const schema = z.object({ token: z.string().min(10).max(4000) });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'A verification token is required.') });
        return;
      }
      const claims = verifyEmailVerificationToken(parsed.data.token);
      if (!claims) {
        res.status(400).json({ error: 'This verification link is invalid or has expired. Request a new one from Settings.' });
        return;
      }
      const [userRow] = await db.select().from(s.users).where(eq(s.users.id, claims.sub)).limit(1);
      if (!userRow || userRow.status !== 'active') {
        res.status(400).json({ error: 'This account is unavailable.' });
        return;
      }
      if (String(claims.email || '').toLowerCase() !== String(userRow.email || '').toLowerCase()) {
        res.status(400).json({ error: 'This verification link no longer matches your account email.' });
        return;
      }
      if (userRow.emailVerified) {
        await withEmailVerificationLock(userRow.id, () => markEmailVerified(userRow, req, 'link'));
        res.json({ ok: true, alreadyVerified: true, ...(claims.next ? { next: claims.next } : {}) });
        return;
      }
      const verified = await withEmailVerificationLock(userRow.id, () => markEmailVerified(userRow, req, 'link'));
      res.json({ ok: true, promoted: verified.promoted, ...(claims.next ? { next: claims.next } : {}) });
    } catch (err) {
      console.error('Email verification failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to verify your email right now.' });
    }
  });

  // POST /api/public/auth/verify-email/code — inline emailed OTP verification.
  // Generic failure for unknown emails, wrong/expired/locked codes and already
  // verified accounts so this endpoint never reveals whether an account exists.
  router.post('/verify-email/code', rateLimit({ name: 'auth.verify_email_code', capacity: 12, refillPerSecond: 0.2 }), async (req, res) => {
    try {
      const schema = z.object({
        email: z.string().max(160).regex(EMAIL_RE),
        code: z.string().max(8),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(GENERIC_VERIFY_CODE_FAILURE);
        return;
      }
      const email = parsed.data.email.trim().toLowerCase();
      if (!(await enforceEmailRateLimit(res, emailRateLimitStore, 'auth.verify_email_code.email', email, VERIFY_CODE_EMAIL_RATE_LIMIT))) return;
      const user = await findUserByEmail(email);
      if (!user || user.status !== 'active' || user.emailVerified) {
        // Clean up a stale outstanding code if the address was verified through
        // the fallback link meanwhile; the request still gets the generic reply.
        if (user?.emailVerified) {
          await emailVerificationCodeService.invalidate(user.id).catch(() => undefined);
        }
        // Uniform crypto work for unknown/inactive/already-verified accounts.
        verifyEmailVerificationCodeHash({ userId: 'usr_unknown', email, code: parsed.data.code, codeHash: '0'.repeat(64) });
        res.status(400).json(GENERIC_VERIFY_CODE_FAILURE);
        return;
      }
      const result: VerifyEmailVerificationCodeResult = await withEmailVerificationLock(user.id, async () => {
        const inner = await emailVerificationCodeService.verify(user.id, user.email, parsed.data.code);
        if (!inner.ok) return inner;
        await markEmailVerified(user, req, 'code');
        return inner;
      });
      if (!result.ok) {
        if (result.reason === 'unavailable') {
          res.status(503).json({ error: 'Email verification is temporarily unavailable. Request a new code shortly.' });
          return;
        }
        res.status(400).json(GENERIC_VERIFY_CODE_FAILURE);
        return;
      }
      res.json({ ok: true, verified: true });
    } catch (err) {
      console.error('Email code verification failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to verify your email right now.' });
    }
  });

  // POST /api/public/auth/verify-email/resend — public resend for the sign-up
  // verification step. The response is always the same generic 202 whether the
  // address is new, unverified, verified or unknown; verified accounts receive
  // the account-exists/sign-in email and never a code.
  router.post('/verify-email/resend', rateLimit({ name: 'auth.resend_verification', capacity: 5, refillPerSecond: 0.1 }), async (req, res) => {
    try {
      const schema = z.object({
        email: z.string().max(160).regex(EMAIL_RE, 'Enter a valid email address.'),
        plan: z.string().max(32).optional(),
        cycle: z.string().max(16).optional(),
        currency: z.string().max(8).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Enter a valid email address.') });
        return;
      }
      const linkHeaders = linkHeaderSchema.safeParse(req.headers);
      if (!linkHeaders.success) {
        res.status(400).json({ error: firstFieldMessage(linkHeaders.error, 'Invalid request headers.') });
        return;
      }
      const email = parsed.data.email.trim().toLowerCase();
      if (!(await enforceEmailRateLimit(res, emailRateLimitStore, 'auth.resend_verification.email', email, RESEND_EMAIL_RATE_LIMIT))) return;
      const checkoutNext = buildSignupCheckoutNext({
        plan: parsed.data.plan,
        cycle: parsed.data.cycle,
        currency: parsed.data.currency,
      });
      const user = await findUserByEmail(email);
      if (user) {
        if (user.emailVerified || user.status !== 'active') {
          fireAndForget('account-exists', () => sendAccountExistsEmail(email));
        } else {
          await sendSignupVerificationEmail({ userId: user.id, email: user.email, req, checkoutNext });
        }
      }
      res.status(202).json(GENERIC_SIGNUP_ACCEPTED);
    } catch {
      // Never let an internal failure turn the resend endpoint into an account
      // oracle: unknown and known addresses get the same generic accepted reply.
      res.status(202).json(GENERIC_SIGNUP_ACCEPTED);
    }
  });

  // POST /api/public/auth/forgot-password — generic response, no account enumeration.
  router.post('/forgot-password', rateLimit({ name: 'auth.forgot_password', capacity: 8, refillPerSecond: 0.2 }), async (req, res) => {
    try {
      const schema = z.object({ email: z.string().max(160).regex(EMAIL_RE, 'Enter a valid email address.') });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Enter a valid email address.') });
        return;
      }
      const linkHeaders = linkHeaderSchema.safeParse(req.headers);
      if (!linkHeaders.success) {
        res.status(400).json({ error: firstFieldMessage(linkHeaders.error, 'Invalid request headers.') });
        return;
      }
      const email = parsed.data.email.trim().toLowerCase();
      if (!(await enforceEmailRateLimit(res, emailRateLimitStore, 'auth.forgot_password.email', email, FORGOT_PASSWORD_EMAIL_RATE_LIMIT))) return;
      const user = await findUserByEmail(email);
      if (user && user.status === 'active' && user.passwordHash) {
        // Rotate the user's reset-token version first: every previously minted
        // reset link for this account stops verifying (single outstanding link).
        const [rotated] = await db
          .update(s.users)
          .set({ passwordResetTokenVersion: sql`${s.users.passwordResetTokenVersion} + 1` })
          .where(eq(s.users.id, user.id))
          .returning({ v: s.users.passwordResetTokenVersion });
        const version = rotated?.v ?? 0;
        const token = mintPasswordResetToken(user.id, user.email, undefined, version);
        if (token) {
          const resetOrigin = localDevOrigin(req) ?? (process.env['APP_URL'] || 'https://tessera.aiazimara.com').replace(/\/$/, '');
          const link = `${resetOrigin}/auth/reset?token=${encodeURIComponent(token)}`;
          fireAndForget('password-reset', () => sendPasswordResetEmail(user.email, link));
          // Founder learns of every reset request; the caller-facing response stays
          // generic so account existence is never enumerated to the requester.
          fireAndForget('password-reset-request-founder', () =>
            sendOpsNotificationEmail(
              supportOpsEmail(),
              `Password reset requested for ${user.email}`,
              `pwrr_${Date.now().toString(36)}`,
              [['Event', 'auth.password_reset_requested'], ['Account', user.email]],
              `A password reset link was requested for ${user.email}.`,
            ),
          );
        }
      }
      res.json({ ok: true, message: 'If an account exists for that email, a password reset link has been sent.' });
    } catch {
      res.json({ ok: true, message: 'If an account exists for that email, a password reset link has been sent.' });
    }
  });

  // POST /api/public/auth/reset-password
  router.post('/reset-password', rateLimit({ name: 'auth.reset_password', capacity: 10, refillPerSecond: 0.2 }), async (req, res) => {
    try {
      const schema = z.object({
        token: z.string().min(10).max(2000),
        password: z.string().min(8, 'Password must be at least 8 characters.').max(200),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid reset request.') });
        return;
      }
      const claims = verifyPasswordResetToken(parsed.data.token);
      if (!claims) {
        res.status(400).json({ error: 'This password reset link is invalid or has expired. Request a new one.' });
        return;
      }
      // Single-use burn: the reset rotates the account's reset-token version, so
      // this link (and every older link) verifies exactly once. The version check
      // races atomically inside the UPDATE, so a replayed token cannot slip through.
      const [userRow] = await db
        .select({
          email: s.users.email,
          displayName: s.users.displayName,
          orgId: s.users.activeOrganizationId,
          resetVersion: s.users.passwordResetTokenVersion,
        })
        .from(s.users)
        .where(eq(s.users.id, claims.sub));
      if (!userRow || typeof claims.v !== 'number' || claims.v !== userRow.resetVersion) {
        res.status(400).json({ error: 'This password reset link is invalid or has expired. Request a new one.' });
        return;
      }
      if (String(claims.email || '').toLowerCase() !== String(userRow.email || '').toLowerCase()) {
        res.status(400).json({ error: 'This password reset link is invalid or has expired. Request a new one.' });
        return;
      }
      const resetVersion = claims.v;
      const { hash, salt } = await hashPassword(parsed.data.password);
      // The single-use version burn, the new users.password_hash/salt, and the
      // Better Auth credential upsert commit together so reset can never leave
      // the two stores on different passwords.
      const updated = await db.transaction(async (tx) => {
        const [row] = await tx
          .update(s.users)
          .set({ passwordHash: hash, passwordSalt: salt, passwordResetTokenVersion: resetVersion + 1, updatedAt: new Date() })
          .where(and(eq(s.users.id, claims.sub), eq(s.users.status, 'active'), eq(s.users.passwordResetTokenVersion, resetVersion)))
          .returning({ id: s.users.id });
        if (!row) return null;
        await tx
          .insert(s.betterAuthAccounts)
          .values({
            id: `bacct_${crypto.randomBytes(10).toString('hex')}`,
            accountId: claims.sub,
            providerId: 'credential',
            userId: claims.sub,
            password: hash,
            createdAt: new Date(),
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [s.betterAuthAccounts.providerId, s.betterAuthAccounts.accountId],
            set: { password: hash, updatedAt: new Date() },
          });
        return row;
      });
      if (!updated) {
        res.status(400).json({ error: 'This password reset link is invalid or has expired. Request a new one.' });
        return;
      }
      const orgIdReset = userRow.orgId ?? `org_${claims.sub}`;
      let revocationFailed = false;
      try {
        await withSystemDb(async (sys) => {
          await sys.update(s.sessions).set({ revoked: true }).where(eq(s.sessions.userId, claims.sub));
          await sys.delete(s.betterAuthSessions).where(eq(s.betterAuthSessions.userId, claims.sub));
          // B-02: a password reset is account recovery; any passkey enrolled before
          // it (possibly by a session thief) must not survive the reset.
          await sys.delete(s.webauthnCredentials).where(eq(s.webauthnCredentials.userId, claims.sub));
        });
      } catch (err) {
        revocationFailed = true;
        console.error('Password reset session/passkey revocation failed:', err instanceof Error ? err.message : err);
        // D1: fail closed - the reset already committed, but old sessions/passkeys
        // may have survived, so surface a security event and refuse the ok.
        await scopeRequestTenant(orgIdReset);
        await recordSecurityEvent({
          organizationId: orgIdReset,
          severity: 'high',
          eventType: 'auth.password_reset_revocation_failed',
          summary: `Password reset completed for user ${claims.sub} but session/passkey revocation failed; old credentials may still be valid.`,
        }).catch(() => undefined);
      }
      if (revocationFailed) {
        res.status(500).json({ error: 'Password updated, but old sessions could not be revoked; sign out everywhere manually.' });
        return;
      }
      // Post-change notifications: user confirmation, founder security notice,
      // audit chain entry and security event so a takeover cannot pass silently.
      const orgId = userRow.orgId ?? `org_${claims.sub}`;
      // Public reset flow has no actor: scope the request client so the audit
      // chain and security event below are written instead of failing on RLS.
      await scopeRequestTenant(orgId);
      fireAndForget('password-changed-user', () => sendPasswordChangedEmail(userRow.email, userRow.displayName || 'there'));
      fireAndForget('password-changed-founder', () =>
        sendOpsNotificationEmail(
          supportOpsEmail(),
          `Password reset completed for ${userRow.email}`,
          `pwrc_${Date.now().toString(36)}`,
          [['Event', 'auth.password_reset_completed'], ['Account', userRow.email]],
          `A password reset was completed for ${userRow.email}; if this was not the account owner, treat it as account takeover.`,
        ),
      );
      await appendAuditEvent({
        organizationId: orgId,
        actorUserId: claims.sub,
        actorLabel: userRow.displayName || 'unknown',
        action: 'auth.password_reset_completed',
        resourceType: 'user',
        resourceId: claims.sub,
        outcome: 'allowed',
        summary: `Password reset completed for account ${claims.sub} via reset link.`,
        correlationId: (req as { correlationId?: string }).correlationId,
      });
      await recordSecurityEvent({
        organizationId: orgId,
        severity: 'high',
        eventType: 'auth.password_reset_completed',
        summary: `Password reset completed for user ${claims.sub}; possible account takeover if not requested by the account owner.`,
      });
      res.json({ ok: true, message: 'Password updated. You can now sign in with your new password.' });
    } catch (err) {
      console.error('Password reset failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to reset your password right now.' });
    }
  });

  return router;
}
