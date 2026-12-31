import crypto from 'node:crypto';
import { and, eq, like, sql } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';

export type LedgerTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface LedgerEntryInput {
  account: string;
  debitMinor?: number;
  creditMinor?: number;
  description?: string;
}

export interface PostLedgerInput {
  organizationId: string;
  referenceType: string;
  referenceId: string;
  currency: string;
  entries: LedgerEntryInput[];
  idempotencyKey: string;
}

function normalizeEntries(input: PostLedgerInput): Array<Required<LedgerEntryInput>> {
  return input.entries.map((entry) => ({
    account: entry.account,
    debitMinor: Math.max(0, Math.round(entry.debitMinor ?? 0)),
    creditMinor: Math.max(0, Math.round(entry.creditMinor ?? 0)),
    description: entry.description ?? '',
  }));
}

async function postInTransaction(tx: LedgerTransaction, input: PostLedgerInput, entries: Array<Required<LedgerEntryInput>>): Promise<number> {
  // A journal must be all-or-nothing even when two workers process the same
  // business event concurrently. The advisory lock closes the check-then-insert
  // race; the unique entry keys remain the final database guard.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`ledger:${input.organizationId}:${input.idempotencyKey}`}))`);
  const existing = await tx
    .select({ id: s.financialLedgerEntries.id })
    .from(s.financialLedgerEntries)
    .where(and(eq(s.financialLedgerEntries.organizationId, input.organizationId), like(s.financialLedgerEntries.idempotencyKey, `${input.idempotencyKey}:%`)))
    .limit(1);
  if (existing.length > 0) return 0;
  const rows = entries.map((entry, index) => ({
    id: `fled_${crypto.randomBytes(8).toString('hex')}`,
    organizationId: input.organizationId,
    account: entry.account,
    debitMinor: entry.debitMinor,
    creditMinor: entry.creditMinor,
    currency: input.currency.toUpperCase(),
    referenceType: input.referenceType,
    referenceId: input.referenceId,
    description: entry.description,
    idempotencyKey: `${input.idempotencyKey}:${index}`,
  }));
  await tx.insert(s.financialLedgerEntries).values(rows);
  return rows.length;
}

/**
 * Post one balanced journal. Pass the caller's transaction whenever the ledger
 * entry records a state change made in that transaction; otherwise a failure
 * can leave the invoice/payment/credit without its accounting entry.
 */
export async function postLedgerEvent(input: PostLedgerInput, existingTx?: LedgerTransaction): Promise<number> {
  const entries = normalizeEntries(input);
  if (entries.length === 0) throw new Error('Ledger event requires at least one entry.');
  const debit = entries.reduce((sum, e) => sum + e.debitMinor, 0);
  const credit = entries.reduce((sum, e) => sum + e.creditMinor, 0);
  if (debit !== credit) throw new Error(`Ledger event is not balanced: debit ${debit}, credit ${credit}.`);
  if (debit === 0 && credit === 0) return 0;
  if (existingTx) return postInTransaction(existingTx, input, entries);
  return db.transaction((tx) => postInTransaction(tx, input, entries));
}
