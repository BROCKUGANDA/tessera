import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, PoolClient } from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

function resolveSslMode(raw: string | undefined): any {
  const mode = (raw || '').trim().toLowerCase();
  if (!mode || mode === 'false' || mode === 'prefer' || mode === 'disable') return undefined;
  if (mode === 'require') return { rejectUnauthorized: false };
  if (mode === 'verify-ca' || mode === 'verify-full') {
    const ca = process.env['SQL_SSL_CA'];
    return ca ? { rejectUnauthorized: true, ca } : { rejectUnauthorized: true };
  }
  return undefined;
}

export const createPool = (): Pool => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env['SQL_HOST'],
      port: Number(process.env['SQL_PORT'] || process.env['PGPORT'] || 5432),
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      // TLS only when the host requires it (e.g. external managed Postgres).
      ssl: resolveSslMode(process.env['SQL_SSL']),
      max: 10,
      connectionTimeoutMillis: 15000,
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle PostgreSQL pool client:', err.message);
    });
  }
  return global._postgresPool;
};

export const pool = createPool();

/**
 * Per-request tenant context.
 *
 * The application pool reuses clients, so a bare `SET app.tenant_id` would leak the
 * previous request's tenant into the next borrower. Instead every request checks out
 * its own client (`pool.connect()`), runs exclusively on it, and resets every tenant
 * GUC before releasing it back.
 */
export interface TenantRequestContext {
  client: PoolClient;
  db: NodePgDatabase<typeof schema>;
  tenantId: string | null;
  platformAdmin: boolean;
}

export const tenantAls = new AsyncLocalStorage<TenantRequestContext>();

/**
 * Pre-actor tenant scoping (least-privilege runtime follow-up): inside auth the
 * actor's organization is not known yet, but pre-actor lookups (membership /
 * provisioning) hit RLS-covered tables where an unset `app.tenant_id` fails closed
 * to zero rows. Scope the request client's tenant GUC from the claim/resolved org
 * BEFORE those lookups; `applyTenant` re-applies per actor afterwards and the
 * client release resets everything.
 */
export async function scopeRequestTenant(orgId: string | null): Promise<void> {
  const ctx = tenantAls.getStore();
  if (!ctx) return;
  try {
    if (orgId) {
      await ctx.client.query("SELECT set_config('app.tenant_id', $1, false)", [orgId]);
    } else {
      await ctx.client.query('RESET app.tenant_id');
    }
  } catch {
    /* client already gone */
  }
}

/**
 * Run a pre-actor lookup bypass-scoped when the row's organization is unknown until
 * the row itself is read (API key / SCIM token by hash). Wrapper-only use; RESET ROLE
 * always follows so no pooled borrower inherits the bypass role.
 */
export async function bypassScope<T>(fn: () => Promise<T>): Promise<T> {
  const ctx = tenantAls.getStore();
  if (!ctx) return fn();
  let elevated = false;
  try {
    const roleCheck = await ctx.client.query("SELECT 1 FROM pg_roles WHERE rolname = 'platform_admin'");
    elevated = (roleCheck.rowCount ?? 0) > 0;
    if (elevated) await ctx.client.query('SET ROLE platform_admin');
  } catch {
    elevated = false;
  }
  try {
    return await fn();
  } finally {
    if (elevated) {
      try {
        await ctx.client.query('RESET ROLE');
      } catch {
        /* client already gone */
      }
    }
  }
}

export async function withSystemDb<T>(fn: (database: NodePgDatabase<typeof schema>) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    const roleCheck = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'platform_admin'").catch(() => ({ rowCount: 0 }));
    if (roleCheck.rowCount) {
      await client.query('SET ROLE platform_admin').catch(() => undefined);
    }
    return await fn(drizzle(client, { schema }));
  } finally {
    try { await client.query('RESET ROLE'); } catch { /* gone */ }
    client.release();
  }
}

/** The tenant-scoped context of the request currently being served, if any. */
export function getTenantContext(): TenantRequestContext | undefined {
  return tenantAls.getStore();
}

/** Tenant id pinned for the current request, or null when unauthenticated/public. */
export function currentTenantId(): string | null {
  const ctx = tenantAls.getStore();
  return ctx ? ctx.tenantId : null;
}

/** Drizzle instance bound to the shared pool, used only outside request contexts. */
const poolDb = drizzle(pool, { schema });

/**
 * `db` resolves to the per-request checked-out client's drizzle instance inside a
 * request, so every query site (`db.select()...`) automatically runs on the
 * request's exclusive client under its tenant GUC. Outside a request it falls back
 * to the shared pool without any tenant GUC (fail closed: unset -> zero rows).
 */
const tenantDbHandler: ProxyHandler<object> = {
  get(_target, prop, _receiver) {
    const ctx = tenantAls.getStore();
    const resolved: any = ctx ? ctx.db : poolDb;
    const value = resolved[prop as keyof typeof resolved];
    if (typeof value === 'function') return value.bind(resolved);
    return value;
  },
  set() {
    return false;
  },
  has(_target, prop) {
    const ctx = tenantAls.getStore();
    const resolved: any = ctx ? ctx.db : poolDb;
    return prop in resolved;
  },
};

export const db = new Proxy({}, tenantDbHandler) as NodePgDatabase<typeof schema>;
