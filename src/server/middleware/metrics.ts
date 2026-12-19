import type { NextFunction, Request, Response } from 'express';

/**
 * Ephemeral in-memory HTTP request counter keyed by route pattern + method.
 * Restarted with the process (never persisted), bounded label set: matched
 * Express routes contribute their route pattern; unmatched requests collapse
 * into a single `unmatched` label so arbitrary paths cannot grow the map.
 */

export interface RequestCounter {
  route: string;
  method: string;
  count: number;
}

const counters = new Map<string, RequestCounter>();
const METRICS_PATH = '/api/v1/platform/metrics';
const UNMATCHED_ROUTE = 'unmatched';

function keyOf(route: string, method: string): string {
  return `${route}|${method.toUpperCase()}`;
}

function labelOf(req: Request): { route: string; method: string } {
  const routePattern = req.route ? `${req.baseUrl || ''}${req.route.path}` : null;
  if (!routePattern) return { route: UNMATCHED_ROUTE, method: req.method };
  return { route: routePattern, method: req.method };
}

export function requestMetrics() {
  return (req: Request, res: Response, next: NextFunction): void => {
    const record = (): void => {
      const locals = res.locals as { metricsCounted?: boolean };
      if (locals.metricsCounted) return;
      locals.metricsCounted = true;
      // req.path is mount-relative once routing descends into a mounted router
      // (e.g. "/platform/metrics" inside the /api/v1 mount), so the scrape check
      // must use the full original URL or the scrape would count itself.
      const full = req.originalUrl || req.path || '';
      const pathOnly = full.split('?')[0];
      if (pathOnly.startsWith(METRICS_PATH)) return; // never count the scrape itself
      const { route, method } = labelOf(req);
      const k = keyOf(route, method);
      const row = counters.get(k);
      if (row) {
        row.count += 1;
      } else {
        counters.set(k, { route, method: method.toUpperCase(), count: 1 });
      }
    };
    res.once('finish', record);
    res.once('close', record);
    next();
  };
}

/** Snapshot of every counted route, sorted by route then method. */
export function requestCounters(): RequestCounter[] {
  return Array.from(counters.values()).sort((a, b) =>
    a.route === b.route ? a.method.localeCompare(b.method) : a.route.localeCompare(b.route),
  );
}
