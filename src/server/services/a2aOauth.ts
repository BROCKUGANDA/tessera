
import {
  encryptWebhookSecret,
  decryptWebhookSecret,
  OAUTH_CLIENT_SECRET_PURPOSE,
} from './webhookSecrets.ts';
import { appendAuditEvent } from './audit.ts';
import { validateExternalUrl, assertSafeOutboundUrl, safeOutboundFetch } from '../../domain/securityGuards.ts';

/**
 * A2A OAuth 2.0 / OIDC workload identity for remote agent peers (directive 5.10).
 *
 * Tessera acts as an OAuth 2.0 client (client_credentials grant, RFC 6749 §4.4)
 * against the remote peer's configured token endpoint and attaches the issued
 * access token as a purpose-bound `X-A2A-OAuth: Bearer <token>` request header.
 * Tokens are fetched server-side only, cached tenant-scoped in memory for the
 * provider's expires_in window, and never logged or returned to callers.
 *
 * Cache limitation (documented, not shared): the token cache is per-process
 * in-memory, so replicas each hold their own token and a revocation at the peer
 * is not reflected cluster-wide until the cached entry expires (TTL) or the peer
 * answers 401, which force-refreshes and re-exchanges for that dispatch.
 */

const DEFAULT_TOKEN_TTL_MS = 300_000;
const MAX_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const TOKEN_FETCH_TIMEOUT_MS = 5000;
// Safety margin subtracted from the provider expiry so a token near its edge is
// refreshed before the peer can reject it with 401.
const EXPIRY_SAFETY_MS = 10_000;
// Bounded cache: beyond this many tenant-scoped entries the oldest are dropped.
const CACHE_MAX_ENTRIES = 512;

export interface OauthClientConfig {
  clientId: string | null | undefined;
  clientSecretStored: string | null | undefined; // enc:v1 envelope or legacy raw
  tokenEndpoint: string | null | undefined;
  scopes: string[] | null | undefined;
}

export interface OauthTokenEntry {
  accessToken: string;
  tokenType: string;
  expiresAtMs: number;
  scope: string | null;
  fetchedAtMs: number;
}

interface CacheSlot {
  key: string;
  entry: OauthTokenEntry;
}

const tokenCache = new Map<string, OauthTokenEntry>();
const cacheOrder: CacheSlot[] = [];

function cacheKey(organizationId: string, remoteAgentId: string, scopeKey: string): string {
  return `oauth:${organizationId}:${remoteAgentId}:${scopeKey}`;
}

function scopeKeyFor(scope: string | null | undefined): string {
  return scope && scope.trim() ? scope.trim() : 'none';
}

/** Tenant-scoped in-memory lookup; expired or missing slots return undefined. */
export function oauthCacheGet(organizationId: string, remoteAgentId: string, scope: string | null | undefined): OauthTokenEntry | undefined {
  const key = cacheKey(organizationId, remoteAgentId, scopeKeyFor(scope));
  const entry = tokenCache.get(key);
  if (!entry) return undefined;
  if (Date.now() >= entry.expiresAtMs) {
    tokenCache.delete(key);
    return undefined;
  }
  return entry;
}

export function oauthCachePut(
  organizationId: string,
  remoteAgentId: string,
  scope: string | null | undefined,
  entry: OauthTokenEntry,
): void {
  const key = cacheKey(organizationId, remoteAgentId, scopeKeyFor(scope));
  if (!tokenCache.has(key)) {
    cacheOrder.push({ key, entry });
    if (cacheOrder.length > CACHE_MAX_ENTRIES) {
      const oldest = cacheOrder.shift();
      if (oldest) tokenCache.delete(oldest.key);
    }
  }
  tokenCache.set(key, entry);
}

/** Drop every cached token for one remote peer (all scope variants) - used after a 401. */
export function oauthCacheInvalidate(organizationId: string, remoteAgentId: string): void {
  const prefix = `oauth:${organizationId}:${remoteAgentId}:`;
  for (const key of [...tokenCache.keys()]) {
    if (key.startsWith(prefix)) tokenCache.delete(key);
  }
  for (let i = cacheOrder.length - 1; i >= 0; i -= 1) {
    if (cacheOrder[i].key.startsWith(prefix)) cacheOrder.splice(i, 1);
  }
}

