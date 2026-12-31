import crypto from 'node:crypto';
import { and, asc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';
import type { LedgerTransaction } from './ledger.ts';
import {
  recognizeCreditConsumptionInTransaction,
  recognizeCreditExpiryInTransaction,
  reverseCreditRecognitionForRefundInTransaction,
} from './creditRecognition.ts';

export type CreditCategory = 'promotional' | 'granted' | 'purchased';

export interface CreditWalletView {
  organizationId: string;
  purchasedBalance: number;
  promotionalBalance: number;
  grantedBalance: number;
  currency: string;
  totalBalance: number;
}

export interface CreditTransactionView {
  id: string;
  kind: string;
  category: string;
  amount: number;
  balanceAfter: number;
  expiresAt: Date | null;
  reason: string;
  createdAt: Date;
}

export class InsufficientCreditsError extends Error {
  status = 402;
  code = 'INSUFFICIENT_CREDITS';

  constructor(message: string) {
    super(message);
    this.name = 'InsufficientCreditsError';
  }
}

export interface ConsumeCreditsInput {
  organizationId: string;
  amount: number;
  idempotencyKey: string;
  reference?: string;
  reason?: string;
  actorUserId?: string | null;
  actorTeamId?: string | null;
}

export interface ConsumeCreditsResult {
  consumed: number;
  remaining: number;
  transactions: CreditTransactionView[];
}

export interface RefundUsageCreditsInput {
  organizationId: string;
  usageEventId: string;
  usageIdempotencyKey: string;
  reason?: string;
}

const CATEGORY_ORDER: CreditCategory[] = ['promotional', 'granted', 'purchased'];

/**
 * Active user/team budgets that apply to a spender. A budget's remaining amount
 * is its allocation minus recorded consumption. Every applicable budget must
 * have enough remaining capacity, so a member with both a personal and a team
 * budget is constrained by both. No active budget means only the shared wallet
 * constrains spending.
 */
export async function applicableCreditBudgets(
  d: typeof db,
  organizationId: string,
  actorUserId?: string | null,
  actorTeamId?: string | null,
): Promise<Array<{ allocationId: string; remaining: number; amount: number }>> {
  if (!actorUserId && !actorTeamId) return [];
  let teamId = actorTeamId ?? null;
  if (!teamId && actorUserId) {
    const [membership] = await d
      .select({ teamId: s.organizationMembers.teamId })
      .from(s.organizationMembers)
      .where(and(
        eq(s.organizationMembers.organizationId, organizationId),
        eq(s.organizationMembers.userId, actorUserId),
        eq(s.organizationMembers.status, 'active'),
      ))
      .limit(1);
    teamId = membership?.teamId ?? null;
  }
  const targets = [
    ...(actorUserId ? [eq(s.creditAllocations.userId, actorUserId)] : []),
    ...(teamId ? [eq(s.creditAllocations.teamId, teamId)] : []),
  ];
  if (targets.length === 0) return [];
  const now = new Date();
  const allocations = await d
    .select()
    .from(s.creditAllocations)
    .where(and(
      eq(s.creditAllocations.organizationId, organizationId),
      or(isNull(s.creditAllocations.expiresAt), gt(s.creditAllocations.expiresAt, now)),
      targets.length === 1 ? targets[0]! : or(...targets)!,
    ))
    .orderBy(asc(s.creditAllocations.createdAt), asc(s.creditAllocations.id));
  if (allocations.length === 0) return [];
  const usages = await d
    .select({ allocationId: s.creditAllocationUsages.allocationId, amount: s.creditAllocationUsages.amount })
    .from(s.creditAllocationUsages)
    .where(and(
      eq(s.creditAllocationUsages.organizationId, organizationId),
      inArray(s.creditAllocationUsages.allocationId, allocations.map((row) => row.id)),
    ));
  const used = new Map<string, number>();
  for (const usage of usages) used.set(usage.allocationId, (used.get(usage.allocationId) ?? 0) + Number(usage.amount || 0));
  return allocations.map((row) => ({
    allocationId: row.id,
    amount: Number(row.amount),
    remaining: Math.max(0, Number(row.amount) - (used.get(row.id) ?? 0)),
  }));
}

function balanceField(category: CreditCategory): 'promotionalBalance' | 'grantedBalance' | 'purchasedBalance' {
  if (category === 'promotional') return 'promotionalBalance';
  if (category === 'granted') return 'grantedBalance';
  return 'purchasedBalance';
}

function toCreditTransactionView(row: typeof s.creditTransactions.$inferSelect): CreditTransactionView {
  return {
    id: row.id,
    kind: row.kind,
    category: row.category,
    amount: row.amount,
    balanceAfter: row.balanceAfter,
    expiresAt: row.expiresAt,
    reason: row.reason,
    createdAt: row.createdAt,
  };
}

function walletView(organizationId: string, wallet: typeof s.creditWallets.$inferSelect | undefined): CreditWalletView {
  return {
    organizationId,
    purchasedBalance: wallet?.purchasedBalance ?? 0,
    promotionalBalance: wallet?.promotionalBalance ?? 0,
    grantedBalance: wallet?.grantedBalance ?? 0,
    currency: wallet?.currency ?? 'USD',
    totalBalance: (wallet?.purchasedBalance ?? 0) + (wallet?.promotionalBalance ?? 0) + (wallet?.grantedBalance ?? 0),
  };
}

export async function getWallet(organizationId: string): Promise<CreditWalletView> {
  await db.insert(s.creditWallets).values({ organizationId }).onConflictDoNothing();
  const [wallet] = await db.select().from(s.creditWallets).where(eq(s.creditWallets.organizationId, organizationId)).limit(1);
  return walletView(organizationId, wallet);
}

/**
 * Credits that can actually fund a debit right now: unexpired positive lots
 * (of a debitable category), net of every negative ledger row that references
 * them (consumption and expiry). Wallet balances can still include expired lots
 * until the lifecycle sweep runs, so preflight checks must use this figure.
 */
export async function getUsableCreditBalance(organizationId: string): Promise<number> {
  const now = new Date();
  const lots = await db
    .select({
      id: s.creditTransactions.id,
      amount: s.creditTransactions.amount,
      category: s.creditTransactions.category,
    })
    .from(s.creditTransactions)
    .where(
      and(
        eq(s.creditTransactions.organizationId, organizationId),
        sql`${s.creditTransactions.amount} > 0`,
        or(isNull(s.creditTransactions.expiresAt), gt(s.creditTransactions.expiresAt, now)),
      ),
    );
  if (lots.length === 0) return 0;
  const debits = await db
    .select({ referenceId: s.creditTransactions.referenceId, amount: s.creditTransactions.amount })
    .from(s.creditTransactions)
    .where(and(eq(s.creditTransactions.organizationId, organizationId), sql`${s.creditTransactions.amount} < 0`));
  const consumedByLot = new Map<string, number>();
  for (const row of debits) {
    consumedByLot.set(row.referenceId, (consumedByLot.get(row.referenceId) ?? 0) + Math.abs(row.amount));
  }
  let usable = 0;
  for (const lot of lots) {
    if (!CATEGORY_ORDER.includes(lot.category as CreditCategory)) continue;
    usable += Math.max(0, lot.amount - (consumedByLot.get(lot.id) ?? 0));
  }
  return usable;
}

export async function listCreditTransactions(organizationId: string, limit = 50): Promise<CreditTransactionView[]> {
  const rows = await db
    .select()
    .from(s.creditTransactions)
    .where(eq(s.creditTransactions.organizationId, organizationId))
    .orderBy(asc(s.creditTransactions.createdAt))
    .limit(limit);
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    category: row.category,
    amount: row.amount,
    balanceAfter: row.balanceAfter,
    expiresAt: row.expiresAt,
    reason: row.reason,
    createdAt: row.createdAt,
  }));
}

