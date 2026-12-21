import type { Request, Response, NextFunction } from 'express';

interface Bucket {
  tokens: number;
  lastRefill: number;
}

const buckets = new Map<string, Bucket>();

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

  return (req: Request, res: Response, next: NextFunction): void => {
    // Trust Express' proxy-aware req.ip (respects trust proxy) instead of the
    // raw X-Forwarded-For header, which clients can spoof to rotate buckets.
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    // Scope buckets to the matched route (when mounted on a route) or the
    // mount prefix (when mounted with app.use). Using only req.baseUrl made
    // every /api/v1 limiter (global API, auth, MFA) share one bucket.
    const scope = req.route?.path
      ? `${req.baseUrl}${String(req.route.path)}`
      : req.baseUrl || req.path || '/';
    const key = `${ip}:${req.method}:${scope}`;
    const now = Date.now();
    const bucket = buckets.get(key) ?? { tokens: capacity, lastRefill: now };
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

    // Prune idle buckets instead of clearing the whole map (a global clear
    // would hand every throttled client a fresh budget during high traffic).
    if (buckets.size > 5000) {
      const idleCutoff = now - 10 * 60_000;
      for (const [bucketKey, b] of buckets) {
        if (b.lastRefill < idleCutoff) buckets.delete(bucketKey);
      }
      while (buckets.size > 20000) {
        const oldest = buckets.keys().next().value;
        if (oldest === undefined) break;
        buckets.delete(oldest);
      }
    }
    next();
  };
}
