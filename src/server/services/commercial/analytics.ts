import { and, desc, eq, gte } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';
import { CURRENCIES, type CurrencyCode } from '../../../domain/billingAndTools.ts';
import { computeCohortRetention, estimateCohortChurn, grossMarginPercentFromEnv, type CohortRetentionSummary, type LtvBasis } from './cohortSnapshots.ts';

/**
 * Normalize a minor-unit amount in any supported currency to USD minor units
 * (cents) using the configured indicative rates. Admin analytics totals mix
 * invoice/commission/ledger rows that can be NGN, KES, USD, etc.; summing those
 * raw minor units is meaningless. Unknown currencies fail safe to USD.
 */
export function toUsdMinor(amountMinor: number, currency: string | null | undefined): number {
  const value = Number(amountMinor) || 0;
  if (value === 0) return 0;
  const code = String(currency || 'USD').toUpperCase() as CurrencyCode;
  const cur = CURRENCIES[code] ?? CURRENCIES.USD;
  if (cur.code === 'USD') return Math.round(value);
  return Math.round((value / cur.minorFactor / cur.rateFromUsd) * 100);
}

export interface FeatureProfitabilityRow {
  featureKey: string;
  usageCount: number;
  uniqueOrganizations: number;
  /** Share of active/trialing customer organisations that used this feature in the 30-day window. */
  adoptionRatePercent: number | null;
  directCostUsd: number;
  directCostPerUseUsd: number | null;
  directCostPerOrganizationUsd: number | null;
  revenueMinor: number | null;
  note: string;
}

export interface MrrMovementSummary {
  periodLabel: string;
  historyStart: string | null;
  historyCoversPeriodStart: boolean;
  newMrrUsdMinor: number;
  expansionMrrUsdMinor: number;
  contractionMrrUsdMinor: number;
  churnedMrrUsdMinor: number;
  pausedMrrUsdMinor: number;
  reactivationMrrUsdMinor: number;
  netMrrMovementUsdMinor: number;
  movementCount: number;
  counts: Record<string, number>;
  note: string;
}

export interface DeferredRevenueRollForwardByCurrency {
  currency: string;
  openingMinor: number;
  additionsMinor: number;
  recognizedMinor: number;
  refundClearedMinor: number;
  otherAdjustmentsMinor: number;
  closingMinor: number;
}

export interface DeferredRevenueRollForwardByOrganization {
  organizationId: string;
  organizationName: string;
  currencies: string[];
  openingDeferredUsdMinor: number;
  additionsUsdMinor: number;
  recognizedUsdMinor: number;
  refundClearedUsdMinor: number;
  otherAdjustmentsUsdMinor: number;
  closingDeferredUsdMinor: number;
}

export interface DeferredRevenueRollForward {
  periodLabel: string;
  periodStart: string;
  generatedAt: string;
  currency: 'USD';
  /** Every *UsdMinor amount is normalized to USD cents using configured indicative rates. */
  amountsCurrency: 'USD';
  openingDeferredUsdMinor: number;
  additionsUsdMinor: number;
  recognizedUsdMinor: number;
  refundClearedUsdMinor: number;
  otherAdjustmentsUsdMinor: number;
  closingDeferredUsdMinor: number;
  activeScheduleRemainingUsdMinor: number;
  ledgerLessActiveSchedulesUsdMinor: number;
  activeScheduleCount: number;
  completedScheduleCount: number;
  cancelledScheduleCount: number;
  byCurrency: DeferredRevenueRollForwardByCurrency[];
  byOrganization: DeferredRevenueRollForwardByOrganization[];
  note: string;
}

