
import type { NextFunction, Request, Response } from 'express';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import * as schema from './schema.ts';
import { DEMO_ORG_ID } from './seed.ts';
import { verifySandboxToken, isSandboxPlatformPreviewRoute } from '../server/middleware/auth.ts';
import { TENANT_REQUEST_CONCURRENCY, pool, readBoundedIntEnv, tenantAls } from './index.ts';
import { RequestSlotLimiter } from './requestSlots.ts';
import type { TenantRequestContext } from './index.ts';

/**
 * Paths that never need a tenant-scoped DB client: liveness/version, public
 * status/catalog and the static OpenAPI document. Keeping them off the tenant
 * slot pool means load-balancer probes and public pages cannot be starved by
 * API traffic.
 */
const TENANT_SCOPE_SKIP_PATHS = new Set([
  '/api/health',
  '/api/version',
  '/api/public/status',
  '/api/public/plans',
  '/api/v1/openapi.json',
]);
const TENANT_REQUEST_WAIT_TIMEOUT_MS = readBoundedIntEnv('SQL_REQUEST_WAIT_TIMEOUT_MS', 10_000, 250, 120_000);
const tenantRequestSlots = new RequestSlotLimiter(TENANT_REQUEST_CONCURRENCY);

export function tenantConcurrencyStats() {
  return {
    limit: TENANT_REQUEST_CONCURRENCY,
    active: tenantRequestSlots.activeCount,
    waiting: tenantRequestSlots.waitingCount,
  };
}

/**
 * Tenant GUCs for one checked-out client.
 * `app.tenant_id` scopes the row-level policies; platform-wide bypass is only the
 * explicit per-query platformQuery helper (never ambient SET ROLE for an actor).
 */

export async function applyTenantSettings(client: PoolClient, tenantId: string | null, platformAdmin: boolean, userId: string | null = null): Promise<void> {
  // Never ambient SET ROLE platform_admin for a platformRole actor: platform-wide
  // bypass is an explicit per-query helper (platformQuery) with its own scoped
  // re-check, so org-scoped routes always run tenant-scoped with RLS enforced.
  await client.query('RESET ROLE');
  if (tenantId) {
    await client.query("SELECT set_config('app.tenant_id', $1, false)", [tenantId]);
  } else {
    await client.query('RESET app.tenant_id');
  }
  // app.user_id scopes user-global identity tables (sessions) to the request actor;
  // unset on public requests so those rows fail closed instead of leaking cross-user.
  if (userId) {
    await client.query('SELECT set_config($1, $2, false)', ['app.user_id', userId]);
  } else {
    await client.query('RESET app.user_id');
  }
}

/** Reverse every tenant GUC so a released client can never carry the last tenant. */
export async function resetTenantSettings(client: PoolClient): Promise<void> {
  try { await client.query('RESET ROLE'); } catch { /* client already gone */ }
  try { await client.query('RESET app.tenant_id'); } catch { /* client already gone */ }
  try { await client.query('RESET app.user_id'); } catch { /* client already gone */ }
  try { await client.query('RESET app.bypass_lookup'); } catch { /* client already gone */ }
}

/**
 * pg@8.23 deprecates overlapping client.query() calls on one checked-out client
 * (and pg@9 removes queueing). Route handlers use Promise.all over the shared
 * request client, so serialize every query through a promise chain instead of
 * relying on pg's deprecated internal queue.
 */
