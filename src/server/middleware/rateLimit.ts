import type { Request, Response, NextFunction } from 'express';

interface Bucket {
  tokens: number;
  lastRefill: number;
}

const MAX_BUCKETS_PER_LIMITER = 20_000;
const BUCKET_PRUNE_INTERVAL_MS = 1_000;

export function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if ((req.path || req.originalUrl || '').startsWith('/api')) {
    res.setHeader('Cache-Control', 'no-store');
  }
  // Intentionally omit X-Frame-Options so AI Studio preview iframe embeds cleanly;
  // CSP frame-ancestors keeps the same embed working while closing clickjacking.
  if (process.env['NODE_ENV'] === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: https:",
        "font-src 'self'",
        "connect-src 'self' https://api.workos.com https://*.googleapis.com https://*.firebaseio.com wss:",
        "frame-ancestors 'self' https://aistudio.google.com",
        "base-uri 'self'",
        "form-action 'self'",
        "object-src 'none'",
      ].join('; '),
    );
  }
  next();
}

export function rateLimit(options: { capacity?: number; refillPerSecond?: number } = {}) {
  const capacity = options.capacity ?? 120;
  const refillPerSecond = options.refillPerSecond ?? 3;
  const buckets = new Map<string, Bucket>();
  let lastBucketPruneAt: number | undefined;

  return (req: Request, res: Response, next: NextFunction): void => {
    // Trust Express' proxy-aware req.ip (respects trust proxy) instead of the
    // raw X-Forwarded-For header, which clients can spoof to rotate buckets.
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    // Keep requests under a mount prefix in one bucket; req.path and route
    // patterns vary per request and would let callers evade the limit.
    const key = JSON.stringify([ip, req.baseUrl || '/']);
    const now = Date.now();
    let bucket = buckets.get(key);

    if (!bucket && buckets.size >= MAX_BUCKETS_PER_LIMITER) {
      // Reclaim only budgets that have naturally refilled. Never evict an
      // active bucket, since doing so would grant that client fresh tokens.
      if (lastBucketPruneAt === undefined || now - lastBucketPruneAt >= BUCKET_PRUNE_INTERVAL_MS) {
        lastBucketPruneAt = now;
        for (const [bucketKey, candidate] of buckets) {
          const elapsedSec = Math.max(0, now - candidate.lastRefill) / 1000;
          if (candidate.tokens + elapsedSec * refillPerSecond >= capacity) {
            buckets.delete(bucketKey);
          }
        }
      }

      if (buckets.size >= MAX_BUCKETS_PER_LIMITER) {
        res.setHeader('Retry-After', String(Math.max(1, Math.ceil(1 / Math.max(refillPerSecond, 0.01)))));
        res.setHeader('X-RateLimit-Limit', String(capacity));
        res.setHeader('X-RateLimit-Remaining', '0');
        res.status(429).json({ error: 'Rate limit exceeded. Please pause briefly and try again.' });
        return;
      }
    }

    bucket ??= { tokens: capacity, lastRefill: now };
    const elapsedSec = (now - bucket.lastRefill) / 1000;
    bucket.tokens = Math.min(capacity, bucket.tokens + elapsedSec * refillPerSecond);
    bucket.lastRefill = now;

    if (bucket.tokens < 1) {
      buckets.set(key, bucket);
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(1 / Math.max(refillPerSecond, 0.01)))));
      res.setHeader('X-RateLimit-Limit', String(capacity));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.status(429).json({ error: 'Rate limit exceeded. Please pause briefly and try again.' });
      return;
    }

    bucket.tokens -= 1;
    buckets.set(key, bucket);
    next();
  };
}