export interface CommercialAnalytics {
  generatedAt: string;
  mrrUsd: number;
  arrUsd: number;
  activeSubscriptions: number;
  activeCustomerOrganizations: number;
  trialingSubscriptions: number;
  churnedSubscriptions: number;
  mrrByPlan: Array<{ planKey: string; mrrUsd: number; count: number }>;
  /** Every *Minor analytics amount is normalized to USD cents (see toUsdMinor). */
  amountsCurrency: 'USD';
  collectedUsdMinor: number;
  outstandingUsdMinor: number;
  refundedUsdMinor: number;
  collectedMinor: number;
  outstandingMinor: number;
  refundedMinor: number;
  totalAiCostUsd: number;
  aiCostUsdLast30Days: number;
  arpaUsd: number | null;
  arpaUsdMinor: number | null;
  featureProfitabilityWindowDays: number;
  mrrMovements: MrrMovementSummary;
  deferredRevenueRollForward: DeferredRevenueRollForward;
  acquisitionCostUsdMinor: number;
  acquisitionCostMinor: number;
  cacUsdMinor: number | null;
  cacMinor: number | null;
  ltvMinor: number | null;
  ltvNote: string;
  ltvBasis: LtvBasis;
  nrrPercent: number | null;
  grrPercent: number | null;
  cohortRetention: CohortRetentionSummary;
  retentionNote: string;
  featureProfitability: FeatureProfitabilityRow[];
  healthBands: Array<{ band: string; count: number }>;
  ledgerBalances: Array<{ account: string; debitMinor: number; creditMinor: number }>;
  addonCount: number;
  enterpriseContractValueUsdMinor: number;
  enterpriseContractValueMinor: number;
  partnerCommissionAccruedUsdMinor: number;
  partnerCommissionAccruedMinor: number;
  creditLiability: number;
  cancellationByReason: Array<{ reasonCode: string; count: number }>;
  dunningScheduled: number;
  marketplacePurchaseCount: number;
}

