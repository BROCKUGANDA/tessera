import { and, desc, eq, gte } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';

export interface FeatureProfitabilityRow {
  featureKey: string;
  usageCount: number;
  directCostUsd: number;
  revenueMinor: number | null;
  note: string;
}

export interface CommercialAnalytics {
  generatedAt: string;
  mrrUsd: number;
  arrUsd: number;
  activeSubscriptions: number;
  trialingSubscriptions: number;
  churnedSubscriptions: number;
  mrrByPlan: Array<{ planKey: string; mrrUsd: number; count: number }>;
  collectedMinor: number;
  outstandingMinor: number;
  refundedMinor: number;
  totalAiCostUsd: number;
  acquisitionCostMinor: number;
  cacMinor: number | null;
  ltvMinor: null;
  ltvNote: string;
  nrrPercent: null;
  grrPercent: null;
  retentionNote: string;
  featureProfitability: FeatureProfitabilityRow[];
  healthBands: Array<{ band: string; count: number }>;
  ledgerBalances: Array<{ account: string; debitMinor: number; creditMinor: number }>;
  addonCount: number;
  enterpriseContractValueMinor: number;
  partnerCommissionAccruedMinor: number;
  creditLiability: number;
  cancellationByReason: Array<{ reasonCode: string; count: number }>;
  dunningScheduled: number;
  marketplacePurchaseCount: number;
}

