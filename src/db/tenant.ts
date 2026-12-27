
import type { NextFunction, Request, Response } from 'express';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import * as schema from './schema.ts';
import { DEMO_ORG_ID } from './seed.ts';
import { verifySandboxToken, isSandboxPlatformPreviewRoute } from '../server/middleware/auth.ts';
import { pool, tenantAls } from './index.ts';
import type { TenantRequestContext } from './index.ts';

/**
 * Tenant GUCs for one checked-out client.
 * `app.tenant_id` scopes the row-level policies; platform-wide bypass is only the
 * explicit per-query platformQuery helper (never ambient SET ROLE for an actor).
 */

export async function applyTenantSettings(client: PoolClient, tenantId: string | null, platformAdmin: boolean): Promise<void> {
  // Never ambient SET ROLE platform_admin for a platformRole actor: platform-wide
  // bypass is an explicit per-query helper (platformQuery) with its own scoped
  // re-check, so org-scoped routes always run tenant-scoped with RLS enforced.
  await client.query('RESET ROLE');
  if (tenantId) {
    await client.query("SELECT set_config('app.tenant_id', $1, false)", [tenantId]);
  } else {
    await client.query('RESET app.tenant_id');
  }
}

/** Reverse every tenant GUC so a released client can never carry the last tenant. */
export async function resetTenantSettings(client: PoolClient): Promise<void> {
  try { await client.query('RESET ROLE'); } catch { /* client already gone */ }
  try { await client.query('RESET app.tenant_id'); } catch { /* client already gone */ }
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

function releaseClient(client: PoolClient, releasedRef: { done: boolean }): void {
  if (releasedRef.done) return;
  releasedRef.done = true;
  void resetTenantSettings(client)
    .catch(() => undefined)
    .finally(() => {
      try { client.release(); } catch { /* pool already gone */ }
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
    const path = req.path || req.originalUrl || '';
    if (!path.startsWith('/api')) {
      next();
      return;
    }
    const releasedRef = { done: false };
    pool.connect(async (err, rawClient) => {
      if (err || !rawClient) { next(err || new Error('tenantScope: pool.connect failed')); return; }
      const client = serializeClient(rawClient);
      try {
        const authActor = req as { actor?: { organizationId?: string; platformRole?: string; isSandbox?: boolean; role?: string } };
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
          tenantId = DEMO_ORG_ID;
        } else if (sbxTenant) {
          tenantId = sbxTenant;
        }
        await applyTenantSettings(client, tenantId, platformAdmin);
        const db = drizzle(client, { schema });
        const ctx: TenantRequestContext = { client, db, tenantId, platformAdmin };
        res.on('close', () => releaseClient(client, releasedRef));
        res.on('finish', () => releaseClient(client, releasedRef));
        tenantAls.run(ctx, () => {
          next();
        });
      } catch (e) {
        releaseClient(client, releasedRef);
        next(e instanceof Error ? e : new Error(String(e)));
      }
    });
  };
}
/**
 * Re-apply the authenticated actor's tenant onto the already checked-out client.
 * Runs after requireAuth (req.actor populated), before route handlers.
 */
export function applyTenant(req: Request, res: Response, next: NextFunction): void {
  const ctx = tenantAls.getStore();
  if (!ctx) { next(); return; }
  const actor = (req as { actor?: { organizationId?: string; platformRole?: string; isSandbox?: boolean; role?: string } }).actor;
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
  void applyTenantSettings(ctx.client, tenantId, platformAdmin)
    .then(() => next())
    .catch((e) => next(e));
}
