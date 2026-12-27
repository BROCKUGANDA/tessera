import type { Request, Response, NextFunction } from 'express';

/**
 * In-memory rate limiter limits (documented; no shared store today):
 * - Buckets are per-process. Replicas behind a load balancer each enforce their
 *   own budget, so N replicas multiply the effective limit by N, and every
 *   restart resets all buckets (fail-open window after crash/restart).
 * - A REDIS_URL shared store is deliberately NOT implemented: it would require
 *   a new npm dependency plus a fail-closed alert path on Redis errors, so the
 *   in-memory limits above apply and there is no Redis error to fail closed on.
 * - Map exhaustion never 429s unrelated clients: bucketless clients share one
 *   global admission bucket, and stale buckets are pruned aggressively
 *   (expired-idle, fully refilled, then LRU past a grace window).
 */

interface Bucket {
  tokens: number;
  lastRefill: number;
  lastUsed: number;
}

const MAX_BUCKETS_PER_LIMITER = 20_000;
const BUCKET_PRUNE_INTERVAL_MS = 1_000;
const BUCKET_IDLE_EXPIRY_MS = 60_000;
const BUCKET_LRU_GRACE_MS = 30_000;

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
          "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
          "font-src 'self' https://fonts.gstatic.com data:",
          "img-src 'self' data: https:",
          "connect-src 'self'",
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
          "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
          "font-src 'self' https://fonts.gstatic.com data:",
          "img-src 'self' data: https:",
          "connect-src 'self' ws: wss: https://fonts.googleapis.com https://fonts.gstatic.com",
          "frame-ancestors 'self'",
          "base-uri 'self'",
          "form-action 'self'",
          "object-src 'none'",
        ].join('; '),
  );
  if (isProd) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  if ((req.path || req.originalUrl || '').startsWith('/api')) {
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
}

export function rateLimit(options: { capacity?: number; refillPerSecond?: number } = {}) {
  const capacity = options.capacity ?? 120;
  const refillPerSecond = options.refillPerSecond ?? 3;
  const buckets = new Map<string, Bucket>();
  // One shared admission bucket for bucketless clients while the map is full
  // (global admission); per-IP budgets stay per-IP whenever a bucket exists.
  let admission: Bucket | undefined;
  let lastBucketPruneAt: number | undefined;

  const refillBucket = (bucket: Bucket, now: number): void => {
    const elapsedSec = (now - bucket.lastRefill) / 1000;
    bucket.tokens = Math.min(capacity, bucket.tokens + elapsedSec * refillPerSecond);
    bucket.lastRefill = now;
  };

  const touchBucket = (key: string, bucket: Bucket, now: number): void => {
    bucket.lastUsed = now;
    buckets.delete(key);
    buckets.set(key, bucket);
  };

  const deny = (res: Response): void => {
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil(1 / Math.max(refillPerSecond, 0.01)))));
    res.setHeader('X-RateLimit-Limit', String(capacity));
    res.setHeader('X-RateLimit-Remaining', '0');
    res.status(429).json({ error: 'Rate limit exceeded. Please pause briefly and try again.' });
  };

  // Aggressive prune: expired-idle buckets, fully refilled buckets, then LRU
  // stale buckets past the grace window. Only map exhaustion triggers it, and
  // active budgets (used within the grace window) are never evicted.
  const prune = (now: number): void => {
    lastBucketPruneAt = now;
    for (const [bucketKey, candidate] of buckets) {
      const idleMs = now - candidate.lastUsed;
      const elapsedSec = Math.max(0, now - candidate.lastRefill) / 1000;
      const fullyRefilled = candidate.tokens + elapsedSec * refillPerSecond >= capacity;
      if (idleMs > BUCKET_IDLE_EXPIRY_MS || fullyRefilled) buckets.delete(bucketKey);
    }
    if (buckets.size < MAX_BUCKETS_PER_LIMITER) return;
    for (const [bucketKey, candidate] of buckets) {
      if (buckets.size < MAX_BUCKETS_PER_LIMITER) break;
      if (now - candidate.lastUsed > BUCKET_LRU_GRACE_MS) buckets.delete(bucketKey);
    }
  };

  return (req: Request, res: Response, next: NextFunction): void => {
    // req.ip is proxy-aware only when TRUST_PROXY is set (default off), so without
    // a trusted proxy the direct peer address is used and X-Forwarded-For spoofing
    // cannot rotate buckets.
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    // Keep requests under a mount prefix in one bucket; req.path and route
    // patterns vary per request and would let callers evade the limit.
    const key = JSON.stringify([ip, req.baseUrl || '/']);
    const now = Date.now();
    let bucket = buckets.get(key);

    if (!bucket && buckets.size >= MAX_BUCKETS_PER_LIMITER) {
      if (lastBucketPruneAt === undefined || now - lastBucketPruneAt >= BUCKET_PRUNE_INTERVAL_MS) {
        prune(now);
      }

      if (buckets.size >= MAX_BUCKETS_PER_LIMITER) {
        // Map still full of active budgets: never 429 an unrelated client for map
        // exhaustion alone. Bucketless clients share one global admission bucket
        // (aggregate admission cap) until stale buckets free room again.
        admission ??= { tokens: capacity, lastRefill: now, lastUsed: now };
        refillBucket(admission, now);
        if (admission.tokens < 1) {
          deny(res);
          return;
        }
        admission.tokens -= 1;
        admission.lastUsed = now;
        next();
        return;
      }
    }

    bucket ??= { tokens: capacity, lastRefill: now, lastUsed: now };
    refillBucket(bucket, now);

    if (bucket.tokens < 1) {
      touchBucket(key, bucket, now);
      deny(res);
      return;
    }

    bucket.tokens -= 1;
    touchBucket(key, bucket, now);
    next();
  };
}