export async function getCommercialAnalytics(now: Date = new Date()): Promise<CommercialAnalytics> {
  const windowStart = new Date(now.getTime() - 30 * 86_400_000);
  const [orgs, subs, invoices, adjustments, aiCosts, usage, acquisition, health, ledger, addOnPurchases, contracts, commissions, wallets, cancellations, dunning, marketplacePurchases, movements, schedules, cohortSnapshots] = await Promise.all([
    db.select({ id: s.organizations.id, name: s.organizations.name, isDemo: s.organizations.isDemo }).from(s.organizations),
    db.select().from(s.subscriptions).where(eq(s.subscriptions.isDemo, false)),
    db.select().from(s.invoices).where(eq(s.invoices.isDemo, false)),
    db.select().from(s.billingAdjustments).where(eq(s.billingAdjustments.isDemo, false)),
    db.select().from(s.aiCostEvents).where(eq(s.aiCostEvents.isDemo, false)),
    db.select().from(s.usageEvents).where(and(eq(s.usageEvents.status, 'committed'), gte(s.usageEvents.occurredAt, windowStart))),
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
    db.select().from(s.subscriptionMovements).where(eq(s.subscriptionMovements.isDemo, false)),
    db.select().from(s.revenueRecognitionSchedules),
    db.select().from(s.customerCohortSnapshots).where(eq(s.customerCohortSnapshots.currency, 'USD')),
  ]);

  const active = subs.filter((sub) => sub.status === 'active');
  const trialing = subs.filter((sub) => sub.status === 'trialing');
  const churned = subs.filter((sub) => ['cancelled', 'expired', 'unpaid'].includes(sub.status));
  const activeCustomerOrganizations = new Set([...active, ...trialing].map((sub) => sub.organizationId)).size;
  const realOrgIds = new Set(orgs.filter((org) => !org.isDemo).map((org) => org.id));
  const realUsage = usage.filter((event) => realOrgIds.has(event.organizationId));
  const mrrUsd = active.reduce((sum, sub) => sum + Number(sub.monthlyPriceUsd || 0), 0);
  const mrrByPlanMap = new Map<string, { mrrUsd: number; count: number }>();
  for (const sub of active) {
    const current = mrrByPlanMap.get(sub.planKey) ?? { mrrUsd: 0, count: 0 };
    current.mrrUsd += Number(sub.monthlyPriceUsd || 0);
    current.count += 1;
    mrrByPlanMap.set(sub.planKey, current);
  }
  const collectedMinor = invoices.reduce((sum, inv) => sum + toUsdMinor(Number(inv.amountPaidMinor || 0), inv.currency), 0);
  const outstandingMinor = invoices.reduce((sum, inv) => sum + toUsdMinor(Number(inv.amountDueMinor || 0), inv.currency), 0);
  const refundedMinor = adjustments.filter((a) => a.kind === 'refund' && a.status === 'processed').reduce((sum, a) => sum + toUsdMinor(Number(a.amountMinor || 0), a.currency), 0);
  const totalAiCostUsd = aiCosts.reduce((sum, row) => sum + Number(row.costUsd || 0), 0);
  const windowAiCosts = aiCosts.filter((row) => row.createdAt >= windowStart);
  const aiCostUsdLast30Days = windowAiCosts.reduce((sum, row) => sum + Number(row.costUsd || 0), 0);
  const acquisitionCostMinor = acquisition.reduce((sum, row) => sum + toUsdMinor(Number(row.amountMinor || 0), row.currency), 0);
  const cacMinor = active.length > 0 ? Math.round(acquisitionCostMinor / active.length) : null;

  const usageByFeature = new Map<string, number>();
  const orgsByFeature = new Map<string, Set<string>>();
  for (const event of realUsage) {
    usageByFeature.set(event.featureKey, (usageByFeature.get(event.featureKey) ?? 0) + Number(event.quantity));
    const orgsUsing = orgsByFeature.get(event.featureKey) ?? new Set<string>();
    orgsUsing.add(event.organizationId);
    orgsByFeature.set(event.featureKey, orgsUsing);
  }
  const costByFeature = new Map<string, number>();
  for (const cost of windowAiCosts) {
    costByFeature.set(cost.feature, (costByFeature.get(cost.feature) ?? 0) + Number(cost.costUsd || 0));
  }
  const featureKeys = new Set([...usageByFeature.keys(), ...costByFeature.keys()]);
  const featureProfitability: FeatureProfitabilityRow[] = [...featureKeys].map((featureKey) => {
    const usageCount = usageByFeature.get(featureKey) ?? 0;
    const uniqueOrganizations = orgsByFeature.get(featureKey)?.size ?? 0;
    const directCostUsd = costByFeature.get(featureKey) ?? 0;
    return {
      featureKey,
      usageCount,
      uniqueOrganizations,
      adoptionRatePercent: activeCustomerOrganizations > 0 ? Number(((uniqueOrganizations / activeCustomerOrganizations) * 100).toFixed(1)) : null,
      directCostUsd,
      directCostPerUseUsd: usageCount > 0 ? directCostUsd / usageCount : null,
      directCostPerOrganizationUsd: uniqueOrganizations > 0 ? directCostUsd / uniqueOrganizations : null,
      revenueMinor: null,
      note: '30-day window, demo tenants excluded. Direct AI cost uses the same window. Plan revenue is reported by tier; feature revenue is attributed only when separately invoiced as an add-on or service.',
    };
  });

  const healthBandsMap = new Map<string, number>();
  for (const row of health) healthBandsMap.set(row.band, (healthBandsMap.get(row.band) ?? 0) + 1);
  const ledgerMap = new Map<string, { debitMinor: number; creditMinor: number }>();
  for (const entry of ledger) {
    const current = ledgerMap.get(entry.account) ?? { debitMinor: 0, creditMinor: 0 };
    current.debitMinor += toUsdMinor(Number(entry.debitMinor || 0), entry.currency);
    current.creditMinor += toUsdMinor(Number(entry.creditMinor || 0), entry.currency);
    ledgerMap.set(entry.account, current);
  }
  const cancellationMap = new Map<string, number>();
  for (const event of cancellations) cancellationMap.set(event.reasonCode, (cancellationMap.get(event.reasonCode) ?? 0) + 1);

  const movementMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const movementPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const currentMovements = movements.filter((row) => row.occurredAt >= movementMonthStart && row.occurredAt <= now);
  const movementCounts: Record<string, number> = {};
  const movementTotals = { new: 0, expansion: 0, contraction: 0, churn: 0, paused: 0, reactivation: 0 };
  for (const row of currentMovements) {
    movementCounts[row.movementType] = (movementCounts[row.movementType] ?? 0) + 1;
    const before = Math.max(0, Number(row.previousMrrUsdMinor || 0));
    const after = Math.max(0, Number(row.newMrrUsdMinor || 0));
    if (row.movementType === 'new') movementTotals.new += after;
    else if (row.movementType === 'reactivation') movementTotals.reactivation += after;
    else if (row.movementType === 'expansion') movementTotals.expansion += Math.max(0, after - before);
    else if (row.movementType === 'contraction') movementTotals.contraction += Math.max(0, before - after);
    else if (row.movementType === 'churn') movementTotals.churn += before;
    else if (row.movementType === 'paused') movementTotals.paused += before;
  }
  const earliestMovement = movements.reduce<Date | null>((earliest, row) => (!earliest || row.occurredAt < earliest ? row.occurredAt : earliest), null);
  const netMrrMovementUsdMinor = movementTotals.new + movementTotals.expansion + movementTotals.reactivation - movementTotals.contraction - movementTotals.churn - movementTotals.paused;
  const mrrMovements: MrrMovementSummary = {
    periodLabel: movementPeriod,
    historyStart: earliestMovement ? earliestMovement.toISOString() : null,
    historyCoversPeriodStart: Boolean(earliestMovement && earliestMovement <= movementMonthStart),
    newMrrUsdMinor: movementTotals.new,
    expansionMrrUsdMinor: movementTotals.expansion,
    contractionMrrUsdMinor: movementTotals.contraction,
    churnedMrrUsdMinor: movementTotals.churn,
    pausedMrrUsdMinor: movementTotals.paused,
    reactivationMrrUsdMinor: movementTotals.reactivation,
    netMrrMovementUsdMinor,
    movementCount: currentMovements.length,
    counts: movementCounts,
    note: 'Month-to-date MRR movements recorded from authoritative payment activation, state transitions, provider status changes, scheduled changes, enterprise-contract activation, and full-recovery revocation. History starts when tracking was deployed; NRR/GRR require closed cohort baselines and are not computed from incomplete periods.',
  };

  const deferredEntries = ledger.filter((entry) => entry.account === 'deferred_revenue' && realOrgIds.has(entry.organizationId));
  const deferredNetUsdMinor = (entry: typeof deferredEntries[number]) =>
    toUsdMinor(Number(entry.creditMinor || 0), entry.currency) - toUsdMinor(Number(entry.debitMinor || 0), entry.currency);
  const computeDeferredRollForward = (
    entries: typeof deferredEntries,
    netMinor: (entry: typeof deferredEntries[number]) => number,
  ) => {
    const opening = entries.filter((entry) => entry.occurredAt < movementMonthStart).reduce((sum, entry) => sum + netMinor(entry), 0);
    const period = entries.filter((entry) => entry.occurredAt >= movementMonthStart && entry.occurredAt <= now);
    const additions = period
      .filter((entry) => entry.referenceType === 'payment' || entry.referenceType === 'invoice')
      .reduce((sum, entry) => sum + netMinor(entry), 0);
    const recognized = period
      .filter((entry) => entry.referenceType === 'revenue_recognition' || entry.referenceType === 'credit_recognition')
      .reduce((sum, entry) => sum - netMinor(entry), 0);
    const refundCleared = period
      .filter((entry) => entry.referenceType === 'credit_note')
      .reduce((sum, entry) => sum - netMinor(entry), 0);
    const other = period
      .filter((entry) => !['payment', 'invoice', 'revenue_recognition', 'credit_recognition', 'credit_note'].includes(entry.referenceType))
      .reduce((sum, entry) => sum + netMinor(entry), 0);
    return { opening, additions, recognized, refundCleared, other, closing: opening + additions + other - recognized - refundCleared };
  };
  const topLevelRollForward = computeDeferredRollForward(deferredEntries, deferredNetUsdMinor);
  const openingDeferredUsdMinor = topLevelRollForward.opening;
  const additionsUsdMinor = topLevelRollForward.additions;
  const recognizedDeferredUsdMinor = topLevelRollForward.recognized;
  const refundClearedUsdMinor = topLevelRollForward.refundCleared;
  const otherAdjustmentsUsdMinor = topLevelRollForward.other;
  const closingDeferredUsdMinor = topLevelRollForward.closing;

  const entriesByCurrency = new Map<string, typeof deferredEntries>();
  for (const entry of deferredEntries) {
    const currency = (entry.currency || 'USD').toUpperCase();
    const group = entriesByCurrency.get(currency) ?? [];
    group.push(entry);
    entriesByCurrency.set(currency, group);
  }
  const byCurrency: DeferredRevenueRollForwardByCurrency[] = [...entriesByCurrency.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, entries]) => {
      const roll = computeDeferredRollForward(entries, (entry) => Number(entry.creditMinor || 0) - Number(entry.debitMinor || 0));
      return {
        currency,
        openingMinor: roll.opening,
        additionsMinor: roll.additions,
        recognizedMinor: roll.recognized,
        refundClearedMinor: roll.refundCleared,
        otherAdjustmentsMinor: roll.other,
        closingMinor: roll.closing,
      };
    });

  const orgNameById = new Map(orgs.map((org) => [org.id, org.name]));
  const entriesByOrganization = new Map<string, typeof deferredEntries>();
  for (const entry of deferredEntries) {
    const group = entriesByOrganization.get(entry.organizationId) ?? [];
    group.push(entry);
    entriesByOrganization.set(entry.organizationId, group);
  }
  const byOrganization: DeferredRevenueRollForwardByOrganization[] = [...entriesByOrganization.entries()]
    .map(([organizationId, entries]) => {
      const roll = computeDeferredRollForward(entries, deferredNetUsdMinor);
      return {
        organizationId,
        organizationName: orgNameById.get(organizationId) || organizationId,
        currencies: [...new Set(entries.map((entry) => (entry.currency || 'USD').toUpperCase()))].sort(),
        openingDeferredUsdMinor: roll.opening,
        additionsUsdMinor: roll.additions,
        recognizedUsdMinor: roll.recognized,
        refundClearedUsdMinor: roll.refundCleared,
        otherAdjustmentsUsdMinor: roll.other,
        closingDeferredUsdMinor: roll.closing,
      };
    })
    .sort((a, b) => Math.abs(b.closingDeferredUsdMinor) - Math.abs(a.closingDeferredUsdMinor) || a.organizationName.localeCompare(b.organizationName));
  const realSchedules = schedules.filter((schedule) => realOrgIds.has(schedule.organizationId));
  const activeScheduleRemainingUsdMinor = realSchedules
    .filter((schedule) => schedule.status === 'active')
    .reduce((sum, schedule) => sum + toUsdMinor(Math.max(0, Number(schedule.totalDeferredMinor) - Number(schedule.recognizedMinor)), schedule.currency), 0);
  const deferredRevenueRollForward: DeferredRevenueRollForward = {
    periodLabel: movementPeriod,
    periodStart: movementMonthStart.toISOString(),
    generatedAt: now.toISOString(),
    currency: 'USD',
    amountsCurrency: 'USD',
    openingDeferredUsdMinor,
    additionsUsdMinor,
    recognizedUsdMinor: recognizedDeferredUsdMinor,
    refundClearedUsdMinor,
    otherAdjustmentsUsdMinor,
    closingDeferredUsdMinor,
    activeScheduleRemainingUsdMinor,
    ledgerLessActiveSchedulesUsdMinor: closingDeferredUsdMinor - activeScheduleRemainingUsdMinor,
    activeScheduleCount: realSchedules.filter((schedule) => schedule.status === 'active').length,
    completedScheduleCount: realSchedules.filter((schedule) => schedule.status === 'completed').length,
    cancelledScheduleCount: realSchedules.filter((schedule) => schedule.status === 'cancelled').length,
    byCurrency,
    byOrganization,
    note: 'Month-to-date deferred-revenue ledger roll-forward. Headline and workspace amounts are USD-normalized minor units; by-currency amounts are raw minor units in each currency and must not be summed across currencies. Closing is the deferred_revenue ledger balance; active schedule remaining covers subscription schedules only, so the difference can include credit recognition schedules, legacy credit-pack/manual deferred balances, cancelled schedules, and FX normalization effects.',
  };

  const snapshotRows = cohortSnapshots
    .filter((row) => realOrgIds.has(row.organizationId))
    .map((row) => ({ organizationId: row.organizationId, periodStart: row.periodStart, mrrUsdMinor: Number(row.mrrUsdMinor || 0) }));
  const cohortRetention = computeCohortRetention(snapshotRows, now);
  const churnEstimate = estimateCohortChurn(snapshotRows, now);
  const grossMarginPercent = grossMarginPercentFromEnv();
  const arpaUsdMinorForLtv = activeCustomerOrganizations > 0 ? Math.round((mrrUsd / activeCustomerOrganizations) * 100) : null;
  const ltvBasis: LtvBasis = {
    grossMarginPercent,
    monthlyChurnPercent: churnEstimate.monthlyChurnPercent,
    averageLifetimeMonths: churnEstimate.averageLifetimeMonths,
    cohortSpanDays: churnEstimate.spanDays,
    closedRunPeriods: churnEstimate.closedRunPeriods,
  };
  // LTV = ARPA x gross margin x average lifetime (1 / monthly logo churn),
  // computed only when finance has configured a margin AND at least 90 days
  // of consecutive closed cohort history exist AND churn was observed.
  // Otherwise it stays null with the missing ingredient named — never
  // estimated from a single snapshot or an invented margin.
  let ltvMinor: number | null = null;
  let ltvNote: string;
  if (grossMarginPercent === null) {
    ltvNote = 'LTV requires a configured gross margin (ANALYTICS_GROSS_MARGIN_PERCENT); it is not estimated with an invented margin.';
  } else if (churnEstimate.spanDays < 90) {
    ltvNote = `LTV requires at least 90 days of consecutive closed cohort history (currently ${churnEstimate.spanDays}d across ${churnEstimate.closedRunPeriods.length} closed month(s)).`;
  } else if (churnEstimate.averageLifetimeMonths === null) {
    ltvNote = 'LTV requires observed logo churn to estimate average customer lifetime; no churn has been observed in the closed cohort run yet.';
  } else if (arpaUsdMinorForLtv === null || arpaUsdMinorForLtv <= 0) {
    ltvNote = 'LTV requires positive ARPA from active paying workspaces.';
  } else {
    ltvMinor = Math.round(arpaUsdMinorForLtv * (grossMarginPercent / 100) * churnEstimate.averageLifetimeMonths);
    ltvNote = `Gross-margin-adjusted LTV = ARPA x ${grossMarginPercent}% margin x ${churnEstimate.averageLifetimeMonths} month average lifetime (1 / ${churnEstimate.monthlyChurnPercent}% monthly logo churn over ${churnEstimate.spanDays} days of consecutive closed cohorts).`;
  }

  return {
    generatedAt: now.toISOString(),
    mrrUsd,
    arrUsd: mrrUsd * 12,
    activeSubscriptions: active.length,
    activeCustomerOrganizations,
    trialingSubscriptions: trialing.length,
    churnedSubscriptions: churned.length,
    mrrByPlan: [...mrrByPlanMap.entries()].map(([planKey, value]) => ({ planKey, ...value })),
    amountsCurrency: 'USD',
    collectedUsdMinor: collectedMinor,
    outstandingUsdMinor: outstandingMinor,
    refundedUsdMinor: refundedMinor,
    collectedMinor,
    outstandingMinor,
    refundedMinor,
    totalAiCostUsd,
    aiCostUsdLast30Days,
    arpaUsd: activeCustomerOrganizations > 0 ? mrrUsd / activeCustomerOrganizations : null,
    arpaUsdMinor: activeCustomerOrganizations > 0 ? Math.round((mrrUsd / activeCustomerOrganizations) * 100) : null,
    featureProfitabilityWindowDays: 30,
    mrrMovements,
    deferredRevenueRollForward,
    acquisitionCostUsdMinor: acquisitionCostMinor,
    acquisitionCostMinor,
    cacUsdMinor: cacMinor,
    cacMinor,
    ltvMinor,
    ltvNote,
    ltvBasis,
    nrrPercent: cohortRetention.nrrPercent,
    grrPercent: cohortRetention.grrPercent,
    cohortRetention,
    retentionNote: cohortRetention.note,
    featureProfitability,
    healthBands: [...healthBandsMap.entries()].map(([band, count]) => ({ band, count })),
    ledgerBalances: [...ledgerMap.entries()].map(([account, value]) => ({ account, ...value })),
    addonCount: addOnPurchases.filter((row) => row.status === 'active').length,
    enterpriseContractValueUsdMinor: contracts.filter((row) => row.status === 'active').reduce((sum, row) => sum + toUsdMinor(Number(row.customPriceMinor || 0), row.currency), 0),
    enterpriseContractValueMinor: contracts.filter((row) => row.status === 'active').reduce((sum, row) => sum + toUsdMinor(Number(row.customPriceMinor || 0), row.currency), 0),
    partnerCommissionAccruedUsdMinor: commissions.filter((row) => row.status === 'accrued').reduce((sum, row) => sum + toUsdMinor(Number(row.amountMinor || 0), row.currency), 0),
    partnerCommissionAccruedMinor: commissions.filter((row) => row.status === 'accrued').reduce((sum, row) => sum + toUsdMinor(Number(row.amountMinor || 0), row.currency), 0),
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
