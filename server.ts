import './src/server/loadEnv.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { toNodeHandler } from 'better-auth/node';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { firstFieldMessage } from './src/server/zodFriendly.ts';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import { db, dbPoolStats, pool, readBoundedIntEnv, withSystemDb } from './src/db/index.ts';
import * as s from './src/db/schema.ts';
import { seedDemoWorkspace, DEMO_ORG_ID, DEMO_ORG_SECONDARY_ID } from './src/db/seed.ts';
import { hashSecretToken } from './src/domain/securityGuards.ts';
import { encryptPiiField } from './src/server/services/piiFieldEncryption.ts';
import {
  allowSandbox,
  correlationMiddleware,
  requireAuth,
  mintSandboxToken,
  type AuthedRequest,
} from './src/server/middleware/auth.ts';
import { adminSessionCookie, requireAdminSurface } from './src/server/middleware/adminGate.ts';
import { API_VERSION, APP_VERSION, RELEASE_COMMIT } from './src/server/version.ts';
import { tenantConcurrencyStats, tenantScope, applyTenant } from './src/db/tenant.ts';
import { securityHeaders, rateLimit, getDefaultRateLimitStore } from './src/server/middleware/rateLimit.ts';
import { requestMetrics } from './src/server/middleware/metrics.ts';
import { createCoreRouter } from './src/server/routes/core.ts';
import { createDiscoveryRouter } from './src/server/routes/discovery.ts';
import { createIntroductionsRouter } from './src/server/routes/introductions.ts';
import { createAgentsRouter } from './src/server/routes/agents.ts';
import { createAdminRouter } from './src/server/routes/admin.ts';
import { createBillingRouter, createPaystackWebhookHandler } from './src/server/routes/billing.ts';
import { createCommercialAdminRouter } from './src/server/routes/commercialAdmin.ts';
import { createSupportAccessRouter } from './src/server/routes/supportAccess.ts';
import { createResendWebhookHandler } from './src/server/routes/resendWebhook.ts';
import { createEnterpriseRouter, createScimRouter } from './src/server/routes/enterprise.ts';
import { createSamlRouter } from './src/server/routes/saml.ts';
import { createOAuthCallbackRouter } from './src/server/routes/oauthCallback.ts';
import { createWorkspaceRouter } from './src/server/routes/workspace.ts';
import { createExtensionsRouter } from './src/server/routes/extensions.ts';
import { createBusinessRouter } from './src/server/routes/business.ts';
import { createMfaRouter } from './src/server/routes/mfa.ts';
import { auditMutationMiddleware } from './src/server/middleware/auditMutation.ts';
import { createPasskeysRouter } from './src/server/routes/passkeys.ts';
import { mfaEncryptionConfigured } from './src/server/services/mfaSecrets.ts';
import { createRemoteTestAgentRouter } from './src/server/services/a2aGateway.ts';
import { buildOpenApiSpec } from './src/server/services/openapi.ts';
import { isAiConfigured } from './src/server/services/ai.ts';
import { getPaystackMode, isPaystackConfigured } from './src/server/services/paystack.ts';
import { ensureWebhookEncryptionKey, webhookEncryptionConfigured } from './src/server/services/webhookSecrets.ts';
import { founderOpsRoutingAmbiguous, parseTrustProxy, validateNumericEnv, validateProductionConfig } from './src/server/config.ts';
import { createLocalAuthRouter } from './src/server/routes/localAuth.ts';
import { auth as betterAuth } from './src/server/betterAuth.ts';
import { fireAndForget, isEmailConfigured, sendComplianceRequestConfirmationEmail, sendContactConfirmationEmail, sendContactInquiryEmail, sendOpsNotificationEmail, supportOpsEmail } from './src/server/services/email.ts';
import { getSitemapXml, injectAppHtml, injectSeoIntoHtml, isPublicSsrRoute } from './src/seo/site.ts';
import { missingStaticAssetMiddleware } from './src/server/staticAssets.ts';
import { backgroundLeaderStats, startBackgroundLeader, stopBackgroundLeader } from './src/server/services/backgroundLeader.ts';
import { tenantGate } from './src/domain/edgeFallbacks.ts';
import { subscriptionAccessGate } from './src/server/services/subscriptionGate.ts';
import { getAddonCatalog, listCurrencyRates, listPublicPlans } from './src/server/services/commercial/catalog.ts';
import type { RoleKey } from './src/domain/policyEngine.ts';

const PORT = Number(process.env['PORT'] || 3000);
// Defense in depth for every Node TLS client/connection created by this process
// (native fetch, pg TLS, https requests). Node 20+ already defaults to TLS 1.2+.
tls.DEFAULT_MIN_VERSION = 'TLSv1.2';

// requireAuth + per-request tenant GUC: after auth resolves the actor, re-apply the
// actor's organization as app.tenant_id (platform_admin actors get the explicit
// platform_admin role) before any route handler runs.
const requireAuthScoped = (req: AuthedRequest, res: Response, next: NextFunction): void => {
  if ((req as { actor?: unknown }).actor) {
    // Auth already ran for this request (earlier mount); do not re-run it (double
    // sandbox bootstrap / tenant re-scoping across stacked /api/v1 mounts).
    next();
    return;
  }
  requireAuth(req, res, () => {
    applyTenant(req, res, next);
  });
};
const IS_PROD = process.env['NODE_ENV'] === 'production';

type SsrRenderer = (url: string, initialPublicCatalog?: unknown) => Promise<string>;

/**
 * Adds the pricing catalog as a non-executable JSON data block so the client
 * hydrates the pricing page with the same plans the server rendered. This
 * removes the loading-placeholder-to-content layout shift without any inline
 * executable script (and remains compatible with the strict script CSP).
 */
function injectPublicCatalogData(html: string, catalog: unknown): string {
  const json = JSON.stringify(catalog).replace(/</g, '\\u003c');
  const tag = `<script id="__TESSERA_PUBLIC_CATALOG__" type="application/json">${json}</script>`;
  const index = html.toLowerCase().lastIndexOf('</body>');
  return index >= 0 ? `${html.slice(0, index)}${tag}${html.slice(index)}` : `${html}${tag}`;
}
let productionSsrRendererPromise: Promise<SsrRenderer | null> | null = null;

