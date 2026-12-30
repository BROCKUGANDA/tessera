import crypto from 'node:crypto';
import https from 'node:https';
import http from 'node:http';

import net from 'node:net';
import dns from 'node:dns';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  'instance-data',
  'ip6-localhost',
  'ip6-loopback',
]);

function buildIpBlockList(): net.BlockList {
  const bl = new net.BlockList();
  const v4: Array<[string, number]> = [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
    ['255.255.255.255', 32],
  ];
  const v6: Array<[string, number]> = [
    ['::', 128],
    ['::1', 128],
    ['64:ff9b::', 96],
    ['100::', 64],
    ['2001:db8::', 32],
    ['fc00::', 7],
    ['fe80::', 10],
    ['ff00::', 8],
  ];
  for (const [ip, bits] of v4) bl.addSubnet(ip, bits, 'ipv4');
  for (const [ip, bits] of v6) bl.addSubnet(ip, bits, 'ipv6');
  return bl;
}

const IP_BLOCK_LIST = buildIpBlockList();

function stripIpv6Brackets(host: string): string {
  return host.replace(/^\[(.*)\]$/, '$1');
}

/** True when the IP literal (v4 or v6, brackets stripped, IPv4-mapped unwrapped) is blocked. */
export function ipIsBlocked(ip: string): boolean {
  let candidate = ip.trim().toLowerCase();
  candidate = stripIpv6Brackets(candidate);
  const family = net.isIP(candidate);
  if (family === 4) {
    try {
      return IP_BLOCK_LIST.check(candidate, 'ipv4');
    } catch {
      return false;
    }
  }
  if (family === 6) {
    // Unwrap IPv4-mapped addresses written in dotted or hex-hextet form
    // (WHATWG URL normalises e.g. [::ffff:127.0.0.1] to [::ffff:7f00:1]).
    const mappedDotted = candidate.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mappedDotted) return ipIsBlocked(mappedDotted[1]);
    const hexMatch = candidate.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch) {
      const h1 = parseInt(hexMatch[1], 16);
      const h2 = parseInt(hexMatch[2], 16);
      const dotted = `${(h1 >> 8) & 255}.${h1 & 255}.${(h2 >> 8) & 255}.${h2 & 255}`;
      return ipIsBlocked(dotted);
    }
    const nat64 = candidate.match(/^64:ff9b::(\d+\.\d+\.\d+\.\d+)$/);
    if (nat64) return ipIsBlocked(nat64[1]);
    try {
      return IP_BLOCK_LIST.check(candidate, 'ipv6');
    } catch {
      return false;
    }
  }
  return false;
}

function hostnameStringIsBlocked(host: string): { blocked: boolean; reason?: string } {
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    return { blocked: true, reason: 'Loopback and internal hostnames are blocked.' };
  }
  if (net.isIP(host) !== 0 && ipIsBlocked(host)) {
    return { blocked: true, reason: 'Private, loopback, link-local, or reserved IP addresses are blocked.' };
  }
  return { blocked: false };
}

export interface OutboundUrlOptions {
  allowInternalTestPath?: boolean;
  allowDnsFailure?: boolean;
}

/**
 * Base URL of this server's internal A2A test agent. Configurable via
 * A2A_TEST_AGENT_BASE_URL; otherwise it follows the server's own port so a
 * spare-port boot keeps the demo remote-agent journey on the same origin
 * instead of a hardcoded :3000.
 */
export function internalTestAgentBaseUrl(): string {
  const env = (process.env['A2A_TEST_AGENT_BASE_URL'] || '').trim().replace(/\/+$/, '');
  if (env) return env;
  const port = process.env['PORT'] || '3000';
  return `http://127.0.0.1:${port}`;
}

function isInternalTestAgentUrl(rawUrl: string): boolean {
  return rawUrl.startsWith(`${internalTestAgentBaseUrl()}/api/a2a/remote-test-agent`);
}

