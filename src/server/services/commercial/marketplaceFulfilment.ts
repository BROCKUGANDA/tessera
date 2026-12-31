import { eq } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';
import { isMarketplaceGrantableFeatureKey } from '../../../domain/entitlements.ts';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface MarketplaceFulfilmentResult {
  fulfilled: boolean;
  entitlementId?: string;
  reason?: 'manual_fulfilment' | 'not_active' | 'invalid_feature';
}

/**
 * Deliver an entitlement-backed marketplace purchase exactly once, inside the
 * caller's settlement/manual-fulfilment transaction. A manual listing is left
 * active with fulfilment_status=unfulfilled for an operator to deliver.
 */
export async function fulfilMarketplacePurchaseInTransaction(
  tx: Tx,
  purchaseId: string,
  actorUserId?: string | null,
): Promise<MarketplaceFulfilmentResult> {
  const [purchase] = await tx.select().from(s.marketplacePurchases).where(eq(s.marketplacePurchases.id, purchaseId)).limit(1).for('update');
  if (!purchase) return { fulfilled: false, reason: 'not_active' };
  if (purchase.status === 'fulfilled' && purchase.fulfilmentStatus === 'fulfilled') {
    return { fulfilled: true, ...(purchase.entitlementId ? { entitlementId: purchase.entitlementId } : {}) };
  }
  if (purchase.status !== 'active') return { fulfilled: false, reason: 'not_active' };
  const [listing] = await tx.select().from(s.marketplaceListings).where(eq(s.marketplaceListings.id, purchase.listingId)).limit(1);
  if (!listing) return { fulfilled: false, reason: 'not_active' };
  if (listing.fulfilmentMode !== 'entitlement') return { fulfilled: false, reason: 'manual_fulfilment' };
  const featureKey = listing.fulfilmentFeatureKey || '';
  if (!isMarketplaceGrantableFeatureKey(featureKey)) return { fulfilled: false, reason: 'invalid_feature' };

  const entitlementId = `ent_mkt_${purchase.id}`;
  await tx
    .insert(s.entitlements)
    .values({
      id: entitlementId,
      organizationId: purchase.organizationId,
      featureKey,
      enabled: true,
      limitValue: null,
      source: 'admin',
      // Meet the resolver's lte(effectiveFrom, now) check even when the DB
      // session timezone and application clock differ around the insert moment.
      effectiveFrom: new Date(Date.now() - 60_000),
      createdBy: actorUserId ?? null,
      reason: `Marketplace purchase ${purchase.id} (${listing.name})`,
    })
    .onConflictDoNothing();
  const [grant] = await tx.select({ id: s.entitlements.id }).from(s.entitlements).where(eq(s.entitlements.id, entitlementId)).limit(1);
  if (!grant) return { fulfilled: false, reason: 'invalid_feature' };
  await tx
    .update(s.marketplacePurchases)
    .set({
      status: 'fulfilled',
      fulfilmentStatus: 'fulfilled',
      fulfilledAt: new Date(),
      entitlementId,
      fulfilmentReference: `entitlement:${featureKey}`,
    })
    .where(eq(s.marketplacePurchases.id, purchase.id));
  return { fulfilled: true, entitlementId };
}

/**
 * A purchase moved to refunded can no longer rely on its granted feature. The
 * entitlement is disabled and dated out; the purchase and entitlement history
 * remain intact. The caller owns the purchase status update.
 */
export async function revokeMarketplaceEntitlementInTransaction(tx: Tx, purchaseId: string): Promise<boolean> {
  const [purchase] = await tx.select().from(s.marketplacePurchases).where(eq(s.marketplacePurchases.id, purchaseId)).limit(1).for('update');
  if (!purchase?.entitlementId) return false;
  await tx
    .update(s.entitlements)
    .set({ enabled: false, effectiveTo: new Date(), reason: `Marketplace purchase ${purchase.id} refunded` })
    .where(eq(s.entitlements.id, purchase.entitlementId));
  return true;
}