/** Lazy-load the built SSR bundle from dist/server (never exposed as static files). */
function loadProductionSsrRenderer(): Promise<SsrRenderer | null> {
  if (productionSsrRendererPromise) return productionSsrRendererPromise;
  productionSsrRendererPromise = (async () => {
    const candidates = ['entry-server.js', 'entry-server.mjs'].map((name) =>
      path.resolve(process.cwd(), 'dist', 'server', name),
    );
    const entry = candidates.find((candidate) => fs.existsSync(candidate));
    if (!entry) {
      console.warn('[ssr] dist/server/entry-server bundle not found; serving CSR shells.');
      return null;
    }
    try {
      const mod = (await import(pathToFileURL(entry).href)) as { render?: unknown };
      if (typeof mod.render !== 'function') {
        console.warn('[ssr] SSR bundle has no render() export; serving CSR shells.');
        return null;
      }
      return mod.render as SsrRenderer;
    } catch (err) {
      console.error('[ssr] Unable to load SSR bundle; serving CSR shells:', err instanceof Error ? err.message : err);
      return null;
    }
  })();
  return productionSsrRendererPromise;
}

/**
 * Per-recipient email budget in front of endpoints that send mail to an
 * attacker-chosen address: the per-IP route limiter cannot stop IP rotation
 * from bombing one victim inbox, this bucket keys on the recipient itself.
 * Emails are hashed before they become bucket keys.
 */
async function denyEmailFlood(
  res: Response,
  scope: string,
  email: string,
  policy: { capacity: number; refillPerSecond: number },
): Promise<boolean> {
  const emailHash = crypto.createHash('sha256').update(`${scope}\0${email.trim().toLowerCase()}`).digest('hex');
  const store = getDefaultRateLimitStore();
  try {
    const decision = await store.consume(`${scope}\0email:${emailHash}`, policy);
    if (decision.allowed) return true;
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil(decision.retryAfterSeconds))));
    res.setHeader('X-RateLimit-Limit', String(policy.capacity));
    res.setHeader('X-RateLimit-Remaining', '0');
    res.status(429).json({ error: 'Too many requests for this address. Please try again later.' });
    return false;
  } catch (err) {
    console.error(`Email rate limit store failed [${scope}]:`, err instanceof Error ? err.message : err);
    if (!res.headersSent) {
      res.setHeader('Retry-After', '1');
      res.status(503).json({ error: 'Service temporarily unavailable.' });
    }
    return false;
  }
}