export function validateExternalUrl(
  rawUrl: string,
  options: OutboundUrlOptions = {},
): { ok: boolean; reason?: string; parsed?: URL } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'Invalid URL format.' };
  }

  if (options.allowInternalTestPath && isInternalTestAgentUrl(rawUrl)) {
    return { ok: true, parsed };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Only HTTPS endpoints are permitted for external agent communication.' };
  }

  const host = stripIpv6Brackets(parsed.hostname.toLowerCase());
  const stringCheck = hostnameStringIsBlocked(host);
  if (stringCheck.blocked) {
    return { ok: false, reason: stringCheck.reason };
  }

  return { ok: true, parsed };
}

/**
 * Full outbound safety check used immediately before a network call:
 * hostname string rules plus DNS resolution of every A/AAAA record against
 * the private/loopback/link-local blocklist. Fail closed when resolution fails.
 */
export async function assertSafeOutboundUrl(
  rawUrl: string,
  options: OutboundUrlOptions = {},
): Promise<{ ok: boolean; reason?: string }> {
  if (options.allowInternalTestPath && isInternalTestAgentUrl(rawUrl)) {
    return { ok: true };
  }
  const check = validateExternalUrl(rawUrl, options);
  if (!check.ok) return { ok: false, reason: check.reason };
  const host = stripIpv6Brackets(check.parsed!.hostname.toLowerCase());
  if (net.isIP(host) !== 0) {
    return ipIsBlocked(host) ? { ok: false, reason: 'Private, loopback, link-local, or reserved IP addresses are blocked.' } : { ok: true };
  }
  const pinned = await resolvePinnedAddress(host);
  if (!pinned.ok) {
    // Resolution failure fails closed by default; `allowDnsFailure` exists only
    // for paths where a later fetch must fail closed on its own instead.
    if (options.allowDnsFailure) return { ok: true };
    return { ok: false, reason: pinned.reason };
  }
  return { ok: true };
}

export interface SafeFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  allowInternalTestPath?: boolean;
  allowDnsFailure?: boolean;
}

/** Minimal fetch-like response surface used by guarded outbound call sites. */
export class SafeFetchResponse {
  constructor(
    public readonly status: number,
    public readonly headers: Record<string, string | string[] | undefined>,
    private readonly bodyText: string,
  ) {}
  get ok(): boolean {
    return this.status >= 200 && this.status < 300;
  }
  async json(): Promise<any> {
    try {
      return JSON.parse(this.bodyText);
    } catch {
      return {};
    }
  }
  async text(): Promise<string> {
    return this.bodyText;
  }
}

/**
 * Outbound fetch with DNS rebinding protection: the hostname is resolved once,
 * the resolved address is pinned for the connect, and the connected socket's
 * remote address is re-checked against the pin before the request is sent.
 */