function serializeClient(raw: PoolClient): PoolClient {
  let tail: Promise<unknown> = Promise.resolve();
  const serializedQuery = (...args: unknown[]) => {
    const run = tail.then(() => (raw.query as (...a: unknown[]) => unknown)(...args));
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  return new Proxy(raw, {
    get(target, prop) {
      if (prop === 'query') return serializedQuery;
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set(target, prop, value) {
      return Reflect.set(target, prop, value, target);
    },
  }) as PoolClient;
}

function releaseClient(client: PoolClient, releasedRef: { done: boolean }, onReleased?: () => void): void {
  if (releasedRef.done) return;
  releasedRef.done = true;
  void resetTenantSettings(client)
    .catch(() => undefined)
    .finally(() => {
      try { client.release(); } catch { /* pool already gone */ }
      onReleased?.();
    });
}

export interface TenantScopeOptions {
  forceTenantId?: string | null;
}

/**
 * Middleware: check out one exclusive pg client per request, bind the request's
 * `db` to it inside the request's AsyncLocalStorage context, apply tenant GUCs, and
 * release the client with every tenant GUC reset when the response closes.
 * Non-/api paths skip the checkout entirely.
 */

function sandboxTenantFor(req: Request): string | null {
  try {
    const header = req.headers['authorization'];
    if (typeof header !== 'string' || !header.startsWith('Bearer sbx.')) return null;
    const verified = verifySandboxToken(header.slice('Bearer '.length).trim());
    if (!verified) return null;
    // Sandbox tokens pin exactly their demo tenant (meridian or helios); a
    // mismatched or forged org fails closed above.
    return verified.tenantId;
  } catch {
    return null;
  }
}

export function tenantScope(options: TenantScopeOptions = {}): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    const rawPath = req.path || req.originalUrl || '';
    const path = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;
    if (!path.startsWith('/api') || TENANT_SCOPE_SKIP_PATHS.has(path)) {
      next();
      return;
    }
    void (async () => {
      const acquired = await tenantRequestSlots.acquire(TENANT_REQUEST_WAIT_TIMEOUT_MS);
      if (!acquired) {
        if (!res.headersSent) {
          res.setHeader('Retry-After', '1');
          res.setHeader('Cache-Control', 'no-store');
          res.status(503).json({ error: 'Server is busy. Please retry shortly.' });
        }
        return;
      }
      let slotReleased = false;
      const releaseSlot = (): void => {
        if (slotReleased) return;
        slotReleased = true;
        tenantRequestSlots.release();
      };
      // The client may have gone away while waiting for a slot.
      // NOTE: never test `req.destroyed` here — Node auto-destroys the
      // request stream once express.json() has consumed the body, which
      // would false-positive on every POST with a body and hang the request.
      if (res.writableEnded || res.destroyed) {
        releaseSlot();
        return;
      }
      let rawClient: PoolClient;
      try {
        rawClient = await pool.connect();
      } catch (err) {
        releaseSlot();
        next(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      if (res.writableEnded || res.destroyed) {
        try { rawClient.release(); } catch { /* pool already gone */ }
        releaseSlot();
        return;
      }
      const client = serializeClient(rawClient);
      const releasedRef = { done: false };
      let requestFinished = false;
      const finishRequest = (): void => {
        if (requestFinished) return;
        requestFinished = true;
        releaseClient(client, releasedRef, releaseSlot);
      };
      try {
        const authActor = req as { actor?: { organizationId?: string; platformRole?: string; isSandbox?: boolean; role?: string; userId?: string } };
        const actor = authActor.actor;
        let tenantId = actor?.organizationId ?? null;
        // No request ever SET ROLE platform_admin ambiently: sandbox or not, every
        // request runs as the app role tenant-scoped (its demo tenant for sandbox) so
        // tenant_isolation RLS stays enforced; platform-wide bypass is the explicit
        // per-query platformQuery helper only.
        let platformAdmin = Boolean(actor?.platformRole === 'platform_admin' && !actor.isSandbox);
        let sandboxPlatformPreview = false;
        // Sandbox platform_admin persona preview is allowed on the platform
        // console routes (/api/v1/platform/*) only, tenant-scoped to the persona's
        // own demo tenant: platformQuery stays tenant-scoped instead of running
        // app-level bypass.
        if (!platformAdmin && actor?.isSandbox && actor?.role === 'platform_admin' && isSandboxPlatformPreviewRoute(req)) {
          sandboxPlatformPreview = true;
        }
        const sbxTenant = sandboxTenantFor(req);
        if (path.startsWith('/api/sandbox')) {
          // A sandbox token already pins its demo tenant (meridian or helios); keep
          // the persona's tenant instead of forcing the default demo org so a helios
          // persona never runs meridian-scoped queries in the pre-applyTenant window.
          tenantId = sbxTenant ?? DEMO_ORG_ID;
        } else if (sbxTenant) {
          tenantId = sbxTenant;
        }
        await applyTenantSettings(client, tenantId, platformAdmin, actor?.userId ?? null);
        const db = drizzle(client, { schema });
        const ctx: TenantRequestContext = { client, db, tenantId, platformAdmin, sandboxPlatformPreview };
        res.on('close', finishRequest);
        res.on('finish', finishRequest);
        tenantAls.run(ctx, () => {
          next();
        });
      } catch (e) {
        finishRequest();
        next(e instanceof Error ? e : new Error(String(e)));
      }
    })();
  };
}
/**
 * Re-apply the authenticated actor's tenant onto the already checked-out client.
 * Runs after requireAuth (req.actor populated), before route handlers.
 */
export function applyTenant(req: Request, res: Response, next: NextFunction): void {
  const ctx = tenantAls.getStore();
  if (!ctx) { next(); return; }
  const actor = (req as { actor?: { organizationId?: string; platformRole?: string; isSandbox?: boolean; role?: string; userId?: string } }).actor;
  const tenantId = actor?.organizationId ?? null;
  // No actor takes an ambient PG bypass here; platformAdmin only flags the explicit platformQuery helper's app-level re-check.
  let platformAdmin = Boolean(actor?.platformRole === 'platform_admin' && !actor?.isSandbox);
  let sandboxPlatformPreview = false;
  // Sandbox platform_admin persona preview on the platform console routes
  // (/api/v1/platform/*) only; platformQuery scopes the persona to its own demo
  // tenant instead of granting the app-level bypass.
  if (!platformAdmin && actor?.isSandbox && actor?.role === 'platform_admin' && isSandboxPlatformPreviewRoute(req)) {
    sandboxPlatformPreview = true;
  }
  ctx.tenantId = tenantId;
  ctx.platformAdmin = platformAdmin;
  (ctx as { sandboxPlatformPreview?: boolean }).sandboxPlatformPreview = sandboxPlatformPreview;
  void applyTenantSettings(ctx.client, tenantId, platformAdmin, actor?.userId ?? null)
    .then(() => next())
    .catch((e) => next(e));
}