async function start() {
  const configProblems = validateProductionConfig(process.env);
  if (configProblems.length > 0) {
    throw new Error(`Production environment validation failed:\n${configProblems.map((problem) => ` - ${problem}`).join('\n')}`);
  }
  const numericProblems = validateNumericEnv(process.env);
  if (numericProblems.length > 0) {
    throw new Error(`Numeric environment validation failed:\n${numericProblems.map((problem) => ` - ${problem}`).join('\n')}`);
  }
  ensureWebhookEncryptionKey();
  if (!webhookEncryptionConfigured()) {
    console.warn('WEBHOOK_SECRET_ENCRYPTION_KEY is not set: webhook signing secrets are stored raw at rest.');
  }
  if (founderOpsRoutingAmbiguous(process.env)) {
    console.warn('FOUNDER_EMAIL and SUPPORT_OPS_EMAIL are both set to different addresses: founder/ops routing is ambiguous; SUPPORT_OPS_EMAIL is ignored while FOUNDER_EMAIL is set.');
  }
  if (!mfaEncryptionConfigured()) {
    console.warn('MFA_SECRET_ENCRYPTION_KEY is not set: TOTP enroll/verify fail closed (503 configured:false).');
  }
  const app = express();
  app.disable('x-powered-by');
  // X-Forwarded-* headers are ignored unless TRUST_PROXY is set (default off): with
  // no trusted proxy in front, req.ip must stay the direct peer so header spoofing
  // cannot rotate rate-limit buckets. Set TRUST_PROXY=1 (or hop count) behind a real proxy.
  // false/0/off/no/junk all mean OFF (R3-A-05: "false" must not enable trust-all-proxy).
  const trustProxy = parseTrustProxy(process.env['TRUST_PROXY']);
  app.set('trust proxy', trustProxy);
  // Escape <, >, & in JSON responses (mitigates HTML-embedding/XSSI).
  app.set('json escape', true);
  // Better Auth owns /api/auth. Normalize repeated slashes in that path before
  // CORS/tenantScope/metrics so the hash-router in better-call can match it
  // (and so the dashboard's //api/auth base URL probe reaches the same route).
  app.use((req, _res, next) => {
    const raw = req.originalUrl || req.url || '';
    const queryIndex = raw.indexOf('?');
    const pathPart = queryIndex >= 0 ? raw.slice(0, queryIndex) : raw;
    const query = queryIndex >= 0 ? raw.slice(queryIndex) : '';
    if (/^\/+api\/auth(?:\/|$)/.test(pathPart)) {
      const suffix = pathPart.replace(/^\/+api\/auth/, '').replace(/\/{2,}/g, '/');
      const clean = `/api/auth${suffix}`;
      if (clean !== pathPart) {
        req.originalUrl = clean + query;
        req.url = clean + query;
      }
    }
    next();
  });
  // Production security headers apply to every response (HTML, static, API,
  // redirects and errors) before CORS/OPTIONS handling.
  app.use(securityHeaders);
  // CORS: only the configured origins may call the API cross-origin.
  const allowedOrigins = (process.env['CORS_ORIGIN'] || 'http://localhost:3000')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const corsAllowLocalhostPorts =
    !IS_PROD || (process.env['CORS_ALLOW_LOCALHOST_PORTS'] || '').trim().toLowerCase() === 'true';
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    let originAllowed = origin ? allowedOrigins.includes(origin) : false;
    if (!originAllowed && origin && corsAllowLocalhostPorts) {
      try {
        const parsed = new URL(origin);
        const hostname = parsed.hostname.toLowerCase();
        if (
          (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname.endsWith('.localhost')) &&
          (parsed.protocol === 'http:' || parsed.protocol === 'https:')
        ) {
          originAllowed = true;
        }
      } catch {
        originAllowed = false;
      }
    }
    if (origin && originAllowed) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, X-Correlation-ID, X-CSRF-Token, X-MFA-Step-Up, X-MFA-Code, X-Visitor-Id, X-Sentinel-Request-Id, X-Sentinel-Visitor-Id, X-PoW-Challenge, X-PoW-Reason, X-PoW-Solution, X-Sentinel-PoW-Challenge, X-Sentinel-PoW-Reason, X-Sentinel-PoW-Solution',
      );
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });
  app.use((req, res, next) => {
    const pathName = req.path || '';
    if (
      pathName.startsWith('/api/') ||
      pathName.startsWith('/app') ||
      pathName.startsWith('/org') ||
      pathName.startsWith('/platform') ||
      pathName.startsWith('/auth/') ||
      pathName.startsWith('/checkout')
    ) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    }
    next();
  });
  app.use(correlationMiddleware);
  app.use((_req, res, next) => {
    res.setHeader('X-Tessera-API-Version', API_VERSION);
    res.setHeader('X-Tessera-Release', APP_VERSION);
    next();
  });
  // Ephemeral in-memory HTTP request counter by route pattern (Prometheus counter source).
  app.use(requestMetrics());
  // Per-request tenant-scoped DB client wrapper (checked-out pg.Client per request).
  app.use(tenantScope());
  // Paystack webhook requires exact raw JSON bytes for HMAC-SHA512 verification
  app.post(
    '/api/webhooks/paystack',
    rateLimit({ name: 'webhooks.paystack', capacity: 60, refillPerSecond: 2 }),
    express.raw({ type: 'application/json', limit: '1mb' }),
    createPaystackWebhookHandler(),
  );

  // Resend delivery/bounce webhook consumer (delivery-quality events for founder)
  app.post(
    '/api/webhooks/resend',
    rateLimit({ name: 'webhooks.resend', capacity: 30, refillPerSecond: 1 }),
    express.raw({ type: 'application/json', limit: '256kb' }),
    createResendWebhookHandler(),
  );

  // Inbound A2A test-agent webhook verifies HMAC over raw bytes. It must be
  // mounted before global express.json or the signature sees re-serialized JSON
  // (R3-A-06).
  app.use(
    '/api/a2a/remote-test-agent',
    rateLimit({ name: 'a2a.testagent', capacity: 60, refillPerSecond: 2 }),
    express.raw({ type: 'application/json', limit: '1mb' }),
    createRemoteTestAgentRouter(),
  );

  // Better Auth must see the raw request body, so mount it before express.json.
  // Existing SAML SSO routes keep their own parser-backed handlers below.
  const betterAuthNodeHandler = toNodeHandler(betterAuth);
  // App-level budget in front of every Better Auth endpoint (RL-04): Better Auth's
  // own limiter is per-process memory and off in dev, so /api/auth had no shared
  // budget. The SAML subpath keeps falling through to its own mounted limiter.
  const authBaLimiter = rateLimit({ name: 'auth.ba', capacity: 20, refillPerSecond: 0.5 });
  app.use('/api/auth', (req, res, next) => {
    const pathName = (req.originalUrl || req.url || '').split('?')[0] || '';
    if (pathName === '/api/auth/saml' || pathName.startsWith('/api/auth/saml/')) {
      next();
      return;
    }
    authBaLimiter(req, res, next);
  });
  app.all(/^\/api\/auth(?:\/.*)?$/, (req, res, next) => {
    if (req.path === '/api/auth/saml' || req.path.startsWith('/api/auth/saml/')) {
      next();
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    if (req.path === '/api/auth' || req.path === '/api/auth/') {
      if (req.method === 'GET' || req.method === 'HEAD') {
        res.status(200).json({ ok: true });
        return;
      }
    }
    Promise.resolve(betterAuthNodeHandler(req, res)).catch(next);
  });

  app.use(express.json({ limit: '1mb' }));
  // First-party email/password auth endpoints (public, rate-limited inside).
  app.use('/api/public/auth', createLocalAuthRouter());
  // Authenticated API responses must never be cached by browsers or proxies.
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/version', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ apiVersion: API_VERSION, appVersion: APP_VERSION, commit: RELEASE_COMMIT });
  });

  // Health probe (lazy DB query ONLY when explicitly hit)
  app.get('/api/health', rateLimit({ name: 'public.health', capacity: 120, refillPerSecond: 5 }), async (_req, res) => {
    try {
      await db.execute(sql`SELECT 1`);
      res.json({
        status: 'ok',
        service: 'tessera-platform',
        version: APP_VERSION,
        apiVersion: API_VERSION,
        commit: RELEASE_COMMIT,
        timestamp: new Date().toISOString(),
        uptimeSeconds: Math.floor(process.uptime()),
        database: 'connected',
        aiConfigured: isAiConfigured(),
        pool: dbPoolStats(),
        concurrency: tenantConcurrencyStats(),
        backgroundJobs: backgroundLeaderStats(),
      });
    } catch (err) {
      console.error('Health probe DB check failed:', err instanceof Error ? err.message : err);
      res.status(503).json({
        status: 'degraded',
        service: 'tessera-platform',
        version: APP_VERSION,
        apiVersion: API_VERSION,
        commit: RELEASE_COMMIT,
        timestamp: new Date().toISOString(),
        database: 'unavailable',
        pool: dbPoolStats(),
        concurrency: tenantConcurrencyStats(),
        backgroundJobs: backgroundLeaderStats(),
      });
    }
  });

  // Machine-readable sitemap (kept in sync with the shared SEO route registry).
  app.get('/sitemap.xml', (_req, res) => {
    res.type('application/xml').send(getSitemapXml());
  });

  // Public contact / demo request form (persisted to PostgreSQL)
  app.post(
    '/api/public/contact',
    rateLimit({ name: 'public.contact', capacity: 20, refillPerSecond: 0.5 }),
    async (req, res) => {
    try {
      const schema = z.object({
        requestType: z.enum(['demo', 'contact', 'enterprise']).default('demo'),
        fullName: z.string().min(2).max(120),
        email: z.string().email().max(160),
        organizationName: z.string().max(160).optional().default(''),
        roleTitle: z.string().max(120).optional().default(''),
        audience: z.string().max(80).optional().default('Enterprise'),
        message: z.string().min(10).max(2500),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Please complete all required fields.') });
        return;
      }
      if (!(await denyEmailFlood(res, 'public.contact.email', parsed.data.email, { capacity: 3, refillPerSecond: 1 / 60 }))) return;
      const id = `req_${crypto.randomBytes(6).toString('hex')}`;
      await db.insert(s.contactRequests).values({
        id,
        ...parsed.data,
        // message is encrypted at rest; AAD binds to the contact request row id.
        message: encryptPiiField('contactRequest.message', id, parsed.data.message),
      });
      const requestTypeLabel = ({ demo: 'Demo', contact: 'Contact', enterprise: 'Enterprise' } as Record<string, string>)[parsed.data.requestType] || parsed.data.requestType;
      // Fire-and-forget: both the submitter confirmation and founder notification
      // are branded and sent to founder@aiazimara.com without blocking the response.
      fireAndForget('contact-confirmation', () =>
        sendContactConfirmationEmail(parsed.data.email, parsed.data.fullName, parsed.data.requestType, id),
      );
      fireAndForget('contact-founder', () =>
        sendContactInquiryEmail({
          requestType: parsed.data.requestType,
          fullName: parsed.data.fullName,
          email: parsed.data.email,
          organizationName: parsed.data.organizationName,
          roleTitle: parsed.data.roleTitle,
          audience: parsed.data.audience,
          message: parsed.data.message,
          referenceId: id,
        }),
      );
      const emailDelivery = isEmailConfigured();
      res.status(201).json({
        ok: true,
        id,
        confirmationQueued: emailDelivery,
        message: emailDelivery
          ? `Thank you, ${parsed.data.fullName.split(' ')[0] || 'there'}. Your ${requestTypeLabel.toLowerCase()} request has been sent to the founder at ${supportOpsEmail()} — a confirmation is on its way to your inbox.`
          : `Thank you, ${parsed.data.fullName.split(' ')[0] || 'there'}. Your ${requestTypeLabel.toLowerCase()} request has been sent to the founder at ${supportOpsEmail()}.`,
      });
    } catch (err) {
      console.error('Public contact submit failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to submit request right now.' });
    }
  });

  // Public plan catalog (database-backed; never stale hard-coded pricing).
  app.get('/api/public/plans', rateLimit({ name: 'public.plans', capacity: 60, refillPerSecond: 2 }), async (_req, res) => {
    try {
      const [plans, currencies, addons] = await Promise.all([listPublicPlans(), listCurrencyRates(), getAddonCatalog()]);
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.json({ plans, currencies, addons });
    } catch (err) {
      console.error('GET /api/public/plans failed:', err instanceof Error ? err.message : err);
      res.status(503).json({ error: 'Pricing is temporarily unavailable. Please try again shortly.' });
    }
  });

  // Public system status endpoint (no tenant data exposed)
  app.get('/api/public/status', rateLimit({ name: 'public.status', capacity: 60, refillPerSecond: 2 }), async (_req, res) => {
    let dbStatus: 'operational' | 'degraded' = 'operational';
    let latencyMs = 0;
    try {
      const t0 = Date.now();
      await db.execute(sql`SELECT 1`);
      latencyMs = Date.now() - t0;
    } catch {
      dbStatus = 'degraded';
    }
    res.json({
      overall: dbStatus === 'operational' ? 'operational' : 'degraded',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      region: 'eu-central-1',
      demoSandboxEnabled: allowSandbox(),
      components: [
        { name: 'Core API & Consent Engine', status: 'operational', detail: '18-state version-locked coordinator' },
        { name: 'PostgreSQL (Render · Frankfurt)', status: dbStatus, detail: dbStatus === 'operational' ? `${latencyMs} ms probe` : 'Unavailable' },
        { name: 'AI Orchestration (Gemini)', status: isAiConfigured() ? 'operational' : 'optional_unconfigured', detail: isAiConfigured() ? 'Configured (store=false)' : 'Manual mode active' },
        { name: 'Paystack Billing Gateway', status: isPaystackConfigured() ? 'operational' : 'optional_unconfigured', detail: isPaystackConfigured() ? `Configured (${getPaystackMode()})` : 'Requires PAYSTACK_SECRET_KEY' },
        { name: 'A2A & SCIM 2.0 Endpoints', status: 'operational', detail: 'Signed HMAC + bearer token auth' },
      ],
    });
  });

  // Safe public preview of a workspace invitation token (no internal IDs or emails exposed)
  app.get(
    '/api/public/invitations/:token',
    rateLimit({ name: 'public.invitations', capacity: 30, refillPerSecond: 1 }),
    async (req, res) => {
    try {
      const tokenParam = z.object({ token: z.string().min(1).max(256) }).safeParse(req.params);
      if (!tokenParam.success) {
        res.status(400).json({ error: firstFieldMessage(tokenParam.error, 'Invalid invitation token.') });
        return;
      }
      const hash = hashSecretToken(String(tokenParam.data.token || ''));
      // Public pre-auth lookups run least-privilege (no platform_admin bypass): the
      // tenant GUC stays unset and RLS fails closed to zero rows when it must.
      const [inv] = await db
        .select()
        .from(s.workspaceInvitations)
        .where(eq(s.workspaceInvitations.tokenHash, hash));
      if (!inv) {
        res.status(404).json({ error: 'Invitation not found.' });
        return;
      }
      const [org] = await db
        .select({ name: s.organizations.name })
        .from(s.organizations)
        .where(eq(s.organizations.id, inv.organizationId));
      const expired = inv.expiresAt.getTime() < Date.now();
      res.json({
        organizationName: org?.name || 'Tessera Workspace',
        roleKey: inv.roleKey,
        invitedByName: inv.invitedByName,
        status: expired && inv.status === 'pending' ? 'expired' : inv.status,
        expiresAt: inv.expiresAt,
        isDemo: inv.isDemo,
      });
    } catch {
      res.status(500).json({ error: 'Unable to check invitation.' });
    }
  });

  // Public DPA / security pack intake
  app.post(
    '/api/public/compliance-request',
    rateLimit({ name: 'public.compliance', capacity: 15, refillPerSecond: 0.3 }),
    async (req, res) => {
    try {
      const schema = z.object({
        requestType: z.enum(['dpa', 'security_pack']).default('security_pack'),
        requesterName: z.string().min(2).max(120),
        requesterEmail: z.string().email().max(160),
        companyName: z.string().min(2).max(160),
        notes: z.string().max(1000).optional().default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Complete all required fields.') });
        return;
      }
      if (!(await denyEmailFlood(res, 'public.compliance.email', parsed.data.requesterEmail, { capacity: 3, refillPerSecond: 1 / 60 }))) return;
      const id = `creq_${crypto.randomBytes(6).toString('hex')}`;
      await db.insert(s.complianceRequests).values({
        id,
        organizationId: null,
        ...parsed.data,
        // notes is encrypted at rest; AAD binds to the compliance request row id.
        notes: encryptPiiField('complianceRequest.notes', id, parsed.data.notes),
        status: 'received',
        isDemo: false,
      });
      const complianceLabel = ({ dpa: 'DPA', security_pack: 'Security architecture pack' } as Record<string, string>)[parsed.data.requestType] || parsed.data.requestType;
      fireAndForget('compliance-confirmation', () =>
        sendComplianceRequestConfirmationEmail(parsed.data.requesterEmail, parsed.data.requesterName, complianceLabel, id),
      );
      fireAndForget('compliance-founder', () =>
        sendOpsNotificationEmail(
          supportOpsEmail(),
          `${complianceLabel}: ${parsed.data.companyName} (${parsed.data.requesterName})`,
          id,
          [
            ['Type', complianceLabel],
            ['Requester', parsed.data.requesterName],
            ['Email', parsed.data.requesterEmail],
            ['Company', parsed.data.companyName],
          ],
          parsed.data.notes || undefined,
        ),
      );
      res.status(201).json({ ok: true, id, message: `Request logged and sent to ${supportOpsEmail()}. The AI Azimara security team will respond via email.` });
    } catch {
      res.status(500).json({ error: 'Unable to submit compliance request.' });
    }
  });

  // Public referral click tracker
  app.get(
    '/api/public/referral/:code',
    rateLimit({ name: 'public.referral', capacity: 60, refillPerSecond: 2 }),
    async (req, res) => {
    try {
      const codeParam = z.object({ code: z.string().min(1).max(64) }).safeParse(req.params);
      if (!codeParam.success) {
        res.status(400).json({ error: firstFieldMessage(codeParam.error, 'Invalid referral code.') });
        return;
      }
      const code = String(codeParam.data.code || '').trim().toUpperCase().slice(0, 40);
      const [row] = await db
        .select({ id: s.referralLinks.id, label: s.referralLinks.label, code: s.referralLinks.code })
        .from(s.referralLinks)
        .where(eq(s.referralLinks.code, code));
      if (!row) {
        res.status(404).json({ valid: false });
        return;
      }
      const cookieName = `refc_${row.id}`;
      const alreadyCounted = String(req.headers.cookie || '').split(';').some((c) => c.trim().startsWith(`${cookieName}=`));
      if (!alreadyCounted) {
        await db
          .update(s.referralLinks)
          .set({ clicks: sql`${s.referralLinks.clicks} + 1` })
          .where(eq(s.referralLinks.id, row.id));
    res.setHeader('Set-Cookie', `${cookieName}=1; Path=/; Max-Age=86400; SameSite=Lax${process.env['NODE_ENV'] === 'production' ? '; Secure' : ''}`);
      }
      res.json({ valid: true, code: row.code, label: row.label });
    } catch {
      res.status(500).json({ valid: false });
    }
  });

  // Isolated synthetic demonstration sandbox session endpoints
  app.post(
    '/api/sandbox/session',
    rateLimit({ name: 'sandbox.session', capacity: 30, refillPerSecond: 1 }),
    async (req, res) => {
    if (!allowSandbox()) {
      res.status(403).json({ error: 'Demonstration sandbox is disabled.', code: 'DEMO_DISABLED' });
      return;
    }
    try {
      await withSystemDb(() => seedDemoWorkspace(false));
      const sandboxBody = z.object({ persona: z.string().max(64).nullable().optional(), tenant: z.string().max(128).nullable().optional() }).safeParse(req.body);
      if (!sandboxBody.success) {
        res.status(400).json({ error: firstFieldMessage(sandboxBody.error, 'Invalid sandbox request.') });
        return;
      }
      const requested = String(sandboxBody.data.persona || 'org_admin') as RoleKey;
      const allowed: RoleKey[] = ['member', 'relationship_manager', 'org_admin', 'platform_admin'];
      if (!allowed.includes(requested)) {
        res.status(400).json({
          error: `Persona "${requested}" is not available in the demonstration sandbox.`,
        });
        return;
      }
      const requestedTenant = String(sandboxBody.data.tenant || DEMO_ORG_ID).trim();
      if (requestedTenant !== DEMO_ORG_ID && requestedTenant !== DEMO_ORG_SECONDARY_ID) {
        res.status(400).json({
          error: `Tenant "${requestedTenant}" is not available in the demonstration sandbox.`,
        });
        return;
      }
      const persona = requested;
      const token = mintSandboxToken(persona, requestedTenant);
      res.json({
        token,
        persona,
        tenant: requestedTenant,
        isDemo: true,
        notice: 'Demonstration workspace uses synthetic data isolated from live customer tenants.',
      });
    } catch (err) {
      console.error('Sandbox session creation failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to start demonstration workspace.' });
    }
  });

  app.post(
    '/api/sandbox/role',
    rateLimit({ name: 'sandbox.write', capacity: 5, refillPerSecond: 0.05 }),
    requireAuthScoped,
    async (req: AuthedRequest, res) => {
    if (!allowSandbox()) {
      res.status(403).json({ error: 'Demonstration sandbox is disabled.', code: 'DEMO_DISABLED' });
      return;
    }
    if (!req.actor?.isSandbox) {
      res.status(403).json({ error: 'Persona switching is available only inside the demonstration sandbox.' });
      return;
    }
    const roleBody = z.object({ persona: z.string().max(64).nullable().optional() }).safeParse(req.body);
    if (!roleBody.success) {
      res.status(400).json({ error: firstFieldMessage(roleBody.error, 'Invalid persona request.') });
      return;
    }
    const requested = String(roleBody.data.persona || 'org_admin') as RoleKey;
    const allowed: RoleKey[] = ['member', 'relationship_manager', 'org_admin', 'platform_admin'];
    if (!allowed.includes(requested)) {
      res.status(400).json({
        error: `Persona "${requested}" is not available in the demonstration sandbox.`,
      });
      return;
    }
    const persona = requested;
    // Persona switching keeps the sandbox persona's demo tenant: a helios persona
    // switched to org_admin stays pinned to the helios demo tenant.
    const currentTenant = req.actor!.organizationId;
    const tenant = currentTenant === DEMO_ORG_ID || currentTenant === DEMO_ORG_SECONDARY_ID ? currentTenant : DEMO_ORG_ID;
    res.json({ token: mintSandboxToken(persona, tenant), persona, tenant });
  });

  app.post(
    '/api/sandbox/reset',
    rateLimit({ name: 'sandbox.write', capacity: 5, refillPerSecond: 0.05 }),
    requireAuthScoped,
    async (req: AuthedRequest, res) => {
    if (!allowSandbox()) {
      res.status(403).json({ error: 'Demonstration sandbox is disabled.', code: 'DEMO_DISABLED' });
      return;
    }
    if (!req.actor?.isSandbox) {
      res.status(403).json({ error: 'Reset is restricted to the demonstration sandbox.' });
      return;
    }
    try {
      await withSystemDb(() => seedDemoWorkspace(true));
      res.json({ ok: true, message: 'Demonstration workspace restored to its clean initial state.' });
    } catch (err) {
      console.error('Sandbox reset failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to reset sandbox.' });
    }
  });

  // SCIM 2.0 provisioning API (bearer-token authenticated, tenant-scoped)
  app.use('/api/scim/v2', rateLimit({ name: 'scim.v2', capacity: 120, refillPerSecond: 3 }), createScimRouter());

  // Protected versioned API
  // R3-A-08: the shared limiter runs before prefix auth/role guards so failed
  // authentication cannot be used to probe /org or /platform without consuming a
  // token, and it is mounted once for every /api/v1 request. Unauthenticated
  // floods consume the separate pre-auth bucket instead of the authenticated
  // api.v1 budget (RL-14).
  const apiLimiter = rateLimit({ name: 'api.v1', capacity: 240, refillPerSecond: 8 });
  // Pre-auth floods (401s) no longer drain the authenticated api.v1 budget:
  // requests without credentials consume this cheap separate bucket instead.
  const preAuthLimiter = rateLimit({ name: 'api.v1.preauth', capacity: 60, refillPerSecond: 2 });
  const hasCredentials = (req: Request): boolean => {
    if (req.headers.authorization) return true;
    const cookie = req.headers.cookie || '';
    return cookie.includes('tessera_session') || cookie.includes('better-auth.session_token');
  };
  app.use('/api/v1', (req, res, next) => {
    if (hasCredentials(req)) {
      apiLimiter(req, res, next);
      return;
    }
    preAuthLimiter(req, res, next);
  });

  // Live OpenAPI 3.1 specification (registered after the api.v1 limiter so the
  // spec route cannot short-circuit it).
  app.get('/api/v1/openapi.json', (_req, res) => {
    res.json(buildOpenApiSpec());
  });

  // Passkey registration is authenticated inside the router; passkey sign-in is public pre-auth.
  // Mounted after the api.v1 limiter so matched passkey routes cannot short-circuit it.
  app.use('/api/v1', createPasskeysRouter());
  // Dedicated budgets for administrator surfaces. The write limiter is applied
  // only to state-changing methods, and reads skip the org/platform buckets
  // entirely, so a noisy dashboard poll can neither consume the write budget
  // nor exhaust the read bucket before the write limiter runs.
  const adminOrgLimiter = rateLimit({ name: 'admin.org', capacity: 120, refillPerSecond: 3, tenantKey: true });
  const adminPlatformLimiter = rateLimit({ name: 'admin.platform', capacity: 120, refillPerSecond: 3, tenantKey: true });
  const adminWriteLimiter = rateLimit({ name: 'admin.write', capacity: 60, refillPerSecond: 1, tenantKey: true });
  const adminWriteLimit = (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      next();
      return;
    }
    adminWriteLimiter(req, res, next);
  };
  // Reads skip the admin read/write buckets so a noisy dashboard poll cannot
  // exhaust them before the write limiter runs (writes keep both budgets).
  const adminReadSkip = (limiter: (req: Request, res: Response, next: NextFunction) => void) => {
    return (req: Request, res: Response, next: NextFunction): void => {
      if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
        next();
        return;
      }
      limiter(req, res, next);
    };
  };
  // Defense-in-depth: block non-admin users from admin/platform route prefixes.
  // `/org/support` is intentionally available to every workspace member so
  // they can open a support case without an administrator account.
  app.use(
    '/api/v1/org',
    requireAuthScoped,
    adminReadSkip(adminOrgLimiter),
    adminWriteLimit,
    adminSessionCookie,
    auditMutationMiddleware,
    (req, res, next) => {
      if ((req.method === 'POST' || req.method === 'GET') && req.path === '/support') {
        next();
        return;
      }
      // Role denial must win over the subscription gate: a normal member must
      // see the authorization boundary, not an upgrade prompt for a workspace
      // they cannot administer.
      requireAdminSurface('org')(req, res, () => subscriptionAccessGate(req, res, next));
    },
  );
  app.use(
    '/api/v1/platform',
    requireAuthScoped,
    adminReadSkip(adminPlatformLimiter),
    adminWriteLimit,
    adminSessionCookie,
    auditMutationMiddleware,
    requireAdminSurface('platform'),
  );

  // Tenant lock gate: suspended / pending-deletion tenants keep read/export
  // access but every write is refused with 423 TENANT_LOCKED.
  const tenantWriteGate = async (req: AuthedRequest, res: Response, next: NextFunction) => {
    try {
      const actor = req.actor;
      const readOnly = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS';
      if (!actor) { next(); return; }
      if (actor.accountStatus === 'pending_deletion' && !readOnly) {
        const allowedWhilePending = req.path.startsWith('/privacy/account/deletion-cancel') || req.path.startsWith('/privacy/account/deletion-request');
        if (!allowedWhilePending) {
          res.status(423).json({ error: 'Your account is pending deletion. Only export and cancellation of deletion are available.', code: 'ACCOUNT_PENDING_DELETION' });
          return;
        }
      }
      if (readOnly || actor.isSandbox || actor.platformRole === 'platform_admin') { next(); return; }
      const [org] = await db
        .select({ status: s.organizations.status })
        .from(s.organizations)
        .where(eq(s.organizations.id, actor.organizationId))
        .limit(1);
      const gate = tenantGate(org?.status, 'write');
      if (!gate.ok) {
        // The offboarding request locks writes, but cancelling that same request must
        // stay reachable for the org admin - otherwise the workspace is purged after
        // the grace period with no way back (R3-F-01 / R3-D-03).
        const allowedWhileLocked = req.path.startsWith('/org/deletion/cancel');
        if (!allowedWhileLocked) {
          res.status(423).json({
            error: 'This workspace is locked for writes while its data remains available for export.',
            code: gate.code,
          });
          return;
        }
      }
      next();
    } catch (err) {
      next(err);
    }
  };

  // SAML SSO endpoints (public — IdP-initiated POSTs have no session)
  const samlRouter = createSamlRouter();
  const samlAcsLimiter = rateLimit({ name: 'saml.acs', capacity: 10, refillPerSecond: 0.2 });
  app.use('/api/auth/saml', samlAcsLimiter, samlRouter);
  app.use('/saml', samlAcsLimiter, samlRouter);
  app.use('/api/v1', rateLimit({ name: 'oauth.callback', capacity: 30, refillPerSecond: 1 }), createOAuthCallbackRouter());

  // Mount the limiter and auth once, then compose the routers.
  // limiter/auth pair was repeated on every router mount, consuming one token
  // per skipped router (up to 11 tokens for requests handled by later routers).
  // Authenticated /api/v1 traffic gets a per-tenant+per-IP budget on top of the
  // shared pre-auth limiter, so one tenant's flood cannot starve other tenants
  // that share an egress IP.
  const tenantApiLimiter = rateLimit({ name: 'api.v1.tenant', capacity: 240, refillPerSecond: 8, tenantKey: true });
  app.use('/api/v1', requireAuthScoped, tenantApiLimiter, tenantWriteGate, subscriptionAccessGate, auditMutationMiddleware);
  app.use('/api/v1', createCoreRouter());
  app.use('/api/v1', createDiscoveryRouter());
  app.use('/api/v1', createIntroductionsRouter());
  app.use('/api/v1', createAgentsRouter());
  app.use('/api/v1', createAdminRouter());
  app.use('/api/v1', createBillingRouter());
  app.use('/api/v1', createCommercialAdminRouter());
  app.use('/api/v1', createSupportAccessRouter());
  app.use('/api/v1', createEnterpriseRouter());
  app.use('/api/v1', createWorkspaceRouter());
  app.use('/api/v1', createExtensionsRouter());
  app.use('/api/v1', createBusinessRouter());
  app.use('/api/v1', createMfaRouter());

  // JSON 404 for unknown API paths
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Frontend Vite middleware (dev) or built static files (prod)
  if (!IS_PROD) {
    const vite: ViteDevServer = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    // Dev-server source guard: only the SPA client graph and public assets are
    // servable. Server source, database seeders, scripts, docs and root config stay
    // server-side; `npm run dev` must never hand them to a visitor over HTTP.
    // Allowlist first: anything not explicitly servable (or extensionless SPA
    // routing that the SEO middleware owns) is refused before Vite can serve it.
    const DEV_ALLOW_EXACT = [
      '/index.html',
      '/src/main.tsx',
      '/src/App.tsx',
      '/src/index.css',
      // The Integrations page imports these attestation constants from server code.
      '/src/server/services/contactImport.ts',
    ];
    const DEV_ALLOW_PREFIX = [
      '/@vite/',
      '/@react-refresh',
      '/@id/',
      '/node_modules/.vite/',
      // Vite 8 imports its browser client/env module from this path via /@vite/client.
      // Only the Vite client runtime is exposed; the rest of node_modules stays blocked.
      '/node_modules/vite/dist/client/',
      '/src/assets/',
      '/src/components/',
      '/src/pages/',
      '/src/lib/',
      '/src/domain/',
      '/src/seo/',
    ];
    const DEV_DENY_PREFIX = ['/@fs/', '/src/server/', '/src/db/', '/scripts/', '/dist/', '/docs/', '/.aistudio/'];
    const DEV_DENY_EXACT = [
      '/firebase-applet-config.json',
      '/package.json',
      '/package-lock.json',
      '/tsconfig.json',
      '/vite.config.ts',
      '/metadata.json',
      '/bun.lock',
      '/render.yaml',
      '/README.md',
      '/LICENSE',
      '/DESIGN_SYSTEM.md',
      '/server.ts',
      '/src/domain/agentTaskRetryPolicy.ts',
      '/src/domain/edgeFallbacks.ts',
      '/src/domain/financeReconciliation.ts',
      '/src/domain/healthAlert.ts',
      '/src/domain/matchEngine.ts',
      '/src/domain/mfaTotp.ts',
      '/src/domain/securityGuards.ts',
      '/src/domain/supportSla.ts',
    ];
    const DEV_PUBLIC_DIR = path.resolve(process.cwd(), 'public');
    app.use((req: Request, res: Response, next: NextFunction) => {
      const pathName = req.path || '';
      if (pathName === '/') {
        next();
        return;
      }
      if (DEV_DENY_EXACT.includes(pathName)) {
        res.status(404).end();
        return;
      }
      if (DEV_ALLOW_EXACT.includes(pathName) || DEV_ALLOW_PREFIX.some((prefix) => pathName.startsWith(prefix))) {
        next();
        return;
      }
      if (DEV_DENY_PREFIX.some((prefix) => pathName.startsWith(prefix))) {
        res.status(404).end();
        return;
      }
      if (/\.test\.(ts|tsx|mjs|js|jsx)$/.test(pathName) || /\.spec\./.test(pathName)) {
        res.status(404).end();
        return;
      }
      // No dot-segment (`.env`, `.git`, `.aistudio`, ...) is ever servable.
      const segments = pathName.split('/');
      if (segments.some((segment) => segment.startsWith('.') && segment.length > 1)) {
        res.status(404).end();
        return;
      }
      try {
        const onDisk = path.join(DEV_PUBLIC_DIR, pathName);
        if (fs.existsSync(onDisk) && fs.statSync(onDisk).isFile()) {
          next();
          return;
        }
      } catch {
        /* fall through to the SPA/SEO handling */
      }
      const lastSegment = pathName.split('/').pop() || '';
      if (!lastSegment.includes('.')) {
        next();
        return;
      }
      res.status(404).end();
    });
    // Server-render public routes (and per-route SEO tags for all routes) before
    // Vite's SPA fallback. Auth/app/org/platform routes keep the CSR shell.
    app.use(async (req: Request, res: Response, next: NextFunction) => {
      const isHtmlRequest =
        (req.method === 'GET' || req.method === 'HEAD') &&
        !req.path.startsWith('/api') &&
        !req.path.startsWith('/@') &&
        !path.extname(req.path) &&
        String(req.headers.accept || '').includes('text/html');
      if (!isHtmlRequest) {
        next();
        return;
      }
      let transformed = '';
      let pricingPlans: Awaited<ReturnType<typeof listPublicPlans>> | undefined;
      try {
        const raw = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
        transformed = await vite.transformIndexHtml(req.originalUrl, raw);
        pricingPlans = req.path === '/' || req.path === '/pricing' ? await listPublicPlans().catch(() => undefined) : undefined;
      } catch (err) {
        next(err);
        return;
      }
      let appHtml = '';
      const publicCatalog = req.path === '/pricing' && pricingPlans
        ? {
            plans: pricingPlans,
            currencies: await listCurrencyRates().catch(() => []),
            addons: await getAddonCatalog().catch(() => []),
          }
        : undefined;
      if (isPublicSsrRoute(req.path)) {
        try {
          const mod = (await vite.ssrLoadModule('/src/entry-server.tsx')) as { render?: (url: string, initialPublicCatalog?: unknown) => Promise<string> };
          if (typeof mod.render === 'function') appHtml = await mod.render(req.originalUrl, publicCatalog);
        } catch (err) {
          const corr = (req as { correlationId?: string }).correlationId || 'no-corr';
          console.error(`[${corr}] SSR render failed for ${req.path}; serving CSR shell:`, err instanceof Error ? err.message : err);
        }
      }
      const html = injectAppHtml(injectSeoIntoHtml(transformed, req.path, pricingPlans), appHtml);
      res
        .status(200)
        .set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' })
        .end(publicCatalog ? injectPublicCatalogData(html, publicCatalog) : html);
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist', 'client');
    const indexTemplate = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
    // Hashed build assets (content-addressed names) cache forever at the edge and in the
    // browser; versioned images (epoch-suffixed filenames) cache for a year; the HTML shell
    // always revalidates so deploys propagate immediately.
    app.use(
      express.static(distDir, {
        index: false,
        setHeaders(res, filePath) {
          const seg = filePath.split(path.sep);
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache, must-revalidate');
          } else if (seg.includes('assets') && /\.(js|css)$/.test(filePath) && /-[0-9a-zA-Z_-]{8,}\.(js|css)$/.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (seg.includes('src') && seg.includes('assets')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (seg.includes('assets')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=3600');
          }
        },
      }),
    );
    // Never answer a missing asset with the SPA shell: a 200 text/html response
    // for a deleted hashed chunk surfaces as "Failed to fetch dynamically
    // imported module" in the browser. Return a non-cacheable 404 instead.
    app.use(missingStaticAssetMiddleware());
    // Global per-IP budget in front of the SSR catch-all: HTML routes had no
    // limiter, so an unauthenticated flood rendered public pages per request.
    app.use(rateLimit({ name: 'ssr.page', capacity: 120, refillPerSecond: 2 }));
    app.get('*', async (req, res) => {
      const pricingPlans = req.path === '/' || req.path === '/pricing' ? await listPublicPlans().catch(() => undefined) : undefined;
      const publicCatalog = req.path === '/pricing' && pricingPlans
        ? {
            plans: pricingPlans,
            currencies: await listCurrencyRates().catch(() => []),
            addons: await getAddonCatalog().catch(() => []),
          }
        : undefined;
      let appHtml = '';
      if (isPublicSsrRoute(req.path)) {
        try {
          const render = await loadProductionSsrRenderer();
          if (render) appHtml = await render(req.originalUrl, publicCatalog);
        } catch (err) {
          const corr = (req as { correlationId?: string }).correlationId || 'no-corr';
          console.error(`[${corr}] SSR render failed for ${req.path}; serving CSR shell:`, err instanceof Error ? err.message : err);
        }
      }
      const html = injectAppHtml(injectSeoIntoHtml(indexTemplate, req.path, pricingPlans), appHtml);
      res
        .status(200)
        .set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache, must-revalidate' })
        .send(publicCatalog ? injectPublicCatalogData(html, publicCatalog) : html);
    });
  }

  // Central JSON error handler (malformed request bodies, payload too large,
  // and any unexpected middleware error) so API callers never receive HTML.
  app.use((err: unknown, req: AuthedRequest, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    const e = err as { type?: string; status?: number; message?: string; stack?: string };
    const isApi = (req.originalUrl || '').startsWith('/api');
    if (e?.type === 'entity.too.large') {
      if (isApi) {
        res.status(413).json({ error: 'Request body is too large.' });
        return;
      }
      res.status(413).send('Request body is too large.');
      return;
    }
    if (e?.type === 'entity.parse.failed' || (err instanceof SyntaxError && e?.status === 400)) {
      if (isApi) {
        res.status(400).json({ error: 'Request body contains invalid JSON.' });
        return;
      }
      res.status(400).send('Invalid request body.');
      return;
    }
    console.error(`[${req.correlationId || 'no-corr'}] Unhandled request error:`, e?.message || e);
    if (isApi) {
      res.status(500).json({ error: 'Unexpected server error.', correlationId: req.correlationId });
      return;
    }
    // Auth route failures return to the sign-in screen with a readable message.
    if ((req.path || '').startsWith('/auth/')) {
      const reason = String(e?.message || 'auth_callback_failed').slice(0, 120);
      console.error(`[${req.correlationId || 'no-corr'}] Auth route failure: ${reason}`);
      res.redirect(`/auth/sign-in?auth_error=${encodeURIComponent(`Sign-in could not be completed. Please try again or contact ${supportOpsEmail()}.`)}`);
      return;
    }
    res.status(500).send('Unexpected server error.');
  });

  // Background loops run on exactly one instance, elected through a PostgreSQL
  // advisory lock (or locally when BACKGROUND_JOBS_LEADER_ELECTION=false).
  startBackgroundLeader();

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Tessera server listening on http://0.0.0.0:${PORT}`);
  });
  // Behind Render/Cloudflare, Node's default 5s keep-alive is shorter than the
  // proxy's idle timeout, which causes avoidable connection churn and 502 races
  // under load. Keep headersTimeout above keepAliveTimeout as Node requires.
  const keepAliveTimeoutMs = readBoundedIntEnv('HTTP_KEEP_ALIVE_TIMEOUT_MS', 95_000, 1_000, 600_000);
  server.keepAliveTimeout = keepAliveTimeoutMs;
  server.headersTimeout = Math.max(
    keepAliveTimeoutMs + 1_000,
    readBoundedIntEnv('HTTP_HEADERS_TIMEOUT_MS', 100_000, 2_000, 600_000),
  );
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use. Set PORT to a free port and restart.`);
    } else {
      console.error('Server failed to start:', err.message);
    }
    process.exit(1);
  });

  // Graceful shutdown: stop accepting connections, release background
  // leadership (so another instance can take over), then close the DB pool.
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, shutting down Tessera server...`);
    const forceTimer = setTimeout(() => process.exit(1), 10_000);
    forceTimer.unref();
    let serverClosed = false;
    let leaderStopped = false;
    const finishShutdown = () => {
      if (!serverClosed || !leaderStopped) return;
      void pool
        .end()
        .catch(() => undefined)
        .finally(() => process.exit(0));
    };
    server.close(() => {
      serverClosed = true;
      finishShutdown();
    });
    void stopBackgroundLeader()
      .catch((err) => console.error('Failed to stop background leader:', err instanceof Error ? err.message : err))
      .finally(() => {
        leaderStopped = true;
        finishShutdown();
      });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch((err) => {
  console.error('Failed to start Tessera server:', err);
  process.exit(1);
});
