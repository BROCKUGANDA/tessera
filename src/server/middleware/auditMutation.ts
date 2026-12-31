import { appendAuditEvent } from '../services/audit.ts';

// F-12: ensure every mutating API request leaves an audit trail, even when the
// handler forgets to call appendAuditEvent explicitly. This is a backstop, not
// a replacement for rich per-route audit events.
export function auditMutationMiddleware(req: any, res: any, next: any) {
  if (!req || !res) return next();
  const method = String(req.method || '').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
  res.on('finish', () => {
    const actor = req.actor;
    if (!actor) return;
    const status = res.statusCode;
    const outcome = status >= 200 && status < 400 ? 'allowed' : status === 403 || status === 401 ? 'denied' : 'error';
    // Fire and forget; never block the response.
    appendAuditEvent({
      organizationId: actor.organizationId,
      actorUserId: actor.userId,
      actorLabel: actor.displayName,
      action: `http.${method.toLowerCase()}`,
      resourceType: 'route',
      resourceId: req.originalUrl || req.url,
      outcome,
      summary: `${method} ${req.originalUrl || req.url} -> ${status}`,
      correlationId: req.correlationId,
      isDemo: actor.isSandbox,
    }).catch(() => undefined);
  });
  next();
}
