import crypto from 'node:crypto';
import net from 'node:net';
import type { Request, Response, NextFunction } from 'express';
import { getTenantContext, pool } from '../../db/index.ts';

/**
 * Rate-limit token buckets.
 * - Production uses the PostgreSQL shared store (CR-012) so replicas enforce one
 *   budget and a restart does not reset every client's window.
 * - Unit tests and local dev may use the in-memory store; tests inject it.
 * - If the shared store fails, the middleware fails closed with 503 instead of
 *   silently multiplying the budget through per-process fallback buckets.
 */

interface Bucket {
  tokens: number;
  lastRefill: number;
  lastUsed: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
}

export interface RateLimitStore {
  consume(
    bucketKey: string,
    opts: { capacity: number; refillPerSecond: number },
  ): Promise<RateLimitDecision>;
}

export interface RateLimitOptions {
  name?: string;
  capacity?: number;
  refillPerSecond?: number;
  /** Append the authenticated actor's organization to the bucket key (per-tenant+per-IP). */
  tenantKey?: boolean;
}

/**
 * Rate-limit bucket keys must never key on client-controlled header strings:
 * `req.ip` follows Express `trust proxy` hop math and returns raw
 * `X-Forwarded-For` tokens without validation, so a spoofed header rotates or
 * impersonates buckets. The peer IP is resolved once per request from the
 * front-proxy header the deployment controls (`CF-Connecting-IP` behind
 * Cloudflare), validated as a real IP, falling back to the direct socket peer;
 * `X-Forwarded-For` is never used.
 */
const PEER_IP_CACHE = new WeakMap<Request, string>();

function isValidRealIp(value: string): boolean {
  return net.isIP(value.trim()) !== 0;
}

function expandIpv6Groups(input: string): string[] | null {
  let ip = input.trim().toLowerCase();
  const dottedTail = /^(.*:)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(ip);
  if (dottedTail) {
    const octets = dottedTail[2]!.split('.').map((octet) => Number(octet));
    if (octets.some((octet) => Number.isNaN(octet) || octet > 255)) return null;
    const high = ((octets[0]! << 8) | octets[1]!).toString(16).padStart(4, '0');
    const low = ((octets[2]! << 8) | octets[3]!).toString(16).padStart(4, '0');
    ip = `${dottedTail[1]}${high}:${low}`;
  }
  let head: string[];
  let tail: string[];
  if (ip.includes('::')) {
    const parts = ip.split('::');
    if (parts.length > 2) return null;
    head = parts[0] ? parts[0].split(':') : [];
    tail = parts[1] ? parts[1].split(':') : [];
  } else {
    head = ip.split(':');
    tail = [];
  }
  if (head.length + tail.length > 8) return null;
  const missing = 8 - head.length - tail.length;
  const groups = [
    ...head.map((group) => group.padStart(4, '0')),
    ...Array<string>(missing).fill('0000'),
    ...tail.map((group) => group.padStart(4, '0')),
  ];
  if (groups.some((group) => !/^[0-9a-f]{4}$/.test(group))) return null;
  return groups;
}

/**
 * Canonical bucket-key IP: IPv4 as-is, IPv4-mapped IPv6 unwrapped to IPv4, and
 * native IPv6 masked to its /64 so privacy-address rotation cannot mint fresh
 * buckets per interface address.
 */
export function normalizeIpForKey(raw: string): string {
  const value = raw.trim().split('%')[0] || '';
  if (!value) return 'unknown';
  if (net.isIP(value) === 4) return value.toLowerCase();
  if (net.isIP(value) !== 6) return value.toLowerCase();
  const groups = expandIpv6Groups(value);
  if (!groups) return value.toLowerCase();
  const allZeroHead = groups.slice(0, 5).every((group) => group === '0000');
  if (allZeroHead && groups[5] === 'ffff') {
    const high = Number.parseInt(groups[6]!, 16);
    const low = Number.parseInt(groups[7]!, 16);
    if (!Number.isNaN(high) && !Number.isNaN(low)) {
      return `${(high >> 8) & 255}.${high & 255}.${(low >> 8) & 255}.${low & 255}`;
    }
  }
  const masked = groups.map((group, index) => (index < 4 ? group : '0000'));
  return masked.join(':').toLowerCase();
}

