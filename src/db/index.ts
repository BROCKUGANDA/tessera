import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Client as PgClient, Pool, PoolClient } from 'pg';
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

export function readBoundedIntEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/**
 * Per-process PostgreSQL pool ceiling. Render Basic Postgres allows 100
 * connections total; keep headroom for admin/system clients and for scaling
 * web instances. The default leaves 20 slots for API requests and 5 for
 * rate-limit/health queries.
 */
export const DB_POOL_MAX = readBoundedIntEnv('SQL_POOL_MAX', 25, 2, 200);
/** Connections kept outside the per-request checkout budget. */
export const DB_POOL_RESERVE = Math.min(
  Math.max(1, readBoundedIntEnv('SQL_POOL_RESERVE', Math.max(1, Math.ceil(DB_POOL_MAX / 5)), 1, 50)),
  Math.max(1, DB_POOL_MAX - 1),
);
/** Maximum API requests allowed to hold a dedicated tenant client at once. */
export const TENANT_REQUEST_CONCURRENCY = Math.max(1, DB_POOL_MAX - DB_POOL_RESERVE);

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
      max: DB_POOL_MAX,
      connectionTimeoutMillis: readBoundedIntEnv('SQL_POOL_CONNECT_TIMEOUT_MS', 15_000, 1_000, 120_000),
      idleTimeoutMillis: readBoundedIntEnv('SQL_POOL_IDLE_TIMEOUT_MS', 30_000, 1_000, 600_000),
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle PostgreSQL pool client:', err.message);
    });
  }
  return global._postgresPool;
};

export const pool = createPool();

/** Live pool + request-slot state for health/ops visibility. */
export function dbPoolStats() {
  return {
    max: DB_POOL_MAX,
    reserve: DB_POOL_RESERVE,
    requestConcurrency: TENANT_REQUEST_CONCURRENCY,
    total: pool.totalCount,
    idle: pool.idleCount,
    waiting: pool.waitingCount,
  };
}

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
  /** Set by the explicit platformQuery helper while its scoped re-check owns isolation. */
  platformScope?: boolean;
  /** Sandbox platform_admin persona previewing exactly the aggregate preview routes. */
  sandboxPlatformPreview?: boolean;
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
function quoteDbIdent(name: string): string {
  return `"${String(name).replace(/"/g, '""')}"`;
}

async function tenantGuc(ctx: TenantRequestContext): Promise<string | null> {
  try {
    const r = await ctx.client.query("SELECT current_setting('app.tenant_id', true) AS g");
    const v = r.rows[0]?.g;
    return typeof v === 'string' && v ? v : null;
  } catch {
    return null;
  }
}