export function oauthCacheSize(): number {
  return tokenCache.size;
}

export function encryptOauthClientSecret(plaintext: string): string {
  return encryptWebhookSecret(plaintext, OAUTH_CLIENT_SECRET_PURPOSE);
}

export function decryptOauthClientSecret(stored: string): string | null {
  return decryptWebhookSecret(stored, OAUTH_CLIENT_SECRET_PURPOSE);
}

function ttlMsFromExpiresIn(expiresIn: unknown): number {
  if (typeof expiresIn === 'number' && Number.isFinite(expiresIn) && expiresIn > 0) {
    return Math.min(expiresIn * 1000, MAX_TOKEN_TTL_MS);
  }
  if (typeof expiresIn === 'string' && expiresIn.trim() !== '' && !Number.isNaN(Number(expiresIn))) {
    const sec = Number(expiresIn);
    if (sec > 0) return Math.min(sec * 1000, MAX_TOKEN_TTL_MS);
  }
  return DEFAULT_TOKEN_TTL_MS;
}

export type FetchLike = (url: string, init?: Record<string, unknown>) => Promise<{ status: number; ok: boolean; json(): Promise<any>; text(): Promise<string> }>;

interface FetchA2aOauthTokenOptions {
  organizationId: string;
  userId?: string | null;
  actorLabel: string;
  remoteAgentId: string;
  remoteName: string;
  isInternalTestAgent: boolean;
  config: OauthClientConfig;
  scope?: string | null;
  resource?: string | null;
  agentCardUrl?: string | null;
  correlationId?: string;
  isDemo?: boolean;
  fetchFn?: FetchLike;
  audit?: (params: OauthAuditParams) => Promise<string>;
}

export interface OauthTokenResult {
  ok: boolean;
  accessToken?: string;
  tokenType?: string;
  expiresAtMs?: number;
  scope?: string | null;
  status?: number;
  error?: string;
}

export interface OauthAuditParams {
  organizationId: string;
  actorUserId?: string | null;
  actorLabel: string;
  action: string;
  resourceType: string;
  resourceId: string;
  outcome?: 'allowed' | 'denied' | 'error';
  summary: string;
  correlationId?: string;
  isDemo?: boolean;
}

async function defaultAudit(params: OauthAuditParams): Promise<string> {
  return appendAuditEvent(params);
}

/**
 * Exchange client credentials for an access token at the peer's token endpoint.
 * Server-side only; the token never leaves this service except as a Bearer header
 * on the outbound A2A request.
 */
function normalizeEndpoint(url: string): string {
  return (url || '').trim().replace(/\/+$/, '').toLowerCase();
}

interface DiscoveryOutcome {
  ok: boolean;
  tokenEndpoints: string[];
  reason?: string;
}

function collectTokenEndpoints(node: unknown, out: string[]): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectTokenEndpoints(item, out);
    return;
  }
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    const kk = String(key).toLowerCase();
    if ((kk === 'token_endpoint' || kk === 'tokenendpoint') && typeof value === 'string' && value.trim().length > 0) {
      out.push(value.trim());
    } else {
      collectTokenEndpoints(value, out);
    }
  }
}