export async function grantCredits(input: {
  organizationId: string;
  category: CreditCategory;
  amount: number;
  reason: string;
  expiresAt?: Date | null;
  idempotencyKey: string;
  actor?: string | null;
  kind?: 'purchase' | 'grant' | 'adjust' | 'refund';
  referenceType?: string;
  referenceId?: string;
}): Promise<CreditTransactionView> {
  const amount = Math.floor(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Credit grant amount must be positive.');
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`credits:${input.organizationId}`}))`);
    const [existing] = await tx.select().from(s.creditTransactions).where(eq(s.creditTransactions.idempotencyKey, input.idempotencyKey)).limit(1);
    if (existing) {
      return {
        id: existing.id,
        kind: existing.kind,
        category: existing.category,
        amount: existing.amount,
        balanceAfter: existing.balanceAfter,
        expiresAt: existing.expiresAt,
        reason: existing.reason,
        createdAt: existing.createdAt,
      };
    }
    await tx.insert(s.creditWallets).values({ organizationId: input.organizationId }).onConflictDoNothing();
    const [wallet] = await tx.select().from(s.creditWallets).where(eq(s.creditWallets.organizationId, input.organizationId)).limit(1).for('update');
    if (!wallet) throw new Error('Credit wallet not found.');
    const field = balanceField(input.category);
    const balanceAfter = wallet[field] + amount;
    const id = `ct_${crypto.randomBytes(8).toString('hex')}`;
    const [row] = await tx
      .insert(s.creditTransactions)
      .values({
        id,
        organizationId: input.organizationId,
        walletId: input.organizationId,
        kind: input.kind ?? 'grant',
        category: input.category,
        amount,
        balanceAfter,
        idempotencyKey: input.idempotencyKey,
        referenceType: input.referenceType ?? 'credit_lot',
        referenceId: input.referenceId ?? id,
        expiresAt: input.expiresAt ?? null,
        reason: input.reason,
        createdBy: input.actor ?? null,
      })
      .returning();
    await tx.update(s.creditWallets).set({ [field]: balanceAfter, updatedAt: new Date() }).where(eq(s.creditWallets.organizationId, input.organizationId));
    return {
      id: row.id,
      kind: row.kind,
      category: row.category,
      amount: row.amount,
      balanceAfter: row.balanceAfter,
      expiresAt: row.expiresAt,
      reason: row.reason,
      createdAt: row.createdAt,
    };
  });
}

/**
 * Debits credits inside a caller-owned transaction. Must run on `tx` so that the
 * wallet lock, lot lookups and debit rows are atomic with whatever the caller is
 * writing (for example a usage event and its meter aggregate). The idempotency
 * replay branch also reads the wallet on the same transaction so it can never
 * observe an out-of-band connection or deadlock against its own advisory lock.
 */
export async function consumeCreditsInTransaction(tx: typeof db, input: ConsumeCreditsInput): Promise<ConsumeCreditsResult> {
  const amount = Math.ceil(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Credit consumption amount must be positive.');
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`credits:${input.organizationId}`}))`);
  // Prefix matching is done with left() rather than LIKE so `_`/`%` in caller
  // idempotency keys cannot widen the replay lookup.
  const debitPrefix = `${input.idempotencyKey}:`;
  const prior = await tx
    .select()
    .from(s.creditTransactions)
    .where(
      and(
        eq(s.creditTransactions.organizationId, input.organizationId),
        sql`left(${s.creditTransactions.idempotencyKey}, ${debitPrefix.length}) = ${debitPrefix}`,
        sql`${s.creditTransactions.amount} < 0`,
      ),
    )
    .orderBy(asc(s.creditTransactions.createdAt), asc(s.creditTransactions.id));
  if (prior.length > 0) {
    await tx.insert(s.creditWallets).values({ organizationId: input.organizationId }).onConflictDoNothing();
    const [wallet] = await tx.select().from(s.creditWallets).where(eq(s.creditWallets.organizationId, input.organizationId)).limit(1);
    return {
      consumed: prior.reduce((sum, row) => sum + Math.abs(row.amount), 0),
      remaining: (wallet?.purchasedBalance ?? 0) + (wallet?.promotionalBalance ?? 0) + (wallet?.grantedBalance ?? 0),
      transactions: prior.map(toCreditTransactionView),
    };
  }
  await tx.insert(s.creditWallets).values({ organizationId: input.organizationId }).onConflictDoNothing();
  const [wallet] = await tx.select().from(s.creditWallets).where(eq(s.creditWallets.organizationId, input.organizationId)).limit(1).for('update');
  if (!wallet) throw new Error('Credit wallet not found.');
  const budgets = await applicableCreditBudgets(tx, input.organizationId, input.actorUserId, input.actorTeamId);
  const blockedBudget = budgets.find((budget) => budget.remaining < amount);
  if (blockedBudget) {
    throw new InsufficientCreditsError(
      `Credit budget exceeded: an applicable member or team budget has ${blockedBudget.remaining} credits remaining, but ${amount} are required. Ask an administrator to adjust the budget or purchase additional capacity.`,
    );
  }
  const total = wallet.purchasedBalance + wallet.promotionalBalance + wallet.grantedBalance;
  if (total < amount) {
    throw new InsufficientCreditsError(`Insufficient credits: ${total} available, ${amount} required.`);
  }
  const now = new Date();
  const lots = await tx
    .select()
    .from(s.creditTransactions)
    .where(
      and(
        eq(s.creditTransactions.organizationId, input.organizationId),
        or(isNull(s.creditTransactions.expiresAt), sql`${s.creditTransactions.expiresAt} > ${now}`),
        sql`${s.creditTransactions.amount} > 0`,
      ),
    )
    .orderBy(asc(s.creditTransactions.expiresAt), asc(s.creditTransactions.createdAt));
  const orderedLots = lots
    .filter((lot) => (CATEGORY_ORDER as string[]).includes(lot.category))
    .sort((a, b) => CATEGORY_ORDER.indexOf(a.category as CreditCategory) - CATEGORY_ORDER.indexOf(b.category as CreditCategory));
  let remainingToConsume = amount;
  const transactions: CreditTransactionView[] = [];
  for (const lot of orderedLots) {
    if (remainingToConsume <= 0) break;
    const consumedRows = await tx
      .select({ amount: s.creditTransactions.amount })
      .from(s.creditTransactions)
      .where(and(eq(s.creditTransactions.referenceId, lot.id), sql`${s.creditTransactions.amount} < 0`));
    const alreadyConsumed = consumedRows.reduce((sum, row) => sum + Math.abs(row.amount), 0);
    const available = Math.max(0, lot.amount - alreadyConsumed);
    if (available <= 0) continue;
    const take = Math.min(available, remainingToConsume);
    const category = lot.category as CreditCategory;
    const field = balanceField(category);
    const balanceAfter = wallet[field] - take;
    const rowId = `ct_${crypto.randomBytes(8).toString('hex')}`;
    const [row] = await tx
      .insert(s.creditTransactions)
      .values({
        id: rowId,
        organizationId: input.organizationId,
        walletId: input.organizationId,
        kind: 'consume',
        category,
        amount: -take,
        balanceAfter,
        idempotencyKey: `${input.idempotencyKey}:${lot.id}`,
        referenceType: 'credit_lot',
        referenceId: lot.id,
        expiresAt: lot.expiresAt,
        reason: input.reason ?? input.reference ?? 'Usage consumption',
      })
      .returning();
    wallet[field] = balanceAfter;
    await tx.update(s.creditWallets).set({ [field]: balanceAfter, updatedAt: new Date() }).where(eq(s.creditWallets.organizationId, input.organizationId));
    await recognizeCreditConsumptionInTransaction(tx as unknown as LedgerTransaction, {
      organizationId: input.organizationId,
      creditTransactionId: lot.id,
      creditsConsumed: take,
      debitTransactionId: row.id,
    });
    transactions.push(toCreditTransactionView(row));
    remainingToConsume -= take;
  }
  if (remainingToConsume > 0) {
    throw new InsufficientCreditsError(`Insufficient usable credits: ${amount - remainingToConsume} available, ${amount} required.`);
  }
  if (budgets.length > 0) {
    await tx.insert(s.creditAllocationUsages).values(
      budgets.map((budget) => ({
        id: `cau_${crypto.randomBytes(8).toString('hex')}`,
        organizationId: input.organizationId,
        allocationId: budget.allocationId,
        amount,
        idempotencyKey: input.idempotencyKey,
      })),
    );
  }
  return { consumed: amount, remaining: wallet.purchasedBalance + wallet.promotionalBalance + wallet.grantedBalance, transactions };
}