export function safeOutboundFetch(rawUrl: string, init: SafeFetchInit = {}): Promise<SafeFetchResponse> {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const fail = (err: Error) => { if (!settled) { settled = true; rejectPromise(err); } };
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      fail(new Error('Invalid URL format.')); return;
    }
    const isInternalTest = init.allowInternalTestPath && isInternalTestAgentUrl(rawUrl);
    if (!isInternalTest && parsed.protocol !== 'https:') {
      fail(new Error('Only HTTPS endpoints are permitted for external agent communication.')); return;
    }
    const hostname = stripIpv6Brackets(parsed.hostname.toLowerCase());
    const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
    const stringCheck = hostnameStringIsBlocked(hostname);
    if (!isInternalTest && stringCheck.blocked) { fail(new Error(stringCheck.reason ?? 'Hostname blocked.')); return; }
    const pathWithQuery = `${parsed.pathname || '/'}${parsed.search || ''}`;

    const doConnect = (pinnedAddress: string, family: number | undefined) => {
      const mod = parsed.protocol === 'https:' ? https : http;
      const headers: Record<string, string> = { ...(init.headers || {}) };
      if (!headers['host'] && !headers['Host']) headers['Host'] = parsed.host;
      if (!headers['connection'] && !headers['Connection']) headers['Connection'] = 'close';
      const req = mod.request(
        {
          host: pinnedAddress,
          port,
          family,
          servername: parsed.protocol === 'https:' ? hostname : undefined,
          method: init.method || 'GET',
          path: pathWithQuery,
          headers,
          rejectUnauthorized: parsed.protocol === 'https:' ? true : undefined,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const bodyText = Buffer.concat(chunks).toString('utf8');
            const hdrs: Record<string, string | string[] | undefined> = {};
            for (const [k, v] of Object.entries(res.headers)) hdrs[k.toLowerCase()] = v as string | string[] | undefined;
            settled = true;
            resolvePromise(new SafeFetchResponse(res.statusCode ?? 0, hdrs, bodyText));
          });
        },
      );
      req.on('socket', (sock) => {
        const remote = String((sock as any).remoteAddress || '');
        const unwrapped = stripIpv6Brackets(remote.replace(/^::ffff:/, ''));
        if (!isInternalTest && unwrapped && pinnedAddress && unwrapped !== pinnedAddress.replace(/^::ffff:/, '')) {
          req.destroy(new Error(`Connected address ${unwrapped} does not match pinned address ${pinnedAddress}.`));
        }
      });
      req.on('error', (err) => fail(err));
      if (init.signal) {
        init.signal.addEventListener('abort', () => req.destroy(new Error('Request aborted.')), { once: true });
      }
      if (init.body) req.write(init.body);
      req.end();
    };

    if (init.signal) {
      init.signal.addEventListener('abort', () => fail(new Error('Request aborted.')), { once: true });
    }
    if (net.isIP(hostname) !== 0) {
      if (!isInternalTest && ipIsBlocked(hostname)) { fail(new Error('Private, loopback, link-local, or reserved IP addresses are blocked.')); return; }
      doConnect(hostname, net.isIP(hostname));
      return;
    }
    resolvePinnedAddress(hostname)
      .then((pinned) => {
        if (!pinned.ok || !pinned.address) {
          fail(new Error(pinned.reason || 'Destination could not be resolved safely.'));
          return;
        }
        doConnect(pinned.address, pinned.family);
      })
      .catch((err) => fail(err instanceof Error ? err : new Error(String(err))));
  });
}

/** Resolve a hostname once and return the first address that passes the blocklist. */
export async function resolvePinnedAddress(
  host: string,
  timeoutMs = 5000,
): Promise<{ ok: boolean; reason?: string; address?: string; family?: number }> {
  try {
    let records: dns.LookupAddress[] = [];
    let lookupDone = false;
    const lookupPromise = dns.promises.lookup(host, { all: true }).then((r) => { lookupDone = true; return r; });
    const timeoutPromise = new Promise<never>((_, reject) => {
      const t = setTimeout(() => {
        if (!lookupDone) reject(new Error('Destination DNS resolution timed out.'));
      }, timeoutMs);
      t.unref?.();
    });
    records = await Promise.race([lookupPromise, timeoutPromise]).catch((err) => {
      throw err instanceof Error ? err : new Error('Destination could not be resolved safely.');
    });
    for (const rec of records) {
      if (ipIsBlocked(rec.address)) {
        return { ok: false, reason: `Destination resolves to a blocked address (${rec.address}).` };
      }
    }
    const v4 = records.find((rec) => rec.family === 4);
    const allowed = v4 ?? records[0];
    if (!allowed) return { ok: false, reason: 'Destination resolves only to blocked addresses.' };
    return { ok: true, address: allowed.address, family: allowed.family };
  } catch {
    return { ok: false, reason: 'Destination could not be resolved safely.' };
  }
}

