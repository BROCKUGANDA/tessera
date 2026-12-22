import crypto from 'node:crypto';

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

  if (options.allowInternalTestPath && rawUrl.startsWith('http://127.0.0.1:3000/api/a2a/remote-test-agent')) {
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
  if (
    options.allowInternalTestPath &&
    rawUrl.startsWith('http://127.0.0.1:3000/api/a2a/remote-test-agent')
  ) {
    return { ok: true };
  }
  const check = validateExternalUrl(rawUrl, options);
  if (!check.ok) return { ok: false, reason: check.reason };
  const host = stripIpv6Brackets(check.parsed!.hostname.toLowerCase());
  if (net.isIP(host) !== 0) {
    return ipIsBlocked(host) ? { ok: false, reason: 'Private, loopback, link-local, or reserved IP addresses are blocked.' } : { ok: true };
  }
  try {
    const records = await dns.promises.lookup(host, { all: true });
    for (const rec of records) {
      if (ipIsBlocked(rec.address)) {
        return { ok: false, reason: `Destination resolves to a blocked address (${rec.address}).` };
      }
    }
    return { ok: true };
  } catch {
    // Resolution failure: fail closed by default so an attacker-controlled
    // name can never retry past the guard; callers may opt into letting the
    // fetch attempt fail naturally.
    if (options.allowDnsFailure) return { ok: true };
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

export function computeAuditEventHash(
  prevHash: string,
  payload: {
    id: string;
    organizationId: string;
    action: string;
    resourceType: string;
    resourceId: string;
    outcome: string;
    summary: string;
    correlationId: string;
  },
): string {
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
  ]);
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function verifyAuditChain(
  events: Array<{
    id: string;
    organizationId: string;
    action: string;
    resourceType: string;
    resourceId: string;
    outcome: string;
    summary: string;
    correlationId: string;
    prevHash: string;
    eventHash: string;
  }>,
): { valid: boolean; checked: number; brokenEventId?: string } {
  let expectedPrev = 'GENESIS';
  for (const ev of events) {
    if (ev.prevHash !== expectedPrev) {
      return { valid: false, checked: events.indexOf(ev), brokenEventId: ev.id };
    }
    const recomputed = computeAuditEventHash(ev.prevHash, ev);
    if (recomputed !== ev.eventHash) {
      return { valid: false, checked: events.indexOf(ev), brokenEventId: ev.id };
    }
    expectedPrev = ev.eventHash;
  }
  return { valid: true, checked: events.length };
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
 * format (HMAC-SHA512 over `${t}.${rawBody}` with a 300s replay window) and the
 * legacy `X-Paystack-Signature` format (HMAC-SHA512 over rawBody).
 */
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
    if (Math.abs(nowSeconds - timestamp) > 300) return false;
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
  return timingSafeHexMatch(computed, signatureHeader.trim());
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
 * `Paystack-Signature` is present it is authoritative and is never downgraded to the
 * legacy header. Never verifies one header with the other scheme's secret.
 */
export function verifyPaystackWebhookRequest(
  rawBody: Buffer | string,
  headers: PaystackWebhookHeaders,
  secrets: PaystackWebhookSecrets,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): PaystackWebhookVerification {
  const raw = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  const newHeader = (headers.paystackSignature || '').trim();
  if (newHeader) {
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