/** The deployment-controlled client IP for rate-limit keys, resolved once per request. */
export function peerIpOf(req: Request): string {
  const cached = PEER_IP_CACHE.get(req);
  if (cached) return cached;
  const headers = req.headers || {};
  const header = headers['cf-connecting-ip'];
  const rawHeader = Array.isArray(header) ? header[0] : header;
  let ip = 'unknown';
  if (typeof rawHeader === 'string' && isValidRealIp(rawHeader)) {
    ip = normalizeIpForKey(rawHeader);
  } else {
    const socketAddr =
      (req.socket && req.socket.remoteAddress) ||
      ((req as { connection?: { remoteAddress?: string } }).connection?.remoteAddress) ||
      '';
    const socketIp = String(socketAddr || '').trim();
    if (isValidRealIp(socketIp)) ip = normalizeIpForKey(socketIp);
  }
  PEER_IP_CACHE.set(req, ip);
  return ip;
}

const MAX_BUCKETS_PER_LIMITER = 20_000;
const BUCKET_PRUNE_INTERVAL_MS = 1_000;
const BUCKET_IDLE_EXPIRY_MS = 60_000;
const BUCKET_LRU_GRACE_MS = 30_000;

export function createMemoryRateLimitStore(): RateLimitStore {
  const buckets = new Map<string, Bucket>();
  // One shared admission bucket for bucketless clients while the map is full
  // (global admission); per-IP budgets stay per-IP whenever a bucket exists.
  let admission: Bucket | undefined;
  let lastBucketPruneAt: number | undefined;

  return {
    async consume(bucketKey, { capacity, refillPerSecond }) {
      const now = Date.now();

      const refillBucket = (bucket: Bucket): void => {
        const elapsedSec = (now - bucket.lastRefill) / 1000;
        bucket.tokens = Math.min(capacity, bucket.tokens + elapsedSec * refillPerSecond);
        bucket.lastRefill = now;
      };

      const touchBucket = (key: string, bucket: Bucket): void => {
        bucket.lastUsed = now;
        buckets.delete(key);
        buckets.set(key, bucket);
      };

      const deny = (availableTokens: number): RateLimitDecision => {
        const deficit = Math.max(0, 1 - availableTokens) / Math.max(refillPerSecond, 0.000001);
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil(deficit)),
          remaining: 0,
        };
      };

      // Aggressive prune: expired-idle buckets, fully refilled buckets, then LRU
      // stale buckets past the grace window. Only map exhaustion triggers it, and
      // active budgets (used within the grace window) are never evicted.
      const prune = (): void => {
        lastBucketPruneAt = now;
        for (const [bucketKey, candidate] of buckets) {
          const idleMs = now - candidate.lastUsed;
          const elapsedSec = Math.max(0, now - candidate.lastRefill) / 1000;
          const fullyRefilled = candidate.tokens + elapsedSec * refillPerSecond >= capacity;
          if (idleMs > BUCKET_IDLE_EXPIRY_MS || fullyRefilled) buckets.delete(bucketKey);
        }
        if (buckets.size < MAX_BUCKETS_PER_LIMITER) return;
        for (const [candidateKey, candidate] of buckets) {
          if (buckets.size < MAX_BUCKETS_PER_LIMITER) break;
          if (now - candidate.lastUsed > BUCKET_LRU_GRACE_MS) buckets.delete(candidateKey);
        }
      };

      let bucket = buckets.get(bucketKey);
      if (!bucket && buckets.size >= MAX_BUCKETS_PER_LIMITER) {
        if (lastBucketPruneAt === undefined || now - lastBucketPruneAt >= BUCKET_PRUNE_INTERVAL_MS) {
          prune();
        }
        if (buckets.size >= MAX_BUCKETS_PER_LIMITER) {
          // Map still full of active budgets: never 429 an unrelated client for map
          // exhaustion alone. Bucketless clients share one global admission bucket.
          admission ??= { tokens: capacity, lastRefill: now, lastUsed: now };
          refillBucket(admission);
          if (admission.tokens < 1) return deny(admission.tokens);
          admission.tokens -= 1;
          admission.lastUsed = now;
          return { allowed: true, retryAfterSeconds: 0, remaining: Math.floor(admission.tokens) };
        }
      }

      bucket ??= { tokens: capacity, lastRefill: now, lastUsed: now };
      refillBucket(bucket);
      if (bucket.tokens < 1) {
        touchBucket(bucketKey, bucket);
        return deny(bucket.tokens);
      }
      bucket.tokens -= 1;
      touchBucket(bucketKey, bucket);
      return { allowed: true, retryAfterSeconds: 0, remaining: Math.floor(bucket.tokens) };
    },
  };
}

