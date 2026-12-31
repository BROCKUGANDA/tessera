import { friendlyReason } from './introductions.ts';
import crypto from 'node:crypto';
import { Router } from 'express';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { firstFieldMessage } from '../zodFriendly.ts';
import { localDevOrigin } from '../devOrigin.ts';
import { db, scopeRequestTenant, withSystemDb } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { provisionRealUserWorkspace } from '../../db/seed.ts';
import { shouldBootstrapPlatformAdmin } from '../services/adminBootstrap.ts';
import { appendAuditEvent, recordSecurityEvent } from '../services/audit.ts';
import { fireAndForget, sendAccountExistsEmail, sendFounderAccountEventEmail, sendOpsNotificationEmail, sendPasswordChangedEmail, sendPasswordResetEmail, sendVerificationEmail, sendWelcomeEmail, supportOpsEmail } from '../services/email.ts';
import { hashPassword, mintEmailVerificationToken, mintPasswordResetToken, timingEqualizer, verifyEmailVerificationToken, verifyPassword, verifyPasswordResetToken } from '../services/localAuth.ts';
import { encodeBetterAuthPassword } from '../services/betterAuthPassword.ts';
import { isLocked, recordFailure, resetFailures } from '../services/lockout.ts';
import { verifyMfaStepUpCode } from '../services/mfaStepUp.ts';
import { rateLimit } from '../middleware/rateLimit.ts';
import { mintBoundSessionJwt } from '../services/sessionJwt.ts';
import { creditReferralSignup } from '../services/referral.ts';
import { buildCsrfCookie, buildSessionCookie, issueCsrfToken } from '../cookies.ts';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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

function verificationLink(userId: string, email: string, req?: { headers?: unknown; protocol?: unknown }): string {
  const token = mintEmailVerificationToken(userId, email);
  if (!token) return '';
  const configured = (process.env['APP_URL'] || 'https://tessera.aiazimara.com').replace(/\/$/, '');
  const base = req ? localDevOrigin(req) ?? configured : configured;
  return `${base}/auth/verify?token=${encodeURIComponent(token)}`;
}

