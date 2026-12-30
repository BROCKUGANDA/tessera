import type { NextFunction, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db, bypassScope } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import type { AuthedRequest } from '../middleware/auth.ts';
import {
  subscriptionKeepsAccess,
  trialExpired,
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
  '/auth/',
];

function isExempt(url: string): boolean {
  const p = url.split('?')[0];
  return EXEMPT_PREFIXES.some((pre) => p === pre || p.startsWith(pre.endsWith('/') ? pre : `${pre}/`));
}

/**
 * UPGRADE-OR-LOSE-ACCESS gate: every authenticated app route needs a
 * subscription that keeps access right now (paid active, past_due inside its
 * retry window, non-renewing paid period, or an active trial inside its
 * window). Expired trials, cancelled and failed renewals beyond grace are
 * blocked entirely - no free fallback read-only access - until the tenant
 * holds an active subscription again. Sandbox previews and platform operations
 * are exempt; /me (shell banner) plus billing/checkout, webhooks, public and
 * health stay reachable so an expired tenant can still upgrade.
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
  if (isExempt(url)) {
    next();
    return;
  }
  void (async () => {
    try {
      const sub = await tenantSubscriptionRow(actor.organizationId);
      if (subscriptionKeepsAccess(sub)) {
        next();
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
