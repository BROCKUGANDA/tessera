import type { NextFunction, Request, Response } from 'express';

/**
 * True when a request path names a static file rather than an SPA route.
 * Hashed Vite chunks live under /assets/; public files carry an extension.
 */
export function isStaticAssetPath(pathname: string): boolean {
  const [path = ''] = pathname.split(/[?#]/);
  if (!path || path === '/') return false;
  if (path === '/api' || path.startsWith('/api/')) return false;
  if (path === '/assets' || path.startsWith('/assets/')) return true;
  const lastSegment = path.slice(path.lastIndexOf('/') + 1);
  return lastSegment.includes('.');
}

/**
 * Production catch-all guard placed after express.static: a missing asset must
 * 404 instead of being answered with index.html (200 text/html). Serving HTML
 * for a missing hashed chunk produces the opaque "Failed to fetch dynamically
 * imported module" error and can teach caches that the asset URL resolves.
 */
export function missingStaticAssetMiddleware() {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    if (!isStaticAssetPath(req.path)) {
      next();
      return;
    }
    res
      .status(404)
      .set({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
      .send('Not found');
  };
}