export async function getCommercialAnalytics(now: Date = new Date()): Promise<CommercialAnalytics> {
  const [subs, invoices, adjustments, aiCosts, usage, acquisition, health, ledger, addOnPurchases, contracts, commissions, wallets, cancellations, dunning, marketplacePurchases] = await Promise.all([
    db.select().from(s.subscriptions).where(eq(s.subscriptions.isDemo, false)),
    db.select().from(s.invoices).where(eq(s.invoices.isDemo, false)),
    db.select().from(s.billingAdjustments).where(eq(s.billingAdjustments.isDemo, false)),
    db.select().from(s.aiCostEvents).where(eq(s.aiCostEvents.isDemo, false)),
    db.select().from(s.usageEvents).where(and(eq(s.usageEvents.status, 'committed'), gte(s.usageEvents.occurredAt, new Date(now.getTime() - 30 * 86_400_000)))),
    db.select().from(s.acquisitionCosts),
    db.select().from(s.customerHealthScores),
    db.select().from(s.financialLedgerEntries),
    db.select().from(s.addOnPurchases),
    db.select().from(s.enterpriseContracts),
    db.select().from(s.partnerCommissions),
    db.select().from(s.creditWallets),
    db.select().from(s.cancellationEvents),
    db.select().from(s.dunningAttempts),
    db.select().from(s.marketplacePurchases),
  ]);

  const active = subs.filter((sub) => sub.status === 'active');
  const trialing = subs.filter((sub) => sub.status === 'trialing');
  const churned = subs.filter((sub) => ['cancelled', 'expired', 'unpaid'].includes(sub.status));
  const mrrUsd = active.reduce((sum, sub) => sum + Number(sub.monthlyPriceUsd || 0), 0);
  const mrrByPlanMap = new Map<string, { mrrUsd: number; count: number }>();
  for (const sub of active) {
    const current = mrrByPlanMap.get(sub.planKey) ?? { mrrUsd: 0, count: 0 };
    current.mrrUsd += Number(sub.monthlyPriceUsd || 0);
    current.count += 1;
    mrrByPlanMap.set(sub.planKey, current);
  }
  const collectedMinor = invoices.reduce((sum, inv) => sum + Number(inv.amountPaidMinor || 0), 0);
  const outstandingMinor = invoices.reduce((sum, inv) => sum + Number(inv.amountDueMinor || 0), 0);
  const refundedMinor = adjustments.filter((a) => a.kind === 'refund' && a.status === 'processed').reduce((sum, a) => sum + Number(a.amountMinor || 0), 0);
  const totalAiCostUsd = aiCosts.reduce((sum, row) => sum + Number(row.costUsd || 0), 0);
  const acquisitionCostMinor = acquisition.reduce((sum, row) => sum + Number(row.amountMinor || 0), 0);
  const cacMinor = active.length > 0 ? Math.round(acquisitionCostMinor / active.length) : null;

  const usageByFeature = new Map<string, number>();
  for (const event of usage) {
    usageByFeature.set(event.featureKey, (usageByFeature.get(event.featureKey) ?? 0) + Number(event.quantity));
  }
  const costByFeature = new Map<string, number>();
  for (const cost of aiCosts) {
    costByFeature.set(cost.feature, (costByFeature.get(cost.feature) ?? 0) + Number(cost.costUsd || 0));
  }
  const featureKeys = new Set([...usageByFeature.keys(), ...costByFeature.keys()]);
  const featureProfitability: FeatureProfitabilityRow[] = [...featureKeys].map((featureKey) => ({
    featureKey,
    usageCount: usageByFeature.get(featureKey) ?? 0,
    directCostUsd: costByFeature.get(featureKey) ?? 0,
    revenueMinor: null,
    note: 'Plan revenue is reported by tier; feature revenue is only attributed when separately invoiced as an add-on or service.',
  }));

  const healthBandsMap = new Map<string, number>();
  for (const row of health) healthBandsMap.set(row.band, (healthBandsMap.get(row.band) ?? 0) + 1);
  const ledgerMap = new Map<string, { debitMinor: number; creditMinor: number }>();
  for (const entry of ledger) {
    const current = ledgerMap.get(entry.account) ?? { debitMinor: 0, creditMinor: 0 };
    current.debitMinor += Number(entry.debitMinor || 0);
    current.creditMinor += Number(entry.creditMinor || 0);
    ledgerMap.set(entry.account, current);
  }
  const cancellationMap = new Map<string, number>();
  for (const event of cancellations) cancellationMap.set(event.reasonCode, (cancellationMap.get(event.reasonCode) ?? 0) + 1);

  return {
    generatedAt: now.toISOString(),
    mrrUsd,
    arrUsd: mrrUsd * 12,
    activeSubscriptions: active.length,
    trialingSubscriptions: trialing.length,
    churnedSubscriptions: churned.length,
    mrrByPlan: [...mrrByPlanMap.entries()].map(([planKey, value]) => ({ planKey, ...value })),
    collectedMinor,
    outstandingMinor,
    refundedMinor,
    totalAiCostUsd,
    acquisitionCostMinor,
    cacMinor,
    ltvMinor: null,
    ltvNote: 'Insufficient live billing history for a defensible LTV; requires at least 90 days of paid cohorts.',
    nrrPercent: null,
    grrPercent: null,
    retentionNote: 'Cohort revenue retention requires at least two closed billing periods; not estimated from a single snapshot.',
    featureProfitability,
    healthBands: [...healthBandsMap.entries()].map(([band, count]) => ({ band, count })),
    ledgerBalances: [...ledgerMap.entries()].map(([account, value]) => ({ account, ...value })),
    addonCount: addOnPurchases.filter((row) => row.status === 'active').length,
    enterpriseContractValueMinor: contracts.filter((row) => row.status === 'active').reduce((sum, row) => sum + Number(row.customPriceMinor || 0), 0),
    partnerCommissionAccruedMinor: commissions.filter((row) => row.status === 'accrued').reduce((sum, row) => sum + Number(row.amountMinor || 0), 0),
    creditLiability: wallets.reduce((sum, row) => sum + Number(row.purchasedBalance || 0) + Number(row.promotionalBalance || 0) + Number(row.grantedBalance || 0), 0),
    cancellationByReason: [...cancellationMap.entries()].map(([reasonCode, count]) => ({ reasonCode, count })),
    dunningScheduled: dunning.filter((row) => row.status === 'scheduled').length,
    marketplacePurchaseCount: marketplacePurchases.length,
  };
}

export async function getCancellationAnalytics(now: Date = new Date()) {
  const rows = await db
    .select()
    .from(s.cancellationEvents)
    .orderBy(desc(s.cancellationEvents.createdAt))
    .limit(500);
  const byReasonCodeMap = new Map<string, number>();
  const byAlternativeMap = new Map<string, number>();
  for (const row of rows) {
    byReasonCodeMap.set(row.reasonCode, (byReasonCodeMap.get(row.reasonCode) ?? 0) + 1);
    byAlternativeMap.set(row.offeredAlternative, (byAlternativeMap.get(row.offeredAlternative) ?? 0) + 1);
  }
  return {
    generatedAt: now.toISOString(),
    byReasonCode: [...byReasonCodeMap.entries()].map(([reasonCode, count]) => ({ reasonCode, count })),
    byAlternative: [...byAlternativeMap.entries()].map(([offeredAlternative, count]) => ({ offeredAlternative, count })),
    recent: rows.slice(0, 50),
  };
}