export function signPayload(secret: string, timestamp: string, nonce: string, body: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${nonce}.${body}`)
    .digest('hex');
}

export function verifySignedPayload(
  secret: string,
  timestamp: string,
  nonce: string,
  body: string,
  signature: string,
  nowMs: number = Date.now(),
  maxSkewMs: number = 5 * 60 * 1000,
): { ok: boolean; reason?: string } {
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowMs - ts) > maxSkewMs) {
    return { ok: false, reason: 'Signed request timestamp is outside the 5-minute replay window.' };
  }
  if (!nonce || nonce.length < 8) {
    return { ok: false, reason: 'Missing or invalid replay-protection nonce.' };
  }
  const expected = signPayload(secret, timestamp, nonce, body);
  const sigBuf = Buffer.from(signature, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, reason: 'HMAC signature verification failed.' };
  }
  return { ok: true };
}

export interface AuditEventHashPayload {
  id: string;
  organizationId: string;
  action: string;
  resourceType: string;
  resourceId: string;
  outcome: string;
  summary: string;
  correlationId: string;
  actorUserId?: string | null;
  actorLabel?: string;
  createdAt?: string | Date;
  isDemo?: boolean;
}

export function computeAuditEventHash(prevHash: string, payload: AuditEventHashPayload): string {
  const canonical = JSON.stringify([
    prevHash,
    payload.id,
    payload.organizationId,
    payload.action,
    payload.resourceType,
    payload.resourceId,
    payload.outcome,
    payload.summary,
    payload.correlationId,
    payload.actorUserId ?? null,
    payload.actorLabel ?? '',
    payload.createdAt instanceof Date ? payload.createdAt.toISOString() : String(payload.createdAt ?? ''),
    payload.isDemo ?? false,
  ]);
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function verifyAuditChain(
  events: Array<AuditChainEvent>,
  expectedCount?: number,
): { valid: boolean; checked: number; brokenEventId?: string; reason?: string } {
  if (expectedCount !== undefined && events.length !== expectedCount) {
    return { valid: false, checked: events.length, reason: `Chain covers ${events.length} of ${expectedCount} expected events (tail gap or deletion).` };
  }
  let expectedPrev = 'GENESIS';
  for (let index = 0; index < events.length; index += 1) {
    const ev = events[index];
    if (ev.prevHash !== expectedPrev) {
      return { valid: false, checked: index, brokenEventId: ev.id, reason: 'Linkage break: prevHash does not match the previous event hash.' };
    }
    const recomputed = computeAuditEventHash(ev.prevHash, ev);
    if (recomputed !== ev.eventHash) {
      return { valid: false, checked: index, brokenEventId: ev.id, reason: 'Event hash does not match recomputed hash over signed fields.' };
    }
    expectedPrev = ev.eventHash;
  }
  return { valid: true, checked: events.length };
}

export interface AuditChainEvent {
  id: string;
  organizationId: string;
  action: string;
  resourceType: string;
  resourceId: string;
  outcome: string;
  summary: string;
  correlationId: string;
  actorUserId?: string | null;
  actorLabel?: string;
  createdAt?: string | Date;
  isDemo?: boolean;
  prevHash: string;
  eventHash: string;
}

export function hashSecretToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function generatePrefixedToken(prefix: string, bytes = 24): {
  raw: string;
  prefix: string;
  hash: string;
} {
  const random = crypto.randomBytes(bytes).toString('base64url');
  const raw = `${prefix}${random}`;
  return {
    raw,
    prefix: raw.slice(0, Math.min(raw.length, prefix.length + 6)),
    hash: hashSecretToken(raw),
  };
}

function timingSafeHexMatch(expectedHex: string, candidateHex: string): boolean {
  if (!/^[0-9a-f]+$/i.test(candidateHex) || candidateHex.length !== expectedHex.length) return false;
  const a = Buffer.from(candidateHex.toLowerCase(), 'utf8');
  const b = Buffer.from(expectedHex.toLowerCase(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Verify Paystack webhook signatures.
 * Supports the current timestamped `Paystack-Signature: t=...,v1=<kid>:<hex>`
 * format (HMAC-SHA512 over `${t}.${rawBody}` with a replay window tuned by
 * `PAYSTACK_WEBHOOK_SKEW_SECONDS` (default 300s)) and the legacy
 * `X-Paystack-Signature` format (HMAC-SHA512 over rawBody, replay window tuned by
 * `PAYSTACK_LEGACY_REPLAY_WINDOW_MS`, default 300s).
 */
function webhookSkewSeconds(): number {
  const raw = process.env['PAYSTACK_WEBHOOK_SKEW_SECONDS'];
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 300;
}

/** Bounded replay cache for the legacy header, which carries no timestamp. */
const legacyReplaySeen = new Map<string, number>();
const LEGACY_REPLAY_CAP = 20_000;

function legacyReplayWindowMs(): number {
  const raw = process.env['PAYSTACK_LEGACY_REPLAY_WINDOW_MS'];
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : 300_000;
}

/** True when this exact legacy signature/body pair was verified inside the replay window. */
function legacyReplayHit(rawBody: Buffer, signatureHeader: string): boolean {
  const key = crypto.createHash('sha256').update(`${signatureHeader}|`).update(rawBody).digest('hex');
  const now = Date.now();
  const windowMs = legacyReplayWindowMs();
  const seenAt = legacyReplaySeen.get(key);
  if (seenAt !== undefined && now - seenAt <= windowMs) return true;
  if (legacyReplaySeen.size >= LEGACY_REPLAY_CAP) {
    const cutoff = now - legacyReplayWindowMs();
    for (const [staleKey, staleAt] of legacyReplaySeen) {
      if (staleAt < cutoff) legacyReplaySeen.delete(staleKey);
      if (legacyReplaySeen.size < LEGACY_REPLAY_CAP) break;
    }
    while (legacyReplaySeen.size >= LEGACY_REPLAY_CAP) {
      const [firstKey] = legacyReplaySeen.keys();
      if (firstKey === undefined) break;
      legacyReplaySeen.delete(firstKey);
    }
  }
  legacyReplaySeen.set(key, now);
  return false;
}

export function clearLegacyReplayCache(): void {
  legacyReplaySeen.clear();
}

export function verifyPaystackWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  secret: string | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!secret || !signatureHeader) return false;
  const raw = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;

  const parts = signatureHeader.split(',').map((part) => part.trim()).filter(Boolean);
  const timestampPart = parts.find((part) => part.startsWith('t='));
  const v1Parts = parts.filter((part) => part.startsWith('v1='));
  if (timestampPart && v1Parts.length > 0) {
    const tValue = timestampPart.slice(2);
    if (!/^\d+$/.test(tValue)) return false;
    const timestamp = Number(tValue);
    if (Math.abs(nowSeconds - timestamp) > webhookSkewSeconds()) return false;
    const expected = crypto.createHmac('sha512', secret).update(`${tValue}.`).update(raw).digest('hex');
    for (const entry of v1Parts) {
      const value = entry.slice(3);
      const colon = value.indexOf(':');
      const candidate = colon >= 0 ? value.slice(colon + 1) : value;
      if (timingSafeHexMatch(expected, candidate)) return true;
    }
    return false;
  }

  const computed = crypto.createHmac('sha512', secret).update(raw).digest('hex');
  if (!timingSafeHexMatch(computed, signatureHeader.trim())) return false;
  // The legacy header carries no timestamp, so freshness is enforced with a
  // bounded replay cache: the same signature/body pair cannot verify twice
  // inside the replay window (`PAYSTACK_LEGACY_REPLAY_WINDOW_MS`).
  return !legacyReplayHit(raw, signatureHeader);
}

export interface PaystackWebhookHeaders {
  /** `Paystack-Signature: t=<unix>,v1=<kid>:<hex>` (signed with the `whsec_` webhook signing secret). */
  paystackSignature?: string;
  /** Deprecated `X-Paystack-Signature` (HMAC-SHA512 over the raw body with the `sk_` secret key). */
  xPaystackSignature?: string;
}

export interface PaystackWebhookSecrets {
  /** `PAYSTACK_WEBHOOK_SECRET` (`whsec_...`) used for the `Paystack-Signature` header. */
  webhookSigningSecret?: string;
  /** `PAYSTACK_SECRET_KEY` (`sk_...`) used only for the deprecated `X-Paystack-Signature` header. */
  secretKey?: string;
}

export interface PaystackWebhookVerification {
  ok: boolean;
  scheme: 'paystack-signature' | 'x-paystack-signature' | null;
  reason?: string;
}

/**
 * Scheme-correct Paystack webhook verification (Paystack docs: API Keys / Webhooks).
 * The timestamped `Paystack-Signature` header is HMAC-SHA512 over `${t}.${rawBody}`
 * keyed with the `whsec_` webhook signing secret; the deprecated `X-Paystack-Signature`
 * header is HMAC-SHA512 over `rawBody` keyed with the `sk_` secret key. When
 * `Paystack-Signature` is present (even empty) it is authoritative and is never
 * downgraded to the legacy header. Never verifies one header with the other scheme's secret.
 */
export function verifyPaystackWebhookRequest(
  rawBody: Buffer | string,
  headers: PaystackWebhookHeaders,
  secrets: PaystackWebhookSecrets,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): PaystackWebhookVerification {
  const raw = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  // Presence, not truthiness: a present-but-empty Paystack-Signature header is
  // still authoritative and must never downgrade to the legacy header.
  const newHeaderPresent = headers.paystackSignature !== undefined && headers.paystackSignature !== null;
  const newHeader = ((headers.paystackSignature as string | undefined) || '').trim();
  if (newHeaderPresent) {
    const signingSecret = (secrets.webhookSigningSecret || '').trim();
    if (!signingSecret) {
      return { ok: false, scheme: null, reason: 'PAYSTACK_WEBHOOK_SECRET is not configured to verify Paystack-Signature.' };
    }
    if (verifyPaystackWebhookSignature(raw, newHeader, signingSecret, nowSeconds)) {
      return { ok: true, scheme: 'paystack-signature' };
    }
    return { ok: false, scheme: null, reason: 'Invalid Paystack-Signature.' };
  }
  const legacyHeader = (headers.xPaystackSignature || '').trim();
  if (legacyHeader) {
    const secretKey = (secrets.secretKey || '').trim();
    if (!secretKey) {
      return { ok: false, scheme: null, reason: 'PAYSTACK_SECRET_KEY is not configured to verify X-Paystack-Signature.' };
    }
    if (verifyPaystackWebhookSignature(raw, legacyHeader, secretKey, nowSeconds)) {
      return { ok: true, scheme: 'x-paystack-signature' };
    }
    return { ok: false, scheme: null, reason: 'Invalid X-Paystack-Signature.' };
  }
  return { ok: false, scheme: null, reason: 'No Paystack signature header present.' };
}

export interface ResendWebhookHeaders {
  /** `svix-id` header (unique message id). */
  id?: string;
  /** `svix-timestamp` header (unix seconds). */
  timestamp?: string;
  /** `svix-signature` header: space-separated `v1,<base64-hmac>` entries. */
  signature?: string;
}

export interface ResendWebhookVerification {
  ok: boolean;
  reason?: string;
}

/**
 * Verify a Resend webhook request (Svix signature scheme).
 * Resend signs `${svix-id}.${svix-timestamp}.${rawBody}` with HMAC-SHA256 keyed
 * by the base64-decoded `whsec_...` webhook signing secret and sends the
 * base64 digest as `v1,<sig>` (space-separated when multiple signatures exist).
 * Rejects missing headers, malformed secrets, stale timestamps, and mismatches.
 */
export function verifyResendWebhookRequest(
  rawBody: Buffer | string,
  headers: ResendWebhookHeaders,
  secret: string | undefined,
  nowMs: number = Date.now(),
  toleranceSeconds: number = 300,
): ResendWebhookVerification {
  const trimmedSecret = (secret || '').trim();
  if (!trimmedSecret.startsWith('whsec_')) {
    return { ok: false, reason: 'RESEND_WEBHOOK_SECRET is not a whsec_ signing secret.' };
  }
  const key = Buffer.from(trimmedSecret.slice('whsec_'.length), 'base64');
  if (key.length === 0) {
    return { ok: false, reason: 'RESEND_WEBHOOK_SECRET could not be decoded.' };
  }
  const id = (headers.id || '').trim();
  const timestamp = (headers.timestamp || '').trim();
  const signatureHeader = (headers.signature || '').trim();
  if (!id || !timestamp || !signatureHeader) {
    return { ok: false, reason: 'Missing svix-id, svix-timestamp, or svix-signature header.' };
  }
  if (!/^\d+$/.test(timestamp)) {
    return { ok: false, reason: 'Invalid svix-timestamp header.' };
  }
  const tsMs = Number(timestamp) * 1000;
  if (!Number.isFinite(tsMs) || Math.abs(nowMs - tsMs) > toleranceSeconds * 1000) {
    return { ok: false, reason: 'Webhook timestamp is outside the allowed tolerance.' };
  }
  const raw = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  const expected = crypto
    .createHmac('sha256', key)
    .update(`${id}.${timestamp}.`)
    .update(raw)
    .digest('base64');
  const expectedBuf = Buffer.from(expected, 'utf8');
  for (const entry of signatureHeader.split(' ')) {
    const part = entry.trim();
    if (!part.startsWith('v1,')) continue;
    const candidate = part.slice(3).trim();
    const candidateBuf = Buffer.from(candidate, 'utf8');
    if (candidateBuf.length === expectedBuf.length && crypto.timingSafeEqual(candidateBuf, expectedBuf)) {
      return { ok: true };
    }
  }
  return { ok: false, reason: 'Invalid svix-signature.' };
}

const EXTERNAL_PARTICIPANT_GET = [
  /^\/api\/v1\/me$/,
  /^\/api\/v1\/notifications$/,
  /^\/api\/v1\/privacy(?:\/|$)/,
  /^\/api\/v1\/introductions$/,
  /^\/api\/v1\/introductions\/[^/]+$/,
];
const EXTERNAL_PARTICIPANT_WRITE = [
  /^\/api\/v1\/privacy(?:\/|$)/,
  /^\/api\/v1\/auth\/logout$/,
  /^\/api\/v1\/introductions\/[^/]+\/(?:approve|decline|withdraw|cancel|block|fail|contact-share|messages|schedule|feedback|brief)$/,
];

/**
 * R3-F-06: an external_participant (guest) may only read their own proposal
 * surface and privacy data, and may only act on a proposal they participate in.
 * Route-level participant checks still enforce ownership; this gate prevents the
 * guest role from reaching org-wide CRM/network/export/workspace surfaces at all.
 */
export function externalParticipantAllowed(method: string, rawPath: string): boolean {
  const verb = String(method || '').toUpperCase();
  const path = String(rawPath || '').split('?')[0].replace(/\/+$/, '') || '/';
  if (verb === 'GET' || verb === 'HEAD' || verb === 'OPTIONS') {
    return EXTERNAL_PARTICIPANT_GET.some((pattern) => pattern.test(path));
  }
  if (verb === 'POST' || verb === 'PATCH' || verb === 'PUT' || verb === 'DELETE') {
    return EXTERNAL_PARTICIPANT_WRITE.some((pattern) => pattern.test(path));
  }
  return false;
}
