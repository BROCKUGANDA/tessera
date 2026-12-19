import crypto from 'node:crypto';

const PRIVATE_IPV4_PATTERNS = [
  /^127\./,
  /^10\./,
  /^0\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^192\.168\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  'ip6-localhost',
  'ip6-loopback',
]);

export function validateExternalUrl(
  rawUrl: string,
  options: { allowInternalTestPath?: boolean } = {},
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

  const host = parsed.hostname.toLowerCase();
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    return { ok: false, reason: 'Loopback and internal hostnames are blocked.' };
  }

  if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) {
    return { ok: false, reason: 'Private or link-local IPv6 addresses are blocked.' };
  }

  if (PRIVATE_IPV4_PATTERNS.some((re) => re.test(host))) {
    return { ok: false, reason: 'Private, loopback, or link-local IPv4 addresses are blocked.' };
  }

  return { ok: true, parsed };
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

export function verifyPaystackWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  secret: string | undefined,
): boolean {
  if (!secret || !signatureHeader) return false;
  const computed = crypto.createHmac('sha512', secret).update(rawBody).digest('hex');
  const a = Buffer.from(signatureHeader.trim().toLowerCase(), 'utf8');
  const b = Buffer.from(computed.toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