async function orgExists(ctx: TenantRequestContext, orgId: string): Promise<boolean> {
  try {
    const r = await ctx.client.query('SELECT 1 FROM public.organizations WHERE id = $1 LIMIT 1', [orgId]);
    return (r.rowCount ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * Fail-closed-safe org re-check inside the bypass helper: rows read role-bypassed must
 * belong to the request tenant (or the currently scoped tenant GUC); pre-actor rows
 * read before any tenant is known must reference an existing organization. Null-org
 * bookkeeping rows are only readable outside a tenant scope.
 */
async function recheckOrgFilter(ctx: TenantRequestContext, out: unknown): Promise<void> {
  if (ctx.platformScope) return; // explicit platform helper owns its scoping re-check
  const rows: Record<string, unknown>[] = [];
  const collect = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(collect);
    else if (v && typeof v === 'object') rows.push(v as Record<string, unknown>);
  };
  collect(out);
  if (rows.length === 0) return;
  const guc = await tenantGuc(ctx);
  for (const row of rows) {
    const org = row['organizationId'];
    if (org === undefined || org === null) {
      continue; // null-organization bookkeeping rows stay policy-gated per table
    }
    if (typeof org !== 'string') continue;
    if (ctx.tenantId === org || guc === org) continue;
    if (ctx.tenantId == null && guc == null) {
      if (!(await orgExists(ctx, org))) throw new Error(`bypassScope re-check: row organization ${org} does not exist`);
      continue;
    }
    throw new Error(`bypassScope re-check: cross-tenant row ${org} outside tenant scope`);
  }
}

/**
 * Run a pre-actor lookup bypass-scoped when the row's organization is unknown until
 * the row itself is read (API key / SCIM token by hash). Wrapper-only use; the narrow
 * app_bypass role (granted only to the app role) replaces platform_admin so the app
 * login can never SET ROLE platform_admin. RESET ROLE restores the prior role, not the
 * login role, so a platform bypass taken before the call survives mid-request.
 */
export async function bypassScope<T>(fn: () => Promise<T>): Promise<T> {
  const ctx = tenantAls.getStore();
  if (!ctx) return fn();
  let elevated = false;
  let priorRole = '';
  try {
    const info = await ctx.client.query("SELECT pg_has_role(current_user, 'app_bypass', 'MEMBER') AS m, current_user AS cu, session_user AS su");
    const row = (info.rows[0] ?? {}) as { m?: unknown; cu?: unknown; su?: unknown };
    priorRole = typeof row.cu === 'string' ? row.cu : '';
    elevated = Boolean(row.m);
    if (elevated) await ctx.client.query('SET ROLE app_bypass');
  } catch {
    elevated = false;
  }
  try {
    const out = await fn();
    await recheckOrgFilter(ctx, out);
    return out;
  } finally {
    if (elevated) {
      try {
        await ctx.client.query('RESET ROLE');
        const su = await ctx.client.query('SELECT session_user AS su');
        const sessionUser = (su.rows[0] as { su?: string } | undefined)?.su;
        if (priorRole && sessionUser && priorRole !== sessionUser) {
          await ctx.client.query(`SET ROLE ${quoteDbIdent(priorRole)}`);
        }
      } catch {
        /* best-effort role restore */
      }
    }
  }
}

export async function withSystemDb<T>(fn: (database: NodePgDatabase<typeof schema>) => Promise<T>): Promise<T> {
  // System jobs (demo bootstrap, lifecycle sweeps) run cross-tenant on the dedicated
  // admin connection (superuser, separate credentials) so the app role never needs
  // platform_admin membership; RLS bypass comes from the admin role itself, not from
  // any grant to the app login.
  const adminUser = process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'];
  const adminPassword = process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'];
  const ssl = resolveSslMode(process.env['SQL_SSL']);
  let adminClient: PgClient | null = null;
  try {
    if (adminUser) {
      adminClient = new PgClient({ host: process.env['SQL_HOST'], port: Number(process.env['SQL_PORT'] || process.env['PGPORT'] || 5432), user: adminUser, password: adminPassword, database: process.env['SQL_DB_NAME'], ssl });
      await adminClient.connect();
    }
  } catch {
    adminClient = null;
  }
  if (adminClient) {
    try {
      const sysDb = drizzle(adminClient as unknown as PoolClient, { schema });
      const sysCtx: TenantRequestContext = { client: adminClient as unknown as PoolClient, db: sysDb, tenantId: null, platformAdmin: true };
      return await tenantAls.run(sysCtx, () => fn(sysDb));
    } finally {
      try { await adminClient.query('RESET ROLE').catch(() => undefined); } catch { /* gone */ }
      await adminClient.end().catch(() => undefined);
    }
  }
  // R3-I-06: do not pretend a cross-tenant system operation succeeded under the
  // narrow app_bypass role (it has no policy arm for most tables, so updates are
  // silent no-ops). Fail closed and make the missing admin credentials explicit.
  throw new Error(
    'withSystemDb requires SQL_ADMIN_USER/SQL_ADMIN_PASSWORD; refusing the silent app_bypass fallback.',
  );
}

/**
 * Explicit per-query platform bypass (platform console only): app-level re-check that
 * the request actor is platform_admin, then the narrow app_bypass role under
 * app.platform_scope so policies scope the bypass to platform read tables. Tenant GUC
 * is cleared for the callback and re-applied afterwards; the prior role is restored.
 */
export async function platformQuery<T>(fn: () => Promise<T>): Promise<T> {
  const ctx = tenantAls.getStore();
  if (!ctx) return fn();
  const preview = Boolean(ctx.sandboxPlatformPreview);
  if (!ctx.platformAdmin && !preview) {
    throw new Error('platformQuery requires a platform_admin actor');
  }
  ctx.platformScope = true;
  let switched = false;
  let priorRole = '';
  try {
    const info = await ctx.client.query("SELECT pg_has_role(current_user, 'app_bypass', 'MEMBER') AS m, current_user AS cu, session_user AS su");
    const row = (info.rows[0] ?? {}) as { m?: unknown; cu?: unknown };
    priorRole = typeof row.cu === 'string' ? row.cu : '';
    try {
      await ctx.client.query("SELECT set_config('app.platform_scope', 'on', false)");
    } catch { /* best-effort */ }
    if (preview) {
      // Sandbox platform_admin preview: stay tenant-scoped. No app_bypass role and
      // no tenant reset, so row policies keep the persona pinned to its own demo
      // tenant instead of the app-level cross-tenant platform read arm.
      switched = false;
    } else if (Boolean(row.m)) {
      await ctx.client.query('SET ROLE app_bypass');
      switched = true;
      await ctx.client.query('RESET app.tenant_id');
    } else {
      await ctx.client.query('RESET app.tenant_id');
    }
  } catch {
    switched = false;
  }
  try {
    return await fn();
  } finally {
    ctx.platformScope = false;
    try {
      if (switched) {
        await ctx.client.query('RESET ROLE');
        const su = await ctx.client.query('SELECT session_user AS su');
        const sessionUser = (su.rows[0] as { su?: string } | undefined)?.su;
        if (priorRole && sessionUser && priorRole !== sessionUser) await ctx.client.query(`SET ROLE ${quoteDbIdent(priorRole)}`);
      }
      try { await ctx.client.query('RESET app.platform_scope'); } catch { /* best-effort */ }
      if (ctx.tenantId) await ctx.client.query('SELECT set_config($1, $2, false)', ['app.tenant_id', ctx.tenantId]);
      else await ctx.client.query('RESET app.tenant_id');
    } catch {
      /* best-effort restore */
    }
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
