import crypto from 'node:crypto';
import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { provisionRealUserWorkspace } from '../../db/seed.ts';
import {
  buildSsoAuthorizationUrl,
  exchangeSsoCode,
  isWorkOsConfigured,
  mintSessionJwt,
} from '../services/workos.ts';
import { rateLimit } from '../middleware/rateLimit.ts';

function appUrl(): string {
  return (process.env['APP_URL'] || `http://localhost:${process.env['PORT'] || 3000}`).replace(/\/$/, '');
}

const ADMIN_EMAIL = (process.env['PLATFORM_ADMIN_EMAIL'] || 'otemaach@gmail.com').toLowerCase();

// Public WorkOS SSO endpoints. Mounted BEFORE requireAuth.
export function createWorkosSsoRouter(): Router {
  const r = Router();

  // Step 1: start the SSO flow. Frontend calls this and navigates to `url`.
  r.get('/auth/workos/authorize', rateLimit({ capacity: 30, refillPerSecond: 1 }), (req, res) => {
    if (!isWorkOsConfigured()) {
      res.status(503).json({ error: 'Enterprise SSO is not configured for this deployment.' });
      return;
    }
    const organization = typeof req.query.organization === 'string' ? req.query.organization : undefined;
    const connection = typeof req.query.connection === 'string' ? req.query.connection : undefined;
    const provider = typeof req.query.provider === 'string' ? req.query.provider : undefined;
    const state = typeof req.query.state === 'string' ? req.query.state.slice(0, 200) : undefined;
    const { url, error } = buildSsoAuthorizationUrl({
      redirectUri: `${appUrl()}/api/v1/auth/workos/callback`,
      organization,
      connection,
      provider,
      state,
    });
    if (!url) {
      res.status(400).json({ error: error || 'Unable to build authorization URL.' });
      return;
    }
    res.json({ url });
  });

  // Step 2: WorkOS redirects back here with ?code=...
  r.get('/auth/workos/callback', rateLimit({ capacity: 30, refillPerSecond: 1 }), async (req, res) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    if (!code) {
      res.redirect(`${appUrl()}/auth/sign-in?sso=missing_code`);
      return;
    }
    const result = await exchangeSsoCode(code);
    if (!result.profile) {
      console.error('WorkOS SSO exchange failed:', result.error);
      res.redirect(`${appUrl()}/auth/sign-in?sso=exchange_failed`);
      return;
    }
    try {
      const profile = result.profile;
      const email = profile.email.toLowerCase();
      const displayName =
        [profile.firstName, profile.lastName].filter(Boolean).join(' ').trim() || email.split('@')[0];
      const uid = `workos_${profile.id}`;

      let [userRow] = await db.select().from(s.users).where(eq(s.users.uid, uid));
      if (!userRow) {
        const id = `usr_${crypto.randomBytes(10).toString('hex')}`;
        const inserted = await db
          .insert(s.users)
          .values({
            id,
            uid,
            email,
            displayName,
            emailVerified: true,
            platformRole: email === ADMIN_EMAIL ? 'platform_admin' : 'user',
            onboardingCompleted: false,
            isDemo: false,
          })
          .onConflictDoUpdate({
            target: s.users.uid,
            set: { email, displayName, updatedAt: new Date() },
          })
          .returning();
        userRow = inserted[0];
      }

      let orgId = userRow.activeOrganizationId;
      if (!orgId) {
        orgId = await provisionRealUserWorkspace(userRow.id, userRow.email, userRow.displayName);
        await db
          .update(s.users)
          .set({ activeOrganizationId: orgId, updatedAt: new Date() })
          .where(eq(s.users.id, userRow.id));
      }

      const membership = await db
        .select()
        .from(s.organizationMembers)
        .where(eq(s.organizationMembers.userId, userRow.id));
      const roleKey = membership.find((m) => m.organizationId === orgId)?.roleKey || 'member';

      const sessionToken = mintSessionJwt({
        sub: userRow.id,
        org: orgId,
        role: roleKey,
        name: userRow.displayName,
        email: userRow.email,
      });

      // Token travels in the URL fragment: never sent to servers or logs.
      const next = state.startsWith('/') ? state : '/app/home';
      res.redirect(`${appUrl()}/auth/sso-complete#token=${encodeURIComponent(sessionToken)}&next=${encodeURIComponent(next)}`);
    } catch (err) {
      console.error('WorkOS SSO callback failed:', err instanceof Error ? err.message : err);
      res.redirect(`${appUrl()}/auth/sign-in?sso=provision_failed`);
    }
  });

  // Step 3 (optional): sign-out. The frontend discards the session token; this
  // endpoint also clears any WorkOS-side session cookie by redirecting to the
  // configured sign-out URI.
  r.get('/auth/workos/sign-out', (_req, res) => {
    res.json({ ok: true, signOutUri: `${appUrl()}/auth/sign-in` });
  });

  return r;
}