function dashboardForRole(role: string, platformRole: string): string {
  if (platformRole === 'platform_admin' || role === 'platform_admin') return '/platform/tenants';
  if (role === 'org_admin') return '/org/overview';
  return '/app/home';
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

export function createLocalAuthRouter(): Router {
  const router = createSafeRouter();

  // POST /api/public/auth/sign-up
  router.post('/sign-up', rateLimit({ name: 'auth.signup', capacity: 10, refillPerSecond: 0.2 }), async (req, res) => {
    try {
      const schema = z.object({
        fullName: z.string().min(2).max(120),
        email: z.string().max(160).regex(EMAIL_RE, 'Enter a valid email address.'),
        password: z.string().min(8, 'Password must be at least 8 characters.').max(200),
        role: z.enum(['member', 'relationship_manager', 'org_admin']).default('member'),
        ref: z.string().max(40).optional().default(''),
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
      const existing = await findUserByEmail(email);
      if (existing) {
        // B-11: never reveal whether an email is registered. The same accepted
        // response is returned for new and existing addresses; the existing
        // account holder gets a sign-in reminder instead.
        fireAndForget('account-exists', () => sendAccountExistsEmail(email));
        res.status(202).json({ accepted: true, message: 'Check your inbox to continue.' });
        return;
      }

      const { hash, salt } = hashPassword(parsed.data.password);
      const userId = `usr_${crypto.randomBytes(10).toString('hex')}`;
      const uid = `local_${crypto.randomBytes(12).toString('hex')}`;
      // Sign-up never marks the email verified: the account starts unverified and
      // platform_admin bootstrap only happens after the email is verified (see
      // POST /api/public/auth/verify-email). An unverified registration can never
      // be promoted.
      const [userRow] = await db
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
      if (!userRow) {
        res.status(500).json({ error: 'Unable to create your account.' });
        return;
      }
      // Keep Better Auth's credential account in lockstep with the legacy
      // users.password_hash/password_salt columns so the Better Auth sign-in
      // cutover works for accounts created after the migration.
      await db.insert(s.betterAuthAccounts).values({
        id: `bacct_${crypto.randomBytes(10).toString('hex')}`,
        accountId: userId,
        providerId: 'credential',
        userId,
        password: encodeBetterAuthPassword(salt, hash),
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await scopeRequestTenant(`org_${userId}`);
      const workspaceRole = parsed.data.role;
      const orgId = await provisionRealUserWorkspace(userId, email, fullName, workspaceRole);
      await db.update(s.users).set({ activeOrganizationId: orgId, updatedAt: new Date() }).where(eq(s.users.id, userId));
      void creditReferralSignup(parsed.data.ref || undefined, orgId);
      fireAndForget('welcome', () => sendWelcomeEmail(email, fullName));
      fireAndForget('verify-email', () => sendVerificationEmail(email, verificationLink(userId, email, req)));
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
      res.status(202).json({ accepted: true, message: 'Check your inbox to continue.' });
    } catch (err) {
      console.error('Local sign-up failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to create your account right now.' });
    }
  });

  // POST /api/public/auth/sign-in
  router.post('/sign-in', rateLimit({ name: 'auth.signin', capacity: 20, refillPerSecond: 0.4 }), async (req, res) => {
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
      // timingEqualizer: unknown emails still pay the scrypt cost so response
      // timing does not reveal whether the account exists.
      let passwordOk = false;
      if (user) {
        passwordOk = verifyPassword(parsed.data.password, user.passwordHash, user.passwordSalt);
      } else {
        timingEqualizer(parsed.data.password);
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
        orgId = await provisionRealUserWorkspace(user.id, user.email, user.displayName, 'member');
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
        redirectTo: dashboardForRole(role, platformRole),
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
        res.json({ ok: true, alreadyVerified: true });
        return;
      }
      await db.update(s.users).set({ emailVerified: true, updatedAt: new Date() }).where(eq(s.users.id, userRow.id));
      // Verified email granted platform-admin only when creating the first admin
      // account; once any platform admin exists, a matching email is never
      // silently promoted (R3-B-09).
      const [existingAdmin] = await db
        .select({ id: s.users.id })
        .from(s.users)
        .where(eq(s.users.platformRole, 'platform_admin'))
        .limit(1);
      const promoted =
        shouldBootstrapPlatformAdmin(userRow.email, true, process.env['PLATFORM_ADMIN_EMAIL'], !existingAdmin) &&
        userRow.platformRole === 'user';
      if (promoted) {
        await db.update(s.users).set({ platformRole: 'platform_admin' }).where(eq(s.users.id, userRow.id));
      }
      await appendAuditEvent({
        organizationId: userRow.activeOrganizationId ?? `org_${userRow.id}`,
        actorUserId: userRow.id,
        actorLabel: userRow.displayName,
        action: promoted ? 'auth.email_verified_platform_bootstrap' : 'auth.email_verified',
        resourceType: 'user',
        resourceId: userRow.id,
        outcome: 'allowed',
        summary: promoted ? 'Email verified; platform-admin bootstrap granted.' : 'Email verified.',
        correlationId: (req as { correlationId?: string }).correlationId,
        isDemo: Boolean(userRow.isDemo),
      }).catch(() => undefined);
      res.json({ ok: true, promoted: Boolean(promoted) });
    } catch (err) {
      console.error('Email verification failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to verify your email right now.' });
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
      const { hash, salt } = hashPassword(parsed.data.password);
      const [updated] = await db
        .update(s.users)
        .set({ passwordHash: hash, passwordSalt: salt, passwordResetTokenVersion: claims.v + 1, updatedAt: new Date() })
        .where(and(eq(s.users.id, claims.sub), eq(s.users.status, 'active'), eq(s.users.passwordResetTokenVersion, claims.v)))
        .returning({ id: s.users.id });
      if (!updated) {
        res.status(400).json({ error: 'This password reset link is invalid or has expired. Request a new one.' });
        return;
      }
      await withSystemDb(async (sys) => {
        await sys.update(s.sessions).set({ revoked: true }).where(eq(s.sessions.userId, claims.sub));
        const encoded = encodeBetterAuthPassword(salt, hash);
        await sys
          .insert(s.betterAuthAccounts)
          .values({
            id: `bacct_${crypto.randomBytes(10).toString('hex')}`,
            accountId: claims.sub,
            providerId: 'credential',
            userId: claims.sub,
            password: encoded,
            createdAt: new Date(),
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [s.betterAuthAccounts.providerId, s.betterAuthAccounts.accountId],
            set: { password: encoded, updatedAt: new Date() },
          });
        await sys.delete(s.betterAuthSessions).where(eq(s.betterAuthSessions.userId, claims.sub));
        // B-02: a password reset is account recovery; any passkey enrolled before
        // it (possibly by a session thief) must not survive the reset.
        await sys.delete(s.webauthnCredentials).where(eq(s.webauthnCredentials.userId, claims.sub));
      }).catch((err) => console.error('Password reset session/passkey revocation failed:', err instanceof Error ? err.message : err));
      // Post-change notifications: user confirmation, founder security notice,
      // audit chain entry and security event so a takeover cannot pass silently.
      const orgId = userRow.orgId ?? `org_${claims.sub}`;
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
