import { and, asc, eq } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';

/**
 * Connector fulfilment for marketplace purchases (matrix U6).
 *
 * Listings with `fulfilment_mode = 'connector'` name a registered adapter via
 * `fulfilment_adapter_key`. Settlement leaves such purchases active +
 * unfulfilled (exactly like manual listings); the delivery worker below then
 * hands each pending purchase to its adapter **outside** any database
 * transaction, with a stable idempotency key (the purchase id), and only
 * marks the purchase fulfilled after the adapter confirms delivery.
 *
 * Adapter contract:
 * - `deliver` MUST be idempotent for a given `idempotencyKey`: retries after
 *   a crash between adapter success and our completion write are expected.
 * - `deliver` MUST throw on failure; the purchase stays unfulfilled, the
 *   attempt is counted, and the error is stored for operators.
 * - No adapter is registered by default in this codebase. Deployments that
 *   integrate a third-party system register an implementation at startup via
 *   `registerMarketplaceConnectorAdapter`; purchases whose key has no
 *   registered adapter are skipped and remain available for manual delivery
 *   through the existing admin flow.
 */

export interface ConnectorDeliveryContext {
  purchaseId: string;
  organizationId: string;
  listingId: string;
  listingName: string;
  providerReference: string | null;
  /** Stable across retries: always the purchase id. */
  idempotencyKey: string;
}

export interface ConnectorDeliveryResult {
  /** Provider-side delivery reference, stored as `connector:<key>:<reference>`. */
  reference: string;
}

export interface MarketplaceConnectorAdapter {
  key: string;
  deliver: (context: ConnectorDeliveryContext) => Promise<ConnectorDeliveryResult>;
}

const adapters = new Map<string, MarketplaceConnectorAdapter>();

export function isValidConnectorAdapterKey(key: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{1,63}$/.test(key);
}

export function registerMarketplaceConnectorAdapter(adapter: MarketplaceConnectorAdapter): void {
  const key = adapter.key.trim();
  if (!isValidConnectorAdapterKey(key)) throw new Error(`Invalid connector adapter key: ${adapter.key}`);
  if (typeof adapter.deliver !== 'function') throw new Error(`Connector adapter ${key} must implement deliver().`);
  if (adapters.has(key)) throw new Error(`Connector adapter ${key} is already registered.`);
  adapters.set(key, { key, deliver: adapter.deliver });
}

export function getMarketplaceConnectorAdapter(key: string): MarketplaceConnectorAdapter | undefined {
  return adapters.get(key.trim());
}

export function listMarketplaceConnectorAdapterKeys(): string[] {
  return [...adapters.keys()].sort();
}

export interface ConnectorDeliverySummary {
  attempted: number;
  delivered: number;
  failed: number;
  skippedUnregistered: number;
}

/**
 * Deliver pending connector-mode purchases. Each purchase is claimed and its
 * attempt counted in a short transaction BEFORE the adapter runs, so a crash
 * mid-delivery still leaves an accurate attempt trail; completion is a
 * guarded update that only fires while the purchase is still unfulfilled.
 */
export async function deliverPendingConnectorPurchases(input: { limit?: number } = {}): Promise<ConnectorDeliverySummary> {
  const limit = Math.min(200, Math.max(1, Math.floor(input.limit ?? 50)));
  const summary: ConnectorDeliverySummary = { attempted: 0, delivered: 0, failed: 0, skippedUnregistered: 0 };
  const pending = await db
    .select({
      purchaseId: s.marketplacePurchases.id,
      organizationId: s.marketplacePurchases.organizationId,
      listingId: s.marketplacePurchases.listingId,
      providerReference: s.marketplacePurchases.providerReference,
      listingName: s.marketplaceListings.name,
      adapterKey: s.marketplaceListings.fulfilmentAdapterKey,
    })
    .from(s.marketplacePurchases)
    .innerJoin(s.marketplaceListings, eq(s.marketplaceListings.id, s.marketplacePurchases.listingId))
    .where(and(
      eq(s.marketplacePurchases.status, 'active'),
      eq(s.marketplacePurchases.fulfilmentStatus, 'unfulfilled'),
      eq(s.marketplaceListings.fulfilmentMode, 'connector'),
    ))
    .orderBy(asc(s.marketplacePurchases.createdAt))
    .limit(limit);

  for (const row of pending) {
    const adapterKey = (row.adapterKey || '').trim();
    const adapter = adapterKey ? adapters.get(adapterKey) : undefined;
    if (!adapter) {
      summary.skippedUnregistered += 1;
      continue;
    }
    summary.attempted += 1;
    // Claim + count the attempt before any external call.
    const claimed = await db.transaction(async (tx) => {
      const [purchase] = await tx.select().from(s.marketplacePurchases).where(eq(s.marketplacePurchases.id, row.purchaseId)).limit(1).for('update');
      if (!purchase || purchase.status !== 'active' || purchase.fulfilmentStatus !== 'unfulfilled') return false;
      await tx.update(s.marketplacePurchases)
        .set({ fulfilmentAttempts: purchase.fulfilmentAttempts + 1, fulfilmentLastError: null })
        .where(eq(s.marketplacePurchases.id, purchase.id));
      return true;
    });
    if (!claimed) continue;

    try {
      const result = await adapter.deliver({
        purchaseId: row.purchaseId,
        organizationId: row.organizationId,
        listingId: row.listingId,
        listingName: row.listingName,
        providerReference: row.providerReference,
        idempotencyKey: row.purchaseId,
      });
      const reference = `connector:${adapterKey}:${String(result.reference || '').trim()}`.slice(0, 200);
      const completed = await db.transaction(async (tx) => {
        const [updated] = await tx.update(s.marketplacePurchases)
          .set({
            status: 'fulfilled',
            fulfilmentStatus: 'fulfilled',
            fulfilledAt: new Date(),
            fulfilmentReference: reference,
            fulfilmentLastError: null,
          })
          .where(and(
            eq(s.marketplacePurchases.id, row.purchaseId),
            eq(s.marketplacePurchases.status, 'active'),
            eq(s.marketplacePurchases.fulfilmentStatus, 'unfulfilled'),
          ))
          .returning({ id: s.marketplacePurchases.id });
        return updated ?? null;
      });
      if (completed) summary.delivered += 1;
    } catch (err) {
      summary.failed += 1;
      const message = err instanceof Error ? err.message : String(err);
      await db.transaction(async (tx) => {
        await tx.update(s.marketplacePurchases)
          .set({ fulfilmentLastError: message.slice(0, 500) })
          .where(and(
            eq(s.marketplacePurchases.id, row.purchaseId),
            eq(s.marketplacePurchases.fulfilmentStatus, 'unfulfilled'),
          ));
      }).catch((updateErr) => console.error('Failed to record connector delivery error:', updateErr instanceof Error ? updateErr.message : updateErr));
    }
  }
  return summary;
}