export function createPostgresRateLimitStore(): RateLimitStore {
  return {
    async consume(bucketKey, opts) {
      const keyHash = crypto.createHash('sha256').update(bucketKey).digest('hex');
      const ttlSeconds = Math.max(
        60,
        Math.ceil(opts.capacity / Math.max(opts.refillPerSecond, 0.0001)) + 300,
      );
      // Reuse the request's already-checked-out tenant client when present.
      // Opening a second pool connection for the limiter while the request
      // holds one is what used to deadlock the pool at full API concurrency.
      const runner = getTenantContext()?.client ?? pool;
      const result = await runner.query<{
        allowed: boolean;
        retry_after_seconds: string | number;
        remaining: number;
      }>(
        'SELECT allowed, retry_after_seconds, remaining FROM consume_rate_limit_bucket($1, $2, $3, $4)',
        [keyHash, opts.capacity, opts.refillPerSecond, ttlSeconds],
      );
      const row = result.rows[0];
      return {
        allowed: Boolean(row?.allowed),
        retryAfterSeconds: Number(row?.retry_after_seconds ?? 1),
        remaining: Number(row?.remaining ?? 0),
      };
    },
  };
}

export function getDefaultRateLimitStore(): RateLimitStore {
  if (process.env['RATE_LIMIT_STORE'] === 'postgres' || process.env['NODE_ENV'] === 'production') {
    return createPostgresRateLimitStore();
  }
  return createMemoryRateLimitStore();
}

export function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  const isProd = process.env['NODE_ENV'] === 'production';
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), accelerometer=(), gyroscope=(), magnetometer=()');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('X-Download-Options', 'noopen');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Origin-Agent-Cluster', '?1');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    isProd
      ? [
          "default-src 'self'",
          "script-src 'self'",
          "style-src 'self' 'unsafe-inline'",
          "font-src 'self' data:",
          "img-src 'self' data: https:",
          "connect-src 'self' https://kv.better-auth.com",
          "manifest-src 'self'",
          "worker-src 'self' blob:",
          "frame-src 'self'",
          "frame-ancestors 'self'",
          "base-uri 'self'",
          "form-action 'self'",
          "object-src 'none'",
          'upgrade-insecure-requests',
        ].join('; ')
      : [
          "default-src 'self'",
          "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
          "style-src 'self' 'unsafe-inline'",
          "font-src 'self' data:",
          "img-src 'self' data: https:",
          "connect-src 'self' ws: wss: https://kv.better-auth.com",
          "frame-ancestors 'self'",
          "base-uri 'self'",
          "form-action 'self'",
          "object-src 'none'",
        ].join('; '),
  );
  if (isProd) {
    // HSTS-preload-eligible: two-year max-age, all subdomains, preload token.
    // Actual inclusion in browser preload lists requires submitting the domain
    // at hstspreload.org after confirming every subdomain is HTTPS-only.
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  }
  if ((req.path || req.originalUrl || '').startsWith('/api')) {
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
}

export function rateLimit(
  options: RateLimitOptions = {},
  store: RateLimitStore = getDefaultRateLimitStore(),
) {
  const capacity = options.capacity ?? 60;
  const refillPerSecond = options.refillPerSecond ?? 1;

  const deny = (res: Response, decision: RateLimitDecision): void => {
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil(decision.retryAfterSeconds))));
    res.setHeader('X-RateLimit-Limit', String(capacity));
    res.setHeader('X-RateLimit-Remaining', '0');
    res.status(429).json({ error: 'Rate limit exceeded. Please pause briefly and try again.' });
  };

  return (req: Request, res: Response, next: NextFunction): void => {
    // Bucket keys key on the validated peer IP (CF-Connecting-IP when present and
    // a real IP, else the direct socket peer), never on req.ip / X-Forwarded-For:
    // with TRUST_PROXY set those are client-controlled and rotate buckets.
    const ip = peerIpOf(req);
    // Explicit names isolate policies sharing a mount. Without a name, mount +
    // policy shape is stable across requests (route paths vary and must not
    // create a fresh bucket per request).
    const namespace =
      options.name || `${req.baseUrl || '/'}|${capacity}:${refillPerSecond}`;
    const actor = (req as { actor?: { organizationId?: string | null } | null }).actor;
    const tenantSuffix =
      options.tenantKey && actor?.organizationId ? `\0org_${actor.organizationId}` : '';
    const bucketKey = `${namespace}\0${ip}${tenantSuffix}`;

    void store
      .consume(bucketKey, { capacity, refillPerSecond })
      .then((decision) => {
        res.setHeader('X-RateLimit-Limit', String(capacity));
        res.setHeader('X-RateLimit-Remaining', String(Math.max(0, decision.remaining)));
        if (decision.allowed) {
          next();
          return;
        }
        deny(res, decision);
      })
      .catch((err) => {
        console.error(
          `Rate limit store failed [${namespace}]:`,
          err instanceof Error ? err.message : err,
        );
        if (!res.headersSent) {
          res.setHeader('Retry-After', '1');
          res.status(503).json({ error: 'Service temporarily unavailable.' });
        }
      });
  };
}
