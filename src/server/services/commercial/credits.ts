import crypto from 'node:crypto';
import { and, asc, eq, isNull, like, or, sql } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';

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

const CATEGORY_ORDER: CreditCategory[] = ['promotional', 'granted', 'purchased'];

function balanceField(category: CreditCategory): 'promotionalBalance' | 'grantedBalance' | 'purchasedBalance' {
  if (category === 'promotional') return 'promotionalBalance';
  if (category === 'granted') return 'grantedBalance';
  return 'purchasedBalance';
}

export async function getWallet(organizationId: string): Promise<CreditWalletView> {
  await db.insert(s.creditWallets).values({ organizationId }).onConflictDoNothing();
  const [wallet] = await db.select().from(s.creditWallets).where(eq(s.creditWallets.organizationId, organizationId)).limit(1);
  return {
    organizationId,
    purchasedBalance: wallet?.purchasedBalance ?? 0,
    promotionalBalance: wallet?.promotionalBalance ?? 0,
    grantedBalance: wallet?.grantedBalance ?? 0,
    currency: wallet?.currency ?? 'USD',
    totalBalance: (wallet?.purchasedBalance ?? 0) + (wallet?.promotionalBalance ?? 0) + (wallet?.grantedBalance ?? 0),
  };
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

export async function consumeCredits(input: {
  organizationId: string;
  amount: number;
  idempotencyKey: string;
  reference?: string;
  reason?: string;
}): Promise<{ consumed: number; remaining: number; transactions: CreditTransactionView[] }> {
  const amount = Math.ceil(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Credit consumption amount must be positive.');
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`credits:${input.organizationId}`}))`);
    const prior = await tx
      .select()
      .from(s.creditTransactions)
      .where(
        and(
          eq(s.creditTransactions.organizationId, input.organizationId),
          like(s.creditTransactions.idempotencyKey, `${input.idempotencyKey}:%`),
        ),
      );
    if (prior.length > 0) {
      const consumed = prior.reduce((sum, row) => sum + Math.abs(row.amount), 0);
      const wallet = await getWallet(input.organizationId);
      return {
        consumed,
        remaining: wallet.totalBalance,
        transactions: prior.map((row) => ({
          id: row.id,
          kind: row.kind,
          category: row.category,
          amount: row.amount,
          balanceAfter: row.balanceAfter,
          expiresAt: row.expiresAt,
          reason: row.reason,
          createdAt: row.createdAt,
        })),
      };
    }
    await tx.insert(s.creditWallets).values({ organizationId: input.organizationId }).onConflictDoNothing();
    const [wallet] = await tx.select().from(s.creditWallets).where(eq(s.creditWallets.organizationId, input.organizationId)).limit(1).for('update');
    if (!wallet) throw new Error('Credit wallet not found.');
    const total = wallet.purchasedBalance + wallet.promotionalBalance + wallet.grantedBalance;
    if (total < amount) {
      const error = new Error(`Insufficient credits: ${total} available, ${amount} required.`);
      Object.assign(error, { status: 402, code: 'INSUFFICIENT_CREDITS' });
      throw error;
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
      transactions.push({
        id: row.id,
        kind: row.kind,
        category: row.category,
        amount: row.amount,
        balanceAfter: row.balanceAfter,
        expiresAt: row.expiresAt,
        reason: row.reason,
        createdAt: row.createdAt,
      });
      remainingToConsume -= take;
    }
    if (remainingToConsume > 0) {
      const error = new Error('Credit lots were insufficient after concurrency check.');
      Object.assign(error, { status: 402, code: 'INSUFFICIENT_CREDITS' });
      throw error;
    }
    return { consumed: amount, remaining: wallet.purchasedBalance + wallet.promotionalBalance + wallet.grantedBalance, transactions };
  });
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
      await tx.insert(s.creditTransactions).values({
        id: `ct_${crypto.randomBytes(8).toString('hex')}`,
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