async function fetchDiscoveryDoc(url: string): Promise<{ ok: boolean; status: number; json?: any }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await safeOutboundFetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (res.status >= 300 && res.status < 400) return { ok: false, status: res.status };
    const text = await res.text().catch(() => '');
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { ok: res.ok, status: res.status, json };
  } catch {
    return { ok: false, status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Discover the peer authorization server's token endpoint (RFC 8414 discovery
 * document first, the registered agent card as fallback) so the configured
 * tokenEndpoint can be confirmed before any credentials are exchanged.
 */
async function discoverPeerTokenEndpoint(tokenEndpoint: string, agentCardUrl: string | null | undefined): Promise<DiscoveryOutcome> {
  let origin: string;
  try {
    origin = new URL(tokenEndpoint).origin;
  } catch {
    return { ok: false, tokenEndpoints: [], reason: 'invalid token endpoint URL' };
  }
  const doc = await fetchDiscoveryDoc(`${origin}/.well-known/oauth-authorization-server`);
  if (doc.ok && doc.json && typeof doc.json.token_endpoint === 'string' && doc.json.token_endpoint.trim()) {
    return { ok: true, tokenEndpoints: [doc.json.token_endpoint.trim()] };
  }
  // Fallback: the registered agent card may declare the token endpoint.
  const candidates: string[] = [];
  if (agentCardUrl) {
    const cardCheck = validateExternalUrl(agentCardUrl);
    if (cardCheck.ok) {
      const safeCard = await assertSafeOutboundUrl(agentCardUrl);
      if (safeCard.ok) {
        const card = await fetchDiscoveryDoc(agentCardUrl);
        if (card.ok) collectTokenEndpoints(card.json, candidates);
      }
    }
  }
  if (candidates.length > 0) return { ok: true, tokenEndpoints: candidates };
  return { ok: false, tokenEndpoints: [], reason: doc.ok ? 'discovery document lists no token endpoint' : 'discovery document unavailable' };
}

export async function fetchA2aOauthToken(opts: FetchA2aOauthTokenOptions): Promise<OauthTokenResult> {
  const audit = opts.audit ?? defaultAudit;
  const { organizationId, userId, actorLabel, remoteAgentId, remoteName, isInternalTestAgent, config, correlationId, isDemo } = opts;

  const missing: string[] = [];
  if (!config.clientId) missing.push('oauth_client_id');
  if (!config.clientSecretStored) missing.push('oauth_client_secret');
  if (!config.tokenEndpoint) missing.push('oauth_token_endpoint');
  if (missing.length > 0) {
    return { ok: false, status: 400, error: `OAuth client configuration for remote agent "${remoteName}" is incomplete.` };
  }

  const clientSecret = decryptOauthClientSecret(config.clientSecretStored!);
  if (!clientSecret) {
    return { ok: false, status: 400, error: `OAuth client secret unavailable for remote agent "${remoteName}".` };
  }

  const tokenEndpoint = config.tokenEndpoint!;
  const urlCheck = validateExternalUrl(tokenEndpoint, { allowInternalTestPath: isInternalTestAgent });
  if (!urlCheck.ok) {
    return { ok: false, status: 400, error: `Blocked OAuth token endpoint ${tokenEndpoint}: ${urlCheck.reason}` };
  }
  const safeCheck = await assertSafeOutboundUrl(tokenEndpoint, { allowInternalTestPath: isInternalTestAgent });
  if (!safeCheck.ok) {
    return { ok: false, status: 400, error: `Blocked OAuth token endpoint ${tokenEndpoint}: ${safeCheck.reason}` };
  }

  // Confirm the configured token endpoint belongs to the registered remote agent
  // before exchanging credentials: discovery document first, agent card fallback.
  if (!isInternalTestAgent) {
    const disco = await discoverPeerTokenEndpoint(tokenEndpoint, opts.agentCardUrl ?? null);
    if (!disco.ok) {
      await audit({
        organizationId, actorUserId: userId ?? null, actorLabel, action: 'oauth.token_exchanged', resourceType: 'remote_agent', resourceId: remoteAgentId, outcome: 'error',
        summary: `OAuth authorization-server discovery for remote agent "${remoteName}" failed: ${disco.reason}`,
        correlationId, isDemo,
      });
      return { ok: false, status: 502, error: `OAuth authorization-server discovery failed for remote agent "${remoteName}": ${disco.reason}` };
    }
    const confirmed = (disco.tokenEndpoints ?? []).some((candidate) => normalizeEndpoint(candidate) === normalizeEndpoint(tokenEndpoint));
    if (!confirmed) {
      await audit({
        organizationId, actorUserId: userId ?? null, actorLabel, action: 'oauth.token_exchanged', resourceType: 'remote_agent', resourceId: remoteAgentId, outcome: 'error',
        summary: `OAuth token endpoint mismatch for remote agent "${remoteName}": discovered ${(disco.tokenEndpoints ?? []).join(', ') || 'none'}, configured ${tokenEndpoint}.`,
        correlationId, isDemo,
      });
      return { ok: false, status: 400, error: `OAuth token endpoint does not match the peer authorization-server discovery for remote agent "${remoteName}".` };
    }
  }

  const basic = Buffer.from(`${config.clientId}:${clientSecret}`, 'utf8').toString('base64');
  const body = new URLSearchParams({ grant_type: 'client_credentials' });
  const scope = opts.scope && opts.scope.trim() ? opts.scope.trim() : (config.scopes ?? []).filter(Boolean).join(' ');
  if (scope) body.set('scope', scope);
  // Resource indicator (RFC 8707) when the peer's resource is known; validated
  // against the remote agent's registered endpoint origin by the caller.
  if (opts.resource && opts.resource.trim()) body.set('resource', opts.resource.trim());

  const fetchFn: FetchLike =
    opts.fetchFn ??
    ((url: string, init?: Record<string, unknown>) =>
      safeOutboundFetch(url, { ...((init as object) ?? {}), body: init?.body == null ? undefined : String(init.body), allowInternalTestPath: isInternalTestAgent } as never) as unknown as Promise<{ status: number; ok: boolean; json(): Promise<any>; text(): Promise<string> }>);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TOKEN_FETCH_TIMEOUT_MS);
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchFn(tokenEndpoint, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        Authorization: `Basic ${basic}`,
      },
      body: body.toString(),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    const aborted = err instanceof Error && err.name === 'AbortError';
    await audit({
      organizationId,
      actorUserId: userId ?? null,
      actorLabel,
      action: 'oauth.token_exchanged',
      resourceType: 'remote_agent',
      resourceId: remoteAgentId,
      outcome: 'error',
      summary: aborted
        ? `OAuth token exchange for remote agent "${remoteName}" timed out.`
        : `OAuth token exchange for remote agent "${remoteName}" failed: ${err instanceof Error ? err.message : 'unknown error'}.`,
      correlationId,
      isDemo,
    });
    return {
      ok: false,
      status: aborted ? 504 : 502,
      error: aborted ? 'OAuth token endpoint timed out.' : 'OAuth token exchange failed.',
    };
  } finally {
    clearTimeout(timer);
  }

  if (res.status >= 300 && res.status < 400) {
    await audit({ organizationId, actorUserId: userId ?? null, actorLabel, action: 'oauth.token_exchanged', resourceType: 'remote_agent', resourceId: remoteAgentId, outcome: 'error', summary: `OAuth token endpoint redirect for remote agent "${remoteName}" is not permitted.`, correlationId, isDemo });
    return { ok: false, status: 400, error: 'OAuth token endpoint redirect is not permitted.' };
  }

  let data: any = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok) {
    const detail = data && typeof data.error === 'string' ? data.error : 'The token endpoint rejected the request.';
    await audit({ organizationId, actorUserId: userId ?? null, actorLabel, action: 'oauth.token_exchanged', resourceType: 'remote_agent', resourceId: remoteAgentId, outcome: 'error', summary: `OAuth token exchange for remote agent "${remoteName}" rejected: ${detail}.`, correlationId, isDemo });
    return { ok: false, status: res.status, error: 'OAuth token endpoint rejected the request.' };
  }

  const accessToken = typeof data.access_token === 'string' && data.access_token.length > 0 ? data.access_token : undefined;
  if (!accessToken) {
    await audit({ organizationId, actorUserId: userId ?? null, actorLabel, action: 'oauth.token_exchanged', resourceType: 'remote_agent', resourceId: remoteAgentId, outcome: 'error', summary: `OAuth token endpoint for remote agent "${remoteName}" returned no access_token.`, correlationId, isDemo });
    return { ok: false, status: 502, error: 'OAuth token endpoint returned no access token.' };
  }

  const tokenType = typeof data.token_type === 'string' && data.token_type.trim() ? data.token_type.trim() : 'Bearer';
  // token_type enforcement: only Bearer tokens are exchanged onward; anything
  // else (e.g. Basic) is refused so it can never be sent as a Bearer header.
  if (tokenType.toLowerCase() !== 'bearer') {
    await audit({
      organizationId, actorUserId: userId ?? null, actorLabel, action: 'oauth.token_exchanged', resourceType: 'remote_agent', resourceId: remoteAgentId, outcome: 'error',
      summary: `OAuth token exchange for remote agent "${remoteName}" issued unsupported token_type "${tokenType}".`,
      correlationId, isDemo,
    });
    return { ok: false, status: 502, error: 'OAuth token endpoint issued an unsupported token type.' };
  }
  const rawTtl = ttlMsFromExpiresIn(data.expires_in);
  const ttl = Math.max(rawTtl - EXPIRY_SAFETY_MS, 1000);
  const expiresAtMs = Date.now() + ttl;
  const grantedScope = typeof data.scope === 'string' && data.scope.trim() ? data.scope.trim() : (scope || null);

  await audit({
    organizationId,
    actorUserId: userId ?? null,
    actorLabel,
    action: 'oauth.token_exchanged',
    resourceType: 'remote_agent',
    resourceId: remoteAgentId,
    outcome: 'allowed',
    summary: `OAuth client-credentials token exchanged for remote agent "${remoteName}" (grant scope ${grantedScope ?? 'default'}, cache TTL ${Math.round(ttl / 1000)}s).`,
    correlationId,
    isDemo,
  });
  return { ok: true, accessToken, tokenType, expiresAtMs, scope: grantedScope, status: res.status };
}


