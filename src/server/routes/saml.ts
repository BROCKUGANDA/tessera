import crypto from 'node:crypto';
import express from 'express';
import { Router, type Request } from 'express';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { SAML } from '@node-saml/node-saml';
import { eq, and, ne } from 'drizzle-orm';
import { db, bypassScope, withSystemDb, scopeRequestTenant } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { mintBoundSessionJwt } from '../../server/services/sessionJwt.ts';
import { buildCsrfCookie, buildSessionCookie, issueCsrfToken } from '../cookies.ts';
import { dashboardPathForRole } from '../../lib/dashboard.ts';

function getAppOrigin(req: Request): string {
  const configured = (process.env['APP_URL'] || '').trim().replace(/\/$/, '');
  if (configured && configured.startsWith('http')) return configured;
  const proto = (req.headers?.['x-forwarded-proto'] || req.protocol || 'http') as string;
  const host = (req.headers?.['host'] || 'localhost:3000') as string;
  return `${proto}://${host}`;
}

// JIT provisioning gates: the org's SSO policy must allow the asserted identity's
// domain, and a default role is validated before insert (never platform_admin).
const JIT_SAFE_ROLES = ['member', 'relationship_manager', 'org_admin'];

function jitSafeRole(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  return JIT_SAFE_ROLES.includes(value) ? value : 'member';
}

function emailDomainAllowed(
  email: string,
  org: { domain?: string | null; domainVerified?: boolean | null },
  cfg: { allowedDomains?: string[] | null },
): boolean {
  const at = email.indexOf('@');
  if (at <= 0 || at === email.length - 1) return false;
  const domain = email.slice(at + 1).toLowerCase();
  const allowed = Array.isArray(cfg.allowedDomains)
    ? cfg.allowedDomains.map((d) => String(d ?? '').toLowerCase().replace(/^@+/, ''))
    : [];
  if (allowed.some((d) => d.length > 0 && d === domain)) return true;
  if (Boolean(org.domainVerified) && String(org.domain ?? '').toLowerCase() === domain) return true;
  return false;
}

/** True when the user holds an active-org pointer or membership in another org. */
async function userBelongsToOtherWorkspace(userId: string, orgId: string, activeOrganizationId: string | null | undefined): Promise<boolean> {
  if (activeOrganizationId && activeOrganizationId !== orgId) return true;
  try {
    return await withSystemDb(async (sys) => {
      const rows = await sys
        .select({ id: s.organizationMembers.id })
        .from(s.organizationMembers)
        .where(and(eq(s.organizationMembers.userId, userId), ne(s.organizationMembers.organizationId, orgId)))
        .limit(1);
      return rows.length > 0;
    });
  } catch {
    return true; // fail closed: refuse JIT when the cross-org check cannot run
  }
}

