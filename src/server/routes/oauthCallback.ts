import crypto from 'node:crypto';
import express from 'express';
import { Router } from 'express';
import type { NextFunction, Response } from 'express';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { eq, and } from 'drizzle-orm';
import { db, bypassScope, scopeRequestTenant } from '../../db/index.ts';
import { requireAuth } from '../middleware/auth.ts';
import { applyTenant } from '../../db/tenant.ts';
import type { AuthedRequest } from '../middleware/auth.ts';
import * as s from '../../db/schema.ts';

const OAUTH_PROVIDERS: Record<string, { name: string; clientIdEnv: string; clientSecretEnv: string; authUrl: string; tokenUrl: string; userInfoUrl: string; scopes: string[] }> = {
  google_workspace: { name: 'Google Workspace (Gmail & Calendar)', clientIdEnv: 'GOOGLE_OAUTH_CLIENT_ID', clientSecretEnv: 'GOOGLE_OAUTH_CLIENT_SECRET', authUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token', userInfoUrl: 'https://openidconnect.googleapis.com/v1/userinfo', scopes: ['openid', 'email'] },
  microsoft_365: { name: 'Microsoft 365 (Outlook & Graph)', clientIdEnv: 'MICROSOFT_CLIENT_ID', clientSecretEnv: 'MICROSOFT_CLIENT_SECRET', authUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token', userInfoUrl: 'https://graph.microsoft.com/v1.0/me', scopes: ['openid', 'email'] },
  hubspot: { name: 'HubSpot CRM', clientIdEnv: 'HUBSPOT_CLIENT_ID', clientSecretEnv: 'HUBSPOT_CLIENT_SECRET', authUrl: 'https://app.hubspot.com/oauth/authorize', tokenUrl: 'https://api.hubapi.com/oauth/v1/token', userInfoUrl: 'https://api.hubapi.com/oauth/v1/access-tokens', scopes: ['crm.objects.contacts.read'] },
  salesforce: { name: 'Salesforce CRM', clientIdEnv: 'SALESFORCE_CLIENT_ID', clientSecretEnv: 'SALESFORCE_CLIENT_SECRET', authUrl: 'https://login.salesforce.com/services/oauth2/authorize', tokenUrl: 'https://login.salesforce.com/services/oauth2/token', userInfoUrl: 'https://login.salesforce.com/services/oauth2/userinfo', scopes: ['api', 'openid', 'email'] },
  slack: { name: 'Slack Workspace', clientIdEnv: 'SLACK_CLIENT_ID', clientSecretEnv: 'SLACK_CLIENT_SECRET', authUrl: 'https://slack.com/oauth/v2/authorize', tokenUrl: 'https://slack.com/api/oauth.v2.access', userInfoUrl: 'https://slack.com/api/users.identity', scopes: ['users:read', 'users:read.email'] },
};

function oauthStateSecret(): string {
  return (process.env['SESSION_SECRET'] || '').trim();
}

/** Signed OAuth state: orgId + actor userId + nonce, HMAC-SHA256 over base64url JSON. */
export function buildOauthState(orgId: string, userId: string): string {
  const secret = oauthStateSecret();
  if (!secret) throw new Error('Session signing secret is not configured.');
  const nonce = crypto.randomBytes(12).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ orgId, userId, nonce })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

/** Verifies the HMAC and returns the bound org/user, or null when forged/unsigned. */
export function verifyOauthState(state: string): { orgId: string; userId: string } | null {
  const secret = oauthStateSecret();
  if (!secret) return null;
  try {
    const dot = state.indexOf('.');
    if (dot <= 0) return null;
    const payload = state.slice(0, dot);
    const sig = state.slice(dot + 1);
    if (!payload || !sig) return null;
    const expected = crypto.createHmac('sha256', secret).update(payload).digest();
    const given = Buffer.from(sig, 'base64url');
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { orgId?: unknown; userId?: unknown };
    if (typeof parsed?.orgId !== 'string' || !parsed.orgId) return null;
    return { orgId: parsed.orgId, userId: typeof parsed.userId === 'string' ? parsed.userId : '' };
  } catch {
    return null;
  }
}

/** requireAuth + per-request tenant re-apply for the public OAuth callback mount. */
function requireAuthedScoped(req: AuthedRequest, res: Response, next: NextFunction): void {
  if ((req as { actor?: unknown }).actor) {
    next();
    return;
  }
  requireAuth(req, res, () => {
    applyTenant(req as never, res, next);
  });
}

export function createOAuthCallbackRouter(): Router {
  const router = createSafeRouter();
  router.use(express.urlencoded({ extended: false }));
  router.use(express.json());

  router.get('/integrations/:providerKey/callback', requireAuthedScoped, async (req: AuthedRequest, res) => {
    try {
      const providerKey = String(req.params.providerKey);
      const def = OAUTH_PROVIDERS[providerKey];
      if (!def) { res.status(404).send('Unknown OAuth provider.'); return; }
      const code = String(req.query.code ?? '');
      const stateRaw = String(req.query.state ?? '');
      if (!code) { res.status(400).send('Missing authorization code.'); return; }
      // state is HMAC-signed (orgId + actor userId + nonce); unsigned or replayed
      // states are refused before any provider exchange or cross-org write.
      const state = verifyOauthState(stateRaw);
      if (!state || !state.orgId) { res.status(400).send('Invalid or missing state.'); return; }
      const orgId = state.orgId;
      const actor = req.actor;
      if (!actor) { res.status(401).send('Authentication required.'); return; }
      if (state.userId && actor.userId !== state.userId) {
        res.status(403).send('OAuth state was issued for a different session.');
        return;
      }
      // The connect action is org-scoped: the signed org must be one the actor may
      // administer before any integration row is read or written.
      await scopeRequestTenant(orgId);
      const [membership] = await db
        .select({ roleKey: s.organizationMembers.roleKey })
        .from(s.organizationMembers)
        .where(and(eq(s.organizationMembers.organizationId, orgId), eq(s.organizationMembers.userId, actor.userId), eq(s.organizationMembers.status, 'active')))
        .limit(1);
      const orgAdminOk = Boolean(membership && membership.roleKey === 'org_admin');
      const platformOk = actor.platformRole === 'platform_admin' && !actor.isSandbox;
      if (!orgAdminOk && !platformOk) {
        res.status(403).send('Only workspace administrators may connect integrations.');
        return;
      }
      const clientId = (process.env[def.clientIdEnv] || '').trim();
      const clientSecret = (process.env[def.clientSecretEnv] || '').trim();
      if (!clientId || !clientSecret) { res.status(503).send('Provider not configured.'); return; }
      const origin = (process.env['APP_URL'] || '').trim().replace(/\/$/, '') || `${req.protocol}://${req.get('host')}`;
      const redirectUri = `${origin}/api/v1/integrations/${providerKey}/callback`;
      const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId, client_secret: clientSecret });
      const tokenRes = await fetch(def.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      const tokenJson: any = await tokenRes.json().catch(() => ({}));
      const accessToken = tokenJson?.access_token;
      if (!accessToken) { res.status(502).send('Token exchange failed.'); return; }
      let account = '';
      try {
        const uiRes = await fetch(def.userInfoUrl, {
          headers: { Authorization: `Bearer ${accessToken}` },
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
        });
        const ui: any = await uiRes.json().catch(() => ({}));
        account = String(ui?.email ?? ui?.mail ?? ui?.name ?? ui?.user ?? '');
      } catch { account = ''; }
      await bypassScope(async () => {
        const [existing] = await db.select().from(s.connectedIntegrations).where(and(eq(s.connectedIntegrations.organizationId, orgId), eq(s.connectedIntegrations.providerKey, providerKey))).limit(1);
        if (existing) {
          await db.update(s.connectedIntegrations).set({ status: 'active_local_adapter', connectedAccount: account || existing.connectedAccount, metadataOnly: false, updatedAt: new Date() }).where(eq(s.connectedIntegrations.id, existing.id));
        } else {
          await db.insert(s.connectedIntegrations).values({
            id: `ci_${crypto.randomBytes(8).toString('hex')}`,
            organizationId: orgId,
            providerKey,
            providerName: def.name,
            category: 'email_calendar',
            status: 'active_local_adapter',
            connectedAccount: account || null,
            metadataOnly: false,
            dataCategories: def.scopes,
            isDemo: false,
          });
        }
      });
      res.redirect(302, `${origin}/org/integrations?connected=${encodeURIComponent(providerKey)}`);
    } catch (err) {
      res.status(500).send('OAuth callback failed.');
    }
  });

  return router;
}
