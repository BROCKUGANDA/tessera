
import type { NextFunction, Request, Response } from 'express';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import * as schema from './schema.ts';
import { DEMO_ORG_ID } from './seed.ts';
import { verifySandboxToken } from '../server/middleware/auth.ts';
import { pool, tenantAls } from './index.ts';
import type { TenantRequestContext } from './index.ts';

/**
 * Tenant GUCs for one checked-out client.
 * `app.tenant_id` scopes the row-level policies; the only platform-wide bypass is
 * the explicit `platform_admin` role via SET ROLE (never derived from tenant GUCs).
 */
let platformAdminRoleMissingWarned = false;

export async function applyTenantSettings(client: PoolClient, tenantId: string | null, platformAdmin: boolean): Promise<void> {
  await client.query('RESET ROLE');
  if (platformAdmin) {
    try {
      await client.query('SET ROLE platform_admin');
    } catch {
      // PG role platform_admin missing (infrastructure drift): fall back to the
      // tenant-scoped connection instead of failing every platform_admin request.
      if (!platformAdminRoleMissingWarned) {
        platformAdminRoleMissingWarned = true;
        console.warn('platform_admin PG role missing; platform bypass unavailable');
      }
    }
  }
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
    return DEMO_ORG_ID; // sandbox tokens are pinned strictly to the demo org by verifySandboxToken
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
        const actor = (req as { actor?: { organizationId?: string; platformRole?: string } }).actor;
        let tenantId = actor?.organizationId ?? null;
        let platformAdmin = Boolean(actor?.platformRole === 'platform_admin');
        const sbxTenant = sandboxTenantFor(req);
        if (path.startsWith('/api/sandbox')) {
          tenantId = DEMO_ORG_ID;
          platformAdmin = true; // trusted demo bootstrap runs role-bypassed; applyTenant re-scopes per actor afterwards
        } else if (sbxTenant) {
          tenantId = sbxTenant;
          platformAdmin = true; // pre-auth bootstrap for verified sandbox tokens; applyTenant re-scopes per actor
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
  const actor = (req as { actor?: { organizationId?: string; platformRole?: string } }).actor;
  const tenantId = actor?.organizationId ?? null;
  const platformAdmin = Boolean(actor?.platformRole === 'platform_admin');
  ctx.tenantId = tenantId;
  ctx.platformAdmin = platformAdmin;
  void applyTenantSettings(ctx.client, tenantId, platformAdmin)
    .then(() => next())
    .catch((e) => next(e));
}