export function createSamlRouter(): Router {
  const router = createSafeRouter();
  router.use(express.urlencoded({ extended: false }));

  async function loadConfig(orgId: string) {
    const [org] = await bypassScope(() =>
      db.select().from(s.organizations).where(eq(s.organizations.id, orgId)).limit(1),
    );
    const [cfg] = await bypassScope(() =>
      db.select().from(s.ssoConfigs).where(eq(s.ssoConfigs.organizationId, orgId)).limit(1),
    );
    return { org, cfg };
  }

  router.get('/metadata/:orgId', async (req, res) => {
    try {
      const orgId = String(req.params.orgId);
      const { cfg } = await loadConfig(orgId);
      const origin = getAppOrigin(req);
      const sp = new SAML({
        issuer: `${origin}/saml/metadata/${orgId}`,
        callbackUrl: `${origin}/api/auth/saml/acs/${orgId}`,
        idpCert: (cfg?.idpCertificate || undefined) as any,
      });
      const xml = sp.generateServiceProviderMetadata(null, null);
      res.type('application/xml').send(xml);
    } catch (err) {
      res.status(500).send('Unable to generate SAML metadata.');
    }
  });

  router.post('/acs/:orgId', async (req, res) => {
    try {
      const orgId = String(req.params.orgId);
      const { org, cfg } = await loadConfig(orgId);
      if (!org || !cfg || cfg.providerType !== 'saml' || !cfg.enabled) {
        res.status(403).send('SSO is not enabled for this organization.');
        return;
      }
      const origin = getAppOrigin(req);
      const saml = new SAML({
        issuer: `${origin}/saml/metadata/${orgId}`,
        callbackUrl: `${origin}/api/auth/saml/acs/${orgId}`,
        idpCert: cfg.idpCertificate as any,
      });
      const samlResponse = String(req.body?.SAMLResponse ?? '');
      if (samlResponse.length > 512_000) {
        res.status(400).send('Invalid SAML response.');
        return;
      }
      const { profile } = await saml.validatePostResponseAsync({
        SAMLResponse: samlResponse,
      });
      if (!profile) {
        res.status(401).send('Invalid SAML response.');
        return;
      }
      const email = String(profile.nameID ?? profile.email ?? '').trim().toLowerCase();
      if (!email) {
        res.status(400).send('SAML response did not include a usable identity.');
        return;
      }
      // Tenant-scope the ACS to the org before any membership lookup: organization
      // members are RLS tenant-scoped and this public route starts with no tenant GUC.
      await scopeRequestTenant(orgId);
      let [user] = await bypassScope(() =>
        db.select().from(s.users).where(eq(s.users.email, email)).limit(1),
      );
      if (!user) {
        if (!cfg.jitProvisioning) {
          res.status(403).send('User is not provisioned for this organization.');
          return;
        }
        // JIT provisions only identities the org's SSO policy allows: the asserted
        // email's domain must be in allowedDomains (or the org's verified domain).
        if (!emailDomainAllowed(email, org, cfg)) {
          res.status(403).send('SSO provisioning is restricted to allowed domains.');
          return;
        }
        const id = `usr_${crypto.randomBytes(8).toString('hex')}`;
        await bypassScope(() =>
          db.insert(s.users).values({
            id,
            uid: id,
            email,
            displayName: String(profile.displayName ?? profile.nameID ?? email),
            emailVerified: true,
            platformRole: 'user',
            status: 'active',
            // F7: non-platform-admin SSO JIT users land on the 5-step onboarding
            // like password sign-ups (emailVerified stays true so SSO works);
            // platform operators skip onboarding and go straight to platform ops.
            onboardingCompleted: false,
            activeOrganizationId: orgId,
            isDemo: false,
          }),
        );
        [user] = await bypassScope(() =>
          db.select().from(s.users).where(eq(s.users.id, id)).limit(1),
        );
      }
      if (!user) {
        res.status(500).send('Unable to provision user.');
        return;
      }
      const [existingMember] = await bypassScope(() =>
        db.select().from(s.organizationMembers).where(
          and(eq(s.organizationMembers.organizationId, orgId), eq(s.organizationMembers.userId, user.id)),
        ).limit(1),
      );
      if (!existingMember) {
        if (!cfg.jitProvisioning) {
          res.status(403).send('User is not a member of this organization.');
          return;
        }
        // JIT membership provisioning stays domain-gated, never provisions a user
        // whose account already belongs to another workspace (cross-org membership
        // injection), and never inserts an unvalidated defaultRole.
        if (!emailDomainAllowed(email, org, cfg)) {
          res.status(403).send('SSO provisioning is restricted to allowed domains.');
          return;
        }
        if (await userBelongsToOtherWorkspace(user.id, orgId, user.activeOrganizationId)) {
          res.status(403).send('This account already belongs to another workspace. Sign in there or use its invitation flow.');
          return;
        }
        const jitRoleKey = jitSafeRole(cfg.defaultRole);
        await bypassScope(() =>
          db.insert(s.organizationMembers).values({
            id: `om_${crypto.randomBytes(8).toString('hex')}`,
            organizationId: orgId,
            userId: user.id,
            roleKey: jitRoleKey,
            status: 'active',
            isDemo: false,
          }),
        );
      }
      const role = existingMember?.roleKey ?? jitSafeRole(cfg.defaultRole);
      const { token } = await mintBoundSessionJwt(
        { sub: user.id, org: orgId, role, name: user.displayName, email: user.email },
        'saml_sso',
      );
      // SSO login establishes the same HttpOnly cookie session as password and
      // passkey login. Never put the bearer JWT in a redirect URL: it would leak
      // into browser history, referrers and access logs.
      res.append('Set-Cookie', buildSessionCookie(token));
      res.append('Set-Cookie', buildCsrfCookie(issueCsrfToken(req)));
      const platformRole = user.platformRole === 'platform_admin' ? 'platform_admin' : 'user';
      const redirect = `${getAppOrigin(req)}${dashboardPathForRole(role, platformRole)}`;
      res.redirect(302, redirect);
    } catch (err) {
      res.status(401).send('SAML assertion validation failed.');
    }
  });

  return router;
}
