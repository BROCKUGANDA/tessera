import crypto from 'node:crypto';
import { Router } from 'express';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, bypassScope, scopeRequestTenant } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { provisionRealUserWorkspace } from '../../db/seed.ts';
import { shouldBootstrapPlatformAdmin } from '../services/adminBootstrap.ts';
import { appendAuditEvent } from '../services/audit.ts';
import { fireAndForget, sendFounderAccountEventEmail, sendPasswordResetEmail, sendWelcomeEmail } from '../services/email.ts';
import { hashPassword, mintPasswordResetToken, verifyPassword, verifyPasswordResetToken } from '../services/localAuth.ts';
import { rateLimit } from '../middleware/rateLimit.ts';
import { mintSessionJwt } from '../services/sessionJwt.ts';
import { creditReferralSignup } from '../services/referral.ts';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function dashboardForRole(role: string, platformRole: string): string {
  if (platformRole === 'platform_admin' || role === 'platform_admin') return '/platform/tenants';
  if (role === 'org_admin') return '/org/overview';
  return '/app/home';
}

async function findUserByEmail(email: string) {
  const [row] = await bypassScope(() =>
    db.select().from(s.users).where(sql`lower(${s.users.email}) = ${email}`).limit(1),
  );
  return row ?? null;
}

export function createLocalAuthRouter(): Router {
  const router = Router();

  // POST /api/public/auth/sign-up
  router.post('/sign-up', rateLimit({ capacity: 10, refillPerSecond: 0.2 }), async (req, res) => {
    try {
      const schema = z.object({
        fullName: z.string().min(2).max(120),
        email: z.string().max(160).regex(EMAIL_RE, 'Enter a valid email address.'),
        password: z.string().min(8, 'Password must be at least 8 characters.').max(200),
        accountType: z.enum(['organization', 'individual']).default('organization'),
        ref: z.string().max(40).optional().default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Complete all required fields.' });
        return;
      }
      const email = parsed.data.email.trim().toLowerCase();
      const fullName = parsed.data.fullName.trim();
      const existing = await findUserByEmail(email);
      if (existing) {
        res.status(409).json({ error: 'An account already exists for this email address. Try signing in instead.' });
        return;
      }

      const { hash, salt } = hashPassword(parsed.data.password);
      const userId = `usr_${crypto.randomBytes(10).toString('hex')}`;
      const uid = `local_${crypto.randomBytes(12).toString('hex')}`;
      const isPlatformAdmin = shouldBootstrapPlatformAdmin(email, true);
      const [userRow] = await db
        .insert(s.users)
        .values({
          id: userId,
          uid,
          email,
          passwordHash: hash,
          passwordSalt: salt,
          displayName: fullName,
          emailVerified: true,
          platformRole: isPlatformAdmin ? 'platform_admin' : 'user',
          onboardingCompleted: true,
          isDemo: false,
        })
        .returning();
      if (!userRow) {
        res.status(500).json({ error: 'Unable to create your account.' });
        return;
      }

      await scopeRequestTenant(`org_${userId}`);
      const workspaceRole = parsed.data.accountType === 'individual' ? 'member' : 'org_admin';
      const orgId = await provisionRealUserWorkspace(userId, email, fullName, workspaceRole);
      await db.update(s.users).set({ activeOrganizationId: orgId, updatedAt: new Date() }).where(eq(s.users.id, userId));
      const [membership] = await db
        .select()
        .from(s.organizationMembers)
        .where(and(eq(s.organizationMembers.organizationId, orgId), eq(s.organizationMembers.userId, userId)));
      const role = isPlatformAdmin ? 'platform_admin' : (membership?.roleKey || workspaceRole);
      const platformRole = isPlatformAdmin ? 'platform_admin' : 'user';
      const token = mintSessionJwt({ sub: userId, org: orgId, role, name: fullName, email });
      void creditReferralSignup(parsed.data.ref || undefined);
      fireAndForget('welcome', () => sendWelcomeEmail(email, fullName));
      fireAndForget('founder-signup', () => sendFounderAccountEventEmail('New account created', email, fullName, 'Email & password'));
      await appendAuditEvent({
        organizationId: orgId,
        actorUserId: userId,
        actorLabel: fullName,
        action: 'auth.local_signup',
        resourceType: 'user',
        resourceId: userId,
        summary: 'Created a first-party Tessera account and provisioned its private workspace.',
        correlationId: (req as { correlationId?: string }).correlationId,
        isDemo: false,
      }).catch(() => undefined);

      res.status(201).json({
        token,
        user: { id: userId, email, displayName: fullName, organizationId: orgId, role, platformRole },
        redirectTo: dashboardForRole(role, platformRole),
      });
    } catch (err) {
      console.error('Local sign-up failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to create your account right now.' });
    }
  });

  // POST /api/public/auth/sign-in
  router.post('/sign-in', rateLimit({ capacity: 20, refillPerSecond: 0.4 }), async (req, res) => {
    try {
      const schema = z.object({
        email: z.string().max(160).regex(EMAIL_RE, 'Enter a valid email address.'),
        password: z.string().min(1).max(200),
        ref: z.string().max(40).optional().default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter your email and password.' });
        return;
      }
      const email = parsed.data.email.trim().toLowerCase();
      const user = await findUserByEmail(email);
      if (!user || !verifyPassword(parsed.data.password, user.passwordHash, user.passwordSalt)) {
        res.status(401).json({ error: 'Invalid email address or password.' });
        return;
      }
      if (user.status === 'deactivated') {
        res.status(403).json({ error: 'This account has been deactivated. Contact founder@aiazimara.com.' });
        return;
      }
      if (user.status === 'pending_deletion') {
        res.status(403).json({ error: 'This account is pending deletion. Sign in is disabled while deletion is scheduled.' });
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
        res.status(403).json({
          error: membership
            ? 'Your membership in this workspace is not active. Contact your workspace administrator.'
            : 'Your account is no longer a member of this workspace.',
        });
        return;
      }
      const role = isPlatformAdmin ? 'platform_admin' : (membership?.roleKey || 'member');
      const platformRole = isPlatformAdmin ? 'platform_admin' : 'user';
      const token = mintSessionJwt({ sub: user.id, org: orgId, role, name: user.displayName, email: user.email });
      void creditReferralSignup(parsed.data.ref || undefined);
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

  // POST /api/public/auth/forgot-password — generic response, no account enumeration.
  router.post('/forgot-password', rateLimit({ capacity: 8, refillPerSecond: 0.2 }), async (req, res) => {
    try {
      const schema = z.object({ email: z.string().max(160).regex(EMAIL_RE) });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Enter a valid email address.' });
        return;
      }
      const email = parsed.data.email.trim().toLowerCase();
      const user = await findUserByEmail(email);
      if (user && user.status === 'active' && user.passwordHash) {
        const token = mintPasswordResetToken(user.id, user.email);
        if (token) {
          const link = `${(process.env['APP_URL'] || 'https://tessera.aiazimara.com').replace(/\/$/, '')}/auth/reset?token=${encodeURIComponent(token)}`;
          fireAndForget('password-reset', () => sendPasswordResetEmail(user.email, link));
        }
      }
      res.json({ ok: true, message: 'If an account exists for that email, a password reset link has been sent.' });
    } catch {
      res.json({ ok: true, message: 'If an account exists for that email, a password reset link has been sent.' });
    }
  });

  // POST /api/public/auth/reset-password
  router.post('/reset-password', rateLimit({ capacity: 10, refillPerSecond: 0.2 }), async (req, res) => {
    try {
      const schema = z.object({
        token: z.string().min(10).max(2000),
        password: z.string().min(8, 'Password must be at least 8 characters.').max(200),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid reset request.' });
        return;
      }
      const claims = verifyPasswordResetToken(parsed.data.token);
      if (!claims) {
        res.status(400).json({ error: 'This password reset link is invalid or has expired. Request a new one.' });
        return;
      }
      const { hash, salt } = hashPassword(parsed.data.password);
      const [updated] = await db
        .update(s.users)
        .set({ passwordHash: hash, passwordSalt: salt, updatedAt: new Date() })
        .where(and(eq(s.users.id, claims.sub), eq(s.users.status, 'active')))
        .returning({ id: s.users.id });
      if (!updated) {
        res.status(400).json({ error: 'This account is unavailable. Contact founder@aiazimara.com.' });
        return;
      }
      await db.update(s.sessions).set({ revoked: true }).where(eq(s.sessions.userId, claims.sub)).catch(() => undefined);
      res.json({ ok: true, message: 'Password updated. You can now sign in with your new password.' });
    } catch (err) {
      console.error('Password reset failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to reset your password right now.' });
    }
  });

  return router;
}