export interface ResolveBearerOptions {
  organizationId: string;
  userId?: string | null;
  actorLabel: string;
  remoteAgentId: string;
  remoteName: string;
  isInternalTestAgent: boolean;
  config: OauthClientConfig;
  scope?: string | null;
  resource?: string | null;
  agentCardUrl?: string | null;
  correlationId?: string;
  isDemo?: boolean;
  fetchFn?: FetchLike;
  audit?: (params: OauthAuditParams) => Promise<string>;
  forceRefresh?: boolean;
}

/**
 * Tenant-scoped bearer resolution: served from the in-memory cache while fresh,
 * otherwise exchanged at the peer token endpoint and cached for its TTL.
 */
export async function resolveOauthBearer(opts: ResolveBearerOptions): Promise<OauthTokenResult> {
  const scope = opts.scope && opts.scope.trim() ? opts.scope.trim() : (opts.config.scopes ?? []).filter(Boolean).join(' ') || null;
  if (!opts.forceRefresh) {
    const cached = oauthCacheGet(opts.organizationId, opts.remoteAgentId, scope);
    if (cached) {
      return { ok: true, accessToken: cached.accessToken, tokenType: cached.tokenType, expiresAtMs: cached.expiresAtMs, scope: cached.scope };
    }
  }
  const fetched = await fetchA2aOauthToken({
    organizationId: opts.organizationId,
    userId: opts.userId,
    actorLabel: opts.actorLabel,
    remoteAgentId: opts.remoteAgentId,
    remoteName: opts.remoteName,
    isInternalTestAgent: opts.isInternalTestAgent,
    config: opts.config,
    scope,
    resource: opts.resource,
    agentCardUrl: opts.agentCardUrl,
    correlationId: opts.correlationId,
    isDemo: opts.isDemo,
    fetchFn: opts.fetchFn,
    audit: opts.audit,
  });
  if (!fetched.ok || !fetched.accessToken) return fetched;
  const entry: OauthTokenEntry = {
    accessToken: fetched.accessToken,
    tokenType: fetched.tokenType ?? 'Bearer',
    expiresAtMs: fetched.expiresAtMs ?? Date.now() + DEFAULT_TOKEN_TTL_MS,
    scope: fetched.scope ?? scope,
    fetchedAtMs: Date.now(),
  };
  oauthCachePut(opts.organizationId, opts.remoteAgentId, scope, entry);
  return { ok: true, accessToken: fetched.accessToken, tokenType: fetched.tokenType, expiresAtMs: entry.expiresAtMs, scope: entry.scope };
}