export async function consumeCredits(input: ConsumeCreditsInput): Promise<ConsumeCreditsResult> {
  return db.transaction((tx) => consumeCreditsInTransaction(tx, input));
}

/**
 * Reverses the credit debits recorded for a usage event. Used when a reserved
 * usage event is released: each original debit becomes a new positive credit lot
 * in the same category with the same expiry. Idempotent per (usage event, debit
 * row) via the `refund:<eventId>:<debitId>` idempotency key, so a replayed
 * release can never mint credits twice.
 */
export async function refundUsageCreditsInTransaction(tx: typeof db, input: RefundUsageCreditsInput): Promise<number> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`credits:${input.organizationId}`}))`);
  // Releasing the usage releases the corresponding user/team budget consumption
  // in the same transaction. The unique usage key makes a repeated release a
  // no-op, and a later usage reusing the key can be charged to the budget again.
  await tx
    .delete(s.creditAllocationUsages)
    .where(and(
      eq(s.creditAllocationUsages.organizationId, input.organizationId),
      eq(s.creditAllocationUsages.idempotencyKey, `usage:${input.usageIdempotencyKey}`),
    ));
  const debitPrefix = `usage:${input.usageIdempotencyKey}:`;
  const debits = await tx
    .select()
    .from(s.creditTransactions)
    .where(
      and(
        eq(s.creditTransactions.organizationId, input.organizationId),
        sql`left(${s.creditTransactions.idempotencyKey}, ${debitPrefix.length}) = ${debitPrefix}`,
        sql`${s.creditTransactions.amount} < 0`,
      ),
    )
    .orderBy(asc(s.creditTransactions.createdAt), asc(s.creditTransactions.id));
  if (debits.length === 0) return 0;
  const existing = await tx
    .select({ idempotencyKey: s.creditTransactions.idempotencyKey })
    .from(s.creditTransactions)
    .where(
      and(
        eq(s.creditTransactions.organizationId, input.organizationId),
        eq(s.creditTransactions.referenceType, 'usage_event'),
        eq(s.creditTransactions.referenceId, input.usageEventId),
      ),
    );
  const alreadyRefunded = new Set(existing.map((row) => row.idempotencyKey));
  await tx.insert(s.creditWallets).values({ organizationId: input.organizationId }).onConflictDoNothing();
  const [wallet] = await tx.select().from(s.creditWallets).where(eq(s.creditWallets.organizationId, input.organizationId)).limit(1).for('update');
  if (!wallet) throw new Error('Credit wallet not found.');
  let refunded = 0;
  for (const debit of debits) {
    const key = `refund:${input.usageEventId}:${debit.id}`;
    if (alreadyRefunded.has(key)) continue;
    const category = debit.category as CreditCategory;
    if (!CATEGORY_ORDER.includes(category)) continue;
    const refundAmount = Math.abs(debit.amount);
    if (refundAmount <= 0) continue;
    const field = balanceField(category);
    const balanceAfter = wallet[field] + refundAmount;
    const refundLotId = `ct_${crypto.randomBytes(8).toString('hex')}`;
    await tx.insert(s.creditTransactions).values({
      id: refundLotId,
      organizationId: input.organizationId,
      walletId: input.organizationId,
      kind: 'refund',
      category,
      amount: refundAmount,
      balanceAfter,
      idempotencyKey: key,
      referenceType: 'usage_event',
      referenceId: input.usageEventId,
      expiresAt: debit.expiresAt,
      reason: input.reason ?? `Released usage reservation ${input.usageEventId}`,
    });
    wallet[field] = balanceAfter;
    await tx.update(s.creditWallets).set({ [field]: balanceAfter, updatedAt: new Date() }).where(eq(s.creditWallets.organizationId, input.organizationId));
    await reverseCreditRecognitionForRefundInTransaction(tx as unknown as LedgerTransaction, {
      organizationId: input.organizationId,
      originalCreditTransactionId: debit.referenceId,
      refundCreditTransactionId: refundLotId,
      creditsRefunded: refundAmount,
      debitTransactionId: debit.id,
    });
    refunded += refundAmount;
  }
  return refunded;
}

export async function expireCredits(now: Date = new Date()): Promise<number> {
  return db.transaction(async (tx) => {
    const lots = await tx
      .select()
      .from(s.creditTransactions)
      .where(
        and(
          sql`${s.creditTransactions.amount} > 0`,
          sql`${s.creditTransactions.expiresAt} IS NOT NULL`,
          sql`${s.creditTransactions.expiresAt} <= ${now}`,
          sql`${s.creditTransactions.kind} <> 'expire'`,
        ),
      );
    let expired = 0;
    for (const lot of lots) {
      const priorExpire = await tx
        .select({ id: s.creditTransactions.id })
        .from(s.creditTransactions)
        .where(and(eq(s.creditTransactions.referenceId, lot.id), eq(s.creditTransactions.kind, 'expire')))
        .limit(1);
      if (priorExpire.length > 0) continue;
      const consumedRows = await tx
        .select({ amount: s.creditTransactions.amount })
        .from(s.creditTransactions)
        .where(and(eq(s.creditTransactions.referenceId, lot.id), sql`${s.creditTransactions.amount} < 0`));
      const alreadyConsumed = consumedRows.reduce((sum, row) => sum + Math.abs(row.amount), 0);
      const remaining = Math.max(0, lot.amount - alreadyConsumed);
      if (remaining <= 0) continue;
      const category = lot.category as CreditCategory;
      const field = balanceField(category);
      const [wallet] = await tx.select().from(s.creditWallets).where(eq(s.creditWallets.organizationId, lot.organizationId)).limit(1).for('update');
      if (!wallet) continue;
      const balanceAfter = Math.max(0, wallet[field] - remaining);
      const expireId = `ct_${crypto.randomBytes(8).toString('hex')}`;
      await tx.insert(s.creditTransactions).values({
        id: expireId,
        organizationId: lot.organizationId,
        walletId: lot.organizationId,
        kind: 'expire',
        category,
        amount: -remaining,
        balanceAfter,
        idempotencyKey: `expire:${lot.id}`,
        referenceType: 'credit_lot',
        referenceId: lot.id,
        expiresAt: lot.expiresAt,
        reason: 'Credit lot expired',
      });
      await tx.update(s.creditWallets).set({ [field]: balanceAfter, updatedAt: new Date() }).where(eq(s.creditWallets.organizationId, lot.organizationId));
      await recognizeCreditExpiryInTransaction(tx, {
        organizationId: lot.organizationId,
        creditTransactionId: lot.id,
        debitTransactionId: expireId,
      });
      expired += 1;
    }
    return expired;
  });
}

export async function listCreditPackages(): Promise<Array<typeof s.creditPackages.$inferSelect>> {
  return db.select().from(s.creditPackages).where(eq(s.creditPackages.active, true)).orderBy(s.creditPackages.sortOrder);
}

export async function getCreditPackage(packageId: string): Promise<typeof s.creditPackages.$inferSelect | null> {
  const [row] = await db.select().from(s.creditPackages).where(and(eq(s.creditPackages.id, packageId), eq(s.creditPackages.active, true))).limit(1);
  return row ?? null;
}
