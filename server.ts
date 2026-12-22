import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import express, { type NextFunction, type Response } from 'express';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { createServer as createViteServer } from 'vite';
import { db, bypassScope, pool } from './src/db/index.ts';
import * as s from './src/db/schema.ts';
import { seedDemoWorkspace } from './src/db/seed.ts';
import { hashSecretToken } from './src/domain/securityGuards.ts';
import {
  correlationMiddleware,
  requireAuth,
  requireRole,
  mintSandboxToken,
  type AuthedRequest,
} from './src/server/middleware/auth.ts';
import { tenantScope, applyTenant } from './src/db/tenant.ts';
import { securityHeaders, rateLimit } from './src/server/middleware/rateLimit.ts';
import { requestMetrics } from './src/server/middleware/metrics.ts';
import { createCoreRouter } from './src/server/routes/core.ts';
import { createDiscoveryRouter } from './src/server/routes/discovery.ts';
import { createIntroductionsRouter } from './src/server/routes/introductions.ts';
import { createAgentsRouter } from './src/server/routes/agents.ts';
import { createAdminRouter } from './src/server/routes/admin.ts';
import { createBillingRouter, createPaystackWebhookHandler } from './src/server/routes/billing.ts';
import { createEnterpriseRouter, createScimRouter } from './src/server/routes/enterprise.ts';
import { createWorkspaceRouter } from './src/server/routes/workspace.ts';
import { createExtensionsRouter } from './src/server/routes/extensions.ts';
import { createCollaborationRouter } from './src/server/routes/collaboration.ts';
import { createMfaRouter } from './src/server/routes/mfa.ts';
import { createPasskeysRouter } from './src/server/routes/passkeys.ts';
import { mfaEncryptionConfigured } from './src/server/services/mfaSecrets.ts';
import { createWorkosSsoRouter } from './src/server/routes/workosSso.ts';
import { createRemoteTestAgentRouter } from './src/server/services/a2aGateway.ts';
import { buildOpenApiSpec } from './src/server/services/openapi.ts';
import { isAiConfigured } from './src/server/services/ai.ts';
import { getPaystackMode, isPaystackConfigured } from './src/server/services/paystack.ts';
import { webhookEncryptionConfigured } from './src/server/services/webhookSecrets.ts';
import { startRetryConsumer } from './src/server/services/agentTaskRetry.ts';
import { startLifecycleScheduler } from './src/server/services/lifecycle.ts';
import { startHealthMonitor } from './src/server/services/healthMonitor.ts';
import { tenantLocked } from './src/domain/edgeFallbacks.ts';
import type { RoleKey } from './src/domain/policyEngine.ts';

const PORT = Number(process.env['PORT'] || 3000);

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

function validateProductionConfig(): void {
  if (!IS_PROD) return;
  const required = ['SQL_HOST', 'SQL_USER', 'SQL_PASSWORD', 'SQL_DB_NAME', 'SESSION_SECRET'] as const;
  const missing = required.filter((key) => !(process.env[key] || '').trim());
  if (missing.length > 0) throw new Error(`Missing required production configuration: ${missing.join(', ')}`);
  if ((process.env['SESSION_SECRET'] || '').trim().length < 32) throw new Error('SESSION_SECRET must be at least 32 characters in production.');
}

