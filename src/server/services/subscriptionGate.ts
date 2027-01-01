import type { NextFunction, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db, bypassScope } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import type { AuthedRequest } from '../middleware/auth.ts';
import {
  subscriptionAllowsWrites,
  subscriptionKeepsAccess,
  upgradeRequiredMessage,
  type SubscriptionRowLike,
} from '../../domain/subscriptionAccess.ts';

export async function tenantSubscriptionRow(organizationId: string | null | undefined): Promise<SubscriptionRowLike | null> {
  if (!organizationId) return null;
  const [row] = await bypassScope(() =>
    db.select().from(s.subscriptions).where(eq(s.subscriptions.organizationId, organizationId)).limit(1),
  );
  return (row as SubscriptionRowLike) ?? null;
}

const EXEMPT_PREFIXES = [
  '/api/health',
  '/api/public',
  '/api/webhooks',
  '/api/v1/me',
  '/api/v1/billing',
  '/api/v1/platform',
  '/api/v1/privacy',
  '/api/v1/auth/',
];

/** Method-agnostic exemptions that apply regardless of HTTP verb. */
const EXEMPT_ROUTES = ['/api/v1/org/support'];

function isExempt(url: string, method: string): boolean {
  const p = url.split('?')[0];
  if (EXEMPT_PREFIXES.some((pre) => p === pre || p.startsWith(pre.endsWith('/') ? pre : `${pre}/`))) return true;
  if (EXEMPT_ROUTES.some((route) => p === route || p.startsWith(`${route}/`))) return true;
  // Read-only org reads stay reachable for an expired tenant so the upgrade
  // funnel (/org/billing workspace page, checkout) can render instead of a
  // permanent skeleton; writes stay gated.
  const readOnly = method === 'GET' || method === 'HEAD';
  if (readOnly && p.startsWith('/api/v1/org')) return true;
  return false;
}

/**
 * Subscription gate: authenticated app routes need a subscription state that
 * keeps access right now (paid active, past_due inside its retry window,
 * non-renewing paid period, or trialing). An expired trial remains usable on
 * Free entitlements; cancelled subscriptions and failed renewals beyond grace
 * are blocked until the tenant holds an active subscription again. A paused
 * subscription retains read/export access: safe (GET/HEAD/OPTIONS) requests
 * pass while mutations receive 403 SUBSCRIPTION_PAUSED. Sandbox previews and
 * platform operations are exempt; /me, billing/checkout, webhooks, public and
 * health stay reachable so a locked-out tenant can still upgrade. Read-only
 * /api/v1/org reads and the support route (/api/v1/org/support, available to
 * every workspace member) remain reachable while locked out.
 */
export function subscriptionAccessGate(req: AuthedRequest, res: Response, next: NextFunction): void {
  const actor = req.actor;
  if (!actor) {
    next();
    return;
  }
  if (actor.isSandbox || actor.platformRole === 'platform_admin') {
    next();
    return;
  }
  const url = req.originalUrl || req.path || '';
  if (isExempt(url, req.method || 'GET')) {
    next();
    return;
  }
  void (async () => {
    try {
      const sub = await tenantSubscriptionRow(actor.organizationId);
      const method = (req.method || 'GET').toUpperCase();
      const isReadOnlyRequest = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
      if (subscriptionAllowsWrites(sub)) {
        next();
        return;
      }
      if (subscriptionKeepsAccess(sub)) {
        // `keepsAccess && !allowsWrites` is the paused/retained state. The domain
        // contract keeps read/export access for such workspaces, so safe methods
        // pass and only mutations are refused. Without this, paused tenants saw
        // every main screen 403 while /me reported no upgrade wall.
        if (isReadOnlyRequest) {
          next();
          return;
        }
        res.status(403).json({
          error: upgradeRequiredMessage(sub),
          code: 'SUBSCRIPTION_PAUSED',
        });
        return;
      }
      const message = upgradeRequiredMessage(sub);
      res.status(403).json({ error: message, code: 'UPGRADE_REQUIRED' });
    } catch {
      // Fail closed: an unverifiable subscription state must never bypass the gate.
      res.status(503).json({
        error: 'Unable to verify subscription state right now. Please retry shortly.',
        code: 'SUBSCRIPTION_CHECK_FAILED',
      });
    }
  })();
}