async function start() {
  validateProductionConfig();
  if (!webhookEncryptionConfigured()) {
    console.warn('WEBHOOK_SECRET_ENCRYPTION_KEY is not set: webhook signing secrets are stored raw at rest.');
  }
  if (!mfaEncryptionConfigured()) {
    console.warn('MFA_SECRET_ENCRYPTION_KEY is not set: TOTP enroll/verify fail closed (503 configured:false).');
  }
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  // Escape <, >, & in JSON responses (mitigates HTML-embedding/XSSI).
  app.set('json escape', true);
  // CORS: only the configured origins may call the API cross-origin.
  const allowedOrigins = (process.env['CORS_ORIGIN'] || 'http://localhost:3000')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Correlation-ID');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });
  app.use(securityHeaders);
  app.use(correlationMiddleware);
  // Ephemeral in-memory HTTP request counter by route pattern (Prometheus counter source).
  app.use(requestMetrics());
  // Per-request tenant-scoped DB client wrapper (checked-out pg.Client per request).
  app.use(tenantScope());
  // Paystack webhook requires exact raw JSON bytes for HMAC-SHA512 verification
  app.post(
    '/api/webhooks/paystack',
    rateLimit({ capacity: 60, refillPerSecond: 2 }),
    express.raw({ type: 'application/json', limit: '1mb' }),
    createPaystackWebhookHandler(),
  );

  // WorkOS webhooks require exact raw JSON bytes for HMAC-SHA256 verification.
  app.post(
    '/api/webhooks/workos',
    rateLimit({ capacity: 60, refillPerSecond: 2 }),
    express.raw({ type: 'application/json', limit: '1mb' }),
    async (req, res) => {
      try {
        const { verifyWorkOsWebhook } = await import('./src/server/services/workos.ts');
        const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : JSON.stringify(req.body ?? {});
        const signature = String(req.headers['workos-signature'] || '');
        const secret = (process.env['WORKOS_WEBHOOK_SECRET'] || '').trim();
        if (!secret || !verifyWorkOsWebhook(raw, signature, secret)) {
          res.status(401).json({ error: 'Invalid webhook signature.' });
          return;
        }
        const event = JSON.parse(raw) as { event?: string; data?: { id?: string } };
        const id = `wh_${crypto.randomBytes(8).toString('hex')}`;
        await bypassScope(() =>
          db.insert(s.webhookEvents).values({
            id,
            providerKey: 'workos',
            eventType: event.event || 'unknown',
            payloadSummary: raw.slice(0, 2000),
            signatureVerified: true,
            status: 'received',
          }),
        );
        res.json({ ok: true, id });
      } catch (err) {
        console.error('WorkOS webhook failed:', err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'Webhook processing failed.' });
      }
    },
  );

  app.use(express.json({ limit: '1mb' }));
  // Authenticated API responses must never be cached by browsers or proxies.
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Health probe (lazy DB query ONLY when explicitly hit)
  app.get('/api/health', async (_req, res) => {
    try {
      await db.execute(sql`SELECT 1`);
      res.json({
        status: 'ok',
        service: 'tessera-platform',
        timestamp: new Date().toISOString(),
        uptimeSeconds: Math.floor(process.uptime()),
        database: 'connected',
        aiConfigured: isAiConfigured(),
      });
    } catch (err) {
      console.error('Health probe DB check failed:', err instanceof Error ? err.message : err);
      res.status(503).json({
        status: 'degraded',
        service: 'tessera-platform',
        timestamp: new Date().toISOString(),
        database: 'unavailable',
      });
    }
  });

  // Live OpenAPI 3.1 specification
  app.get('/api/v1/openapi.json', (_req, res) => {
    res.json(buildOpenApiSpec());
  });

  // Public contact / demo request form (persisted to PostgreSQL)
  app.post('/api/public/contact', rateLimit({ capacity: 20, refillPerSecond: 0.5 }), async (req, res) => {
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
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Please complete all required fields.' });
        return;
      }
      const id = `req_${crypto.randomBytes(6).toString('hex')}`;
      await db.insert(s.contactRequests).values({ id, ...parsed.data });
      void import('./src/server/services/email.ts').then((m) => {
        m.sendContactConfirmationEmail(parsed.data.email, parsed.data.fullName).catch((e) =>
          console.error('Contact confirmation email failed:', e instanceof Error ? e.message : e),
        );
        // Notify founder/ops of every inquiry (demo, contact, enterprise)
        m.sendOpsNotificationEmail(m.supportOpsEmail(), `${({ demo: 'Demo', contact: 'Contact', enterprise: 'Enterprise' } as Record<string, string>)[parsed.data.requestType] || parsed.data.requestType}: ${parsed.data.fullName} (${parsed.data.organizationName || 'n/a'})`, id).catch((e) =>
          console.error('Contact ops notification email failed:', e instanceof Error ? e.message : e),
        );
      }).catch((e) => console.error('Email module load failed:', e instanceof Error ? e.message : e));
      res.status(201).json({
        ok: true,
        id,
        message: 'Thank you. Your inquiry has been recorded for the AI Azimara enterprise team.',
      });
    } catch (err) {
      console.error('Public contact submit failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to submit request right now.' });
    }
  });

  // Public system status endpoint (no tenant data exposed)
  app.get('/api/public/status', async (_req, res) => {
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
  app.get('/api/public/invitations/:token', rateLimit({ capacity: 30, refillPerSecond: 1 }), async (req, res) => {
    try {
      const hash = hashSecretToken(String(req.params.token || ''));
      // Token lookups happen before any tenant is known: scope bypass must be
      // explicit so the endpoint also works under a least-privilege RLS role.
      const [inv] = await bypassScope(() =>
        db.select().from(s.workspaceInvitations).where(eq(s.workspaceInvitations.tokenHash, hash)),
      );
      if (!inv) {
        res.status(404).json({ error: 'Invitation not found.' });
        return;
      }
      const [org] = await bypassScope(() =>
        db.select({ name: s.organizations.name }).from(s.organizations).where(eq(s.organizations.id, inv.organizationId)),
      );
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
  app.post('/api/public/compliance-request', rateLimit({ capacity: 15, refillPerSecond: 0.3 }), async (req, res) => {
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
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Complete all required fields.' });
        return;
      }
      const id = `creq_${crypto.randomBytes(6).toString('hex')}`;
      await bypassScope(() =>
        db.insert(s.complianceRequests).values({ id, organizationId: null, ...parsed.data, status: 'received', isDemo: false }),
      );
      void import('./src/server/services/email.ts').then((m) => {
        m.sendComplianceRequestConfirmationEmail(parsed.data.requesterEmail, parsed.data.requesterName, ({ dpa: 'DPA', security_pack: 'Security architecture pack' } as Record<string, string>)[parsed.data.requestType] || parsed.data.requestType).catch((e) =>
          console.error('Compliance confirmation email failed:', e instanceof Error ? e.message : e),
        );
        m.sendOpsNotificationEmail(m.supportOpsEmail(), `${({ dpa: 'DPA', security_pack: 'Security architecture pack' } as Record<string, string>)[parsed.data.requestType] || parsed.data.requestType}: ${parsed.data.companyName} (${parsed.data.requesterName})`, id).catch((e) =>
          console.error('Compliance ops notification email failed:', e instanceof Error ? e.message : e),
        );
      }).catch((e) => console.error('Email module load failed:', e instanceof Error ? e.message : e));
      res.status(201).json({ ok: true, id, message: 'Request logged. The AI Azimara security team will respond via email.' });
    } catch {
      res.status(500).json({ error: 'Unable to submit compliance request.' });
    }
  });

  // Public referral click tracker
  app.get('/api/public/referral/:code', rateLimit({ capacity: 60, refillPerSecond: 2 }), async (req, res) => {
    try {
      const code = String(req.params.code || '').trim().toUpperCase().slice(0, 40);
      const [row] = await bypassScope(() =>
        db.select({ id: s.referralLinks.id, label: s.referralLinks.label, code: s.referralLinks.code }).from(s.referralLinks).where(eq(s.referralLinks.code, code)),
      );
      if (!row) {
        res.status(404).json({ valid: false });
        return;
      }
      const cookieName = `refc_${row.id}`;
      const alreadyCounted = String(req.headers.cookie || '').split(';').some((c) => c.trim().startsWith(`${cookieName}=`));
      if (!alreadyCounted) {
        await bypassScope(() =>
          db.update(s.referralLinks).set({ clicks: sql`${s.referralLinks.clicks} + 1` }).where(eq(s.referralLinks.id, row.id)),
        );
        res.setHeader('Set-Cookie', `${cookieName}=1; Path=/; Max-Age=86400; SameSite=Lax`);
      }
      res.json({ valid: true, code: row.code, label: row.label });
    } catch {
      res.status(500).json({ valid: false });
    }
  });

  // Isolated synthetic demonstration sandbox session endpoints
  app.post('/api/sandbox/session', rateLimit({ capacity: 30, refillPerSecond: 1 }), async (req, res) => {
    try {
      await seedDemoWorkspace(false);
      const requested = String((req.body as { persona?: string })?.persona || 'org_admin') as RoleKey;
      const allowed: RoleKey[] = ['member', 'relationship_manager', 'org_admin', 'platform_admin'];
      const persona = allowed.includes(requested) ? requested : 'org_admin';
      const token = mintSandboxToken(persona);
      res.json({
        token,
        persona,
        isDemo: true,
        notice: 'Demonstration workspace uses synthetic data isolated from live customer tenants.',
      });
    } catch (err) {
      console.error('Sandbox session creation failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to start demonstration workspace.' });
    }
  });

  app.post('/api/sandbox/role', requireAuthScoped, async (req: AuthedRequest, res) => {
    if (!req.actor?.isSandbox) {
      res.status(403).json({ error: 'Persona switching is available only inside the demonstration sandbox.' });
      return;
    }
    const requested = String((req.body as { persona?: string })?.persona || 'org_admin') as RoleKey;
    const allowed: RoleKey[] = ['member', 'relationship_manager', 'org_admin', 'platform_admin'];
    const persona = allowed.includes(requested) ? requested : 'org_admin';
    res.json({ token: mintSandboxToken(persona), persona });
  });

  app.post('/api/sandbox/reset', requireAuthScoped, async (req: AuthedRequest, res) => {
    if (!req.actor?.isSandbox) {
      res.status(403).json({ error: 'Reset is restricted to the demonstration sandbox.' });
      return;
    }
    try {
      await seedDemoWorkspace(true);
      res.json({ ok: true, message: 'Demonstration workspace restored to its clean initial state.' });
    } catch (err) {
      console.error('Sandbox reset failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to reset sandbox.' });
    }
  });

  // Independently operated local A2A remote test agent
  app.use('/api/a2a/remote-test-agent', createRemoteTestAgentRouter());

  // SCIM 2.0 provisioning API (bearer-token authenticated, tenant-scoped)
  app.use('/api/scim/v2', rateLimit({ capacity: 120, refillPerSecond: 3 }), createScimRouter());

  // Public SSO endpoints (WorkOS) must be registered before requireAuth.
  app.use('/api/v1', createWorkosSsoRouter());
  // Passkey registration is authenticated inside the router; passkey sign-in is public pre-auth.
  app.use('/api/v1', createPasskeysRouter());

  // Protected versioned API
  const apiLimiter = rateLimit({ capacity: 240, refillPerSecond: 8 });
  // Defense-in-depth: block non-admin users from admin/platform route prefixes.
  // `/org/support` is intentionally available to every workspace member so
  // they can open a support case without an administrator account.
  const orgAdminRole = requireRole('org_admin', 'platform_admin');
  app.use('/api/v1/org', requireAuthScoped, (req, res, next) => {
    if ((req.method === 'POST' || req.method === 'GET') && req.path === '/support') {
      next();
      return;
    }
    orgAdminRole(req, res, next);
  });
  app.use('/api/v1/platform', requireAuthScoped, requireRole('platform_admin'));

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
      if (org && tenantLocked(org.status)) {
        res.status(423).json({
          error: `Workspace is ${String(org.status).replace(/_/g, ' ')}. Write operations are disabled while data remains available for export.`,
          code: 'TENANT_LOCKED',
        });
        return;
      }
      next();
    } catch (err) {
      next(err);
    }
  };

  // Mount the limiter and auth once, then compose the routers. Previously the
  // limiter/auth pair was repeated on every router mount, consuming one token
  // per skipped router (up to 11 tokens for requests handled by later routers).
  app.use('/api/v1', apiLimiter, requireAuthScoped, tenantWriteGate);
  app.use('/api/v1', createCoreRouter());
  app.use('/api/v1', createDiscoveryRouter());
  app.use('/api/v1', createIntroductionsRouter());
  app.use('/api/v1', createAgentsRouter());
  app.use('/api/v1', createAdminRouter());
  app.use('/api/v1', createBillingRouter());
  app.use('/api/v1', createEnterpriseRouter());
  app.use('/api/v1', createWorkspaceRouter());
  app.use('/api/v1', createExtensionsRouter());
  app.use('/api/v1', createCollaborationRouter());
  app.use('/api/v1', createMfaRouter());

  // JSON 404 for unknown API paths
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Frontend Vite middleware (dev) or built static files (prod)
  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    // Hashed build assets (content-addressed names) cache forever at the edge and in the
    // browser; versioned images (epoch-suffixed filenames) cache for a year; the HTML shell
    // always revalidates so deploys propagate immediately.
    app.use(
      express.static(distDir, {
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
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'), {
        headers: { 'Cache-Control': 'no-cache, must-revalidate' },
      });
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
    res.status(500).send('Unexpected server error.');
  });

  // Bounded retry + dead-letter consumer over agent_task_retries (opt out via env).
  startRetryConsumer();
  startLifecycleScheduler();
  startHealthMonitor();

  // Production environment validation: fail fast instead of silently running with
  // insecure or misbound security configuration (rule: no insecure fallbacks).
  if (process.env['NODE_ENV'] === 'production') {
    const problems: string[] = [];
    const sessionSecret = (process.env['SESSION_SECRET'] || '').trim();
    if (!sessionSecret || sessionSecret.length < 32) problems.push('SESSION_SECRET must be set to 32+ random characters in production.');
    const rpId = (process.env['WEBAUTHN_RP_ID'] || '').trim();
    if (!rpId || rpId === 'localhost') problems.push('WEBAUTHN_RP_ID must be set to the production relying-party domain in production.');
    const rpOrigin = (process.env['WEBAUTHN_ORIGIN'] || '').trim();
    if (!rpOrigin || rpOrigin.includes('localhost')) problems.push('WEBAUTHN_ORIGIN must be set to the production HTTPS origin in production.');
    if (!(process.env['MFA_SECRET_ENCRYPTION_KEY'] || '').trim()) problems.push('MFA_SECRET_ENCRYPTION_KEY must be set in production (TOTP seeds fail closed without it).');
    if (!(process.env['WEBHOOK_SECRET_ENCRYPTION_KEY'] || '').trim()) problems.push('WEBHOOK_SECRET_ENCRYPTION_KEY must be set in production (webhook signing secrets must be encrypted at rest).');
    if (problems.length > 0) {
      console.error('Production environment validation failed:\n' + problems.map((p) => ' - ' + p).join('\n'));
      process.exit(1);
    }
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Tessera server listening on http://0.0.0.0:${PORT}`);
  });
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use. Set PORT to a free port and restart.`);
    } else {
      console.error('Server failed to start:', err.message);
    }
    process.exit(1);
  });

  // Graceful shutdown: stop accepting connections, then close the DB pool.
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, shutting down Tessera server...`);
    const forceTimer = setTimeout(() => process.exit(1), 10_000);
    forceTimer.unref();
    server.close(() => {
      void pool
        .end()
        .catch(() => undefined)
        .finally(() => process.exit(0));
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch((err) => {
  console.error('Failed to start Tessera server:', err);
  process.exit(1);
});
