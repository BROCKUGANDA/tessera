import crypto from 'node:crypto';
import PDFDocument from 'pdfkit';
import { and, desc, eq, like, sql } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';
import { calculateTax, type TaxConfiguration } from '../../../domain/commercial/tax.ts';
import { postLedgerEvent } from './ledger.ts';
import { createRevenueRecognitionScheduleInTransaction, resolveManualInvoiceServicePeriod, settleCreditNoteRecognitionInTransaction, type CreditNoteAllocationPolicy } from './revenueRecognition.ts';
import { getPaymentProvider } from './paystackProvider.ts';
import { REFUND_POLICY_ERROR, REFUNDS_ALLOWED } from '../../../domain/refundPolicy.ts';

export interface InvoiceItemInput {
  description: string;
  kind?: string;
  quantity?: number;
  unitAmountMinor: number;
  metadata?: Record<string, unknown>;
}

export interface CreateInvoiceInput {
  organizationId: string;
  subscriptionId?: string | null;
  periodStart: Date;
  periodEnd: Date;
  items: InvoiceItemInput[];
  currency: string;
  planName?: string;
  billingCycle?: string;
  dueAt?: Date | null;
  isDemo?: boolean;
}

function firstSequenceValue(result: unknown): number {
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    const row = result.rows[0];
    if (row && typeof row === 'object' && 'n' in row) {
      const n = Number(row.n);
      if (Number.isFinite(n)) return n;
    }
  }
  return Date.now() % 1_000_000;
}

export async function getTaxConfiguration(countryCode: string, region = ''): Promise<TaxConfiguration | null> {
  const rows = await db
    .select()
    .from(s.taxConfigurations)
    .where(and(eq(s.taxConfigurations.countryCode, countryCode.toUpperCase()), eq(s.taxConfigurations.active, true)))
    .orderBy(desc(s.taxConfigurations.effectiveFrom));
  const match = rows.find((r) => r.region === region) ?? rows.find((r) => r.region === '') ?? null;
  if (!match) return null;
  return {
    countryCode: match.countryCode,
    region: match.region,
    taxName: match.taxName,
    ratePercent: Number(match.ratePercent),
    inclusive: match.inclusive,
  };
}

export async function createInvoice(input: CreateInvoiceInput): Promise<typeof s.invoices.$inferSelect> {
  const subtotal = input.items.reduce((sum, item) => sum + Math.round(item.unitAmountMinor * (item.quantity ?? 1)), 0);
  return db.transaction(async (tx) => {
    const seq = firstSequenceValue(await tx.execute(sql`SELECT nextval('public.invoice_number_seq')::int AS n`));
    const year = new Date().getUTCFullYear();
    const invoiceNumber = `TSR-${year}-${String(seq).padStart(6, '0')}`;
    const [invoice] = await tx
      .insert(s.invoices)
      .values({
        id: `inv_${crypto.randomBytes(8).toString('hex')}`,
        organizationId: input.organizationId,
        invoiceNumber,
        amountUsd: Math.round(subtotal / 100),
        currency: input.currency.toUpperCase(),
        amountMinor: subtotal,
        planName: input.planName ?? input.items[0]?.description ?? 'Tessera subscription',
        billingCycle: input.billingCycle ?? 'monthly',
        status: 'draft',
        periodLabel: `${input.periodStart.toISOString().slice(0, 10)} to ${input.periodEnd.toISOString().slice(0, 10)}`,
        subtotalMinor: subtotal,
        amountDueMinor: subtotal,
        servicePeriodStart: input.periodStart,
        servicePeriodEnd: input.periodEnd,
        dueAt: input.dueAt ?? null,
        isDemo: Boolean(input.isDemo),
      })
      .returning();
    if (input.items.length > 0) {
      await tx.insert(s.invoiceItems).values(
        input.items.map((item) => ({
          id: `invi_${crypto.randomBytes(8).toString('hex')}`,
          invoiceId: invoice.id,
          description: item.description,
          kind: item.kind ?? 'plan',
          quantity: String(item.quantity ?? 1),
          unitAmountMinor: Math.round(item.unitAmountMinor),
          amountMinor: Math.round(item.unitAmountMinor * (item.quantity ?? 1)),
          metadata: item.metadata ?? {},
        })),
      );
    }
    return invoice;
  });
}

export async function issueInvoice(invoiceId: string, taxConfig?: TaxConfiguration | null): Promise<typeof s.invoices.$inferSelect> {
  return db.transaction(async (tx) => {
    const [invoice] = await tx.select().from(s.invoices).where(eq(s.invoices.id, invoiceId)).limit(1).for('update');
    if (!invoice) throw new Error('Invoice not found.');
    if (invoice.status !== 'draft') return invoice;
    const items = await tx.select().from(s.invoiceItems).where(eq(s.invoiceItems.invoiceId, invoiceId));
    const subtotal = items.length > 0
      ? items.reduce((sum, item) => sum + Number(item.amountMinor), 0)
      : Number(invoice.subtotalMinor || invoice.amountMinor);
    const tax = calculateTax(subtotal, taxConfig ?? null);
    const now = new Date();
    const [updated] = await tx
      .update(s.invoices)
      .set({
        subtotalMinor: tax.subtotalMinor,
        taxMinor: tax.taxMinor,
        amountMinor: tax.totalMinor,
        amountDueMinor: tax.totalMinor,
        amountUsd: Math.round(tax.totalMinor / 100),
        status: 'issued',
        issuedAt: now,
        updatedAt: now,
      })
      .where(eq(s.invoices.id, invoiceId))
      .returning();
    await postLedgerEvent({
      organizationId: updated.organizationId,
      referenceType: 'invoice',
      referenceId: updated.id,
      currency: updated.currency,
      idempotencyKey: `invoice-issued:${updated.id}`,
      entries: [
        { account: 'accounts_receivable', debitMinor: Number(updated.amountMinor), description: `Invoice ${updated.invoiceNumber} issued` },
        { account: 'deferred_revenue', creditMinor: Number(updated.subtotalMinor), description: `Deferred revenue ${updated.invoiceNumber}` },
        { account: 'tax_payable', creditMinor: Number(updated.taxMinor), description: `Tax on ${updated.invoiceNumber}` },
      ],
    }, tx);
    // Manual invoices defer their subtotal at issue (above) but previously
    // had no recognition schedule, so the deferred balance could never be
    // released to revenue or cleared unearned-first by a credit note.
    // Create the schedule in the same transaction, mirroring subscription
    // invoices; demo invoices stay schedule-free like subscription demos.
    if (!updated.isDemo) {
      const period = resolveManualInvoiceServicePeriod(updated, now);
      await createRevenueRecognitionScheduleInTransaction(tx, {
        organizationId: updated.organizationId,
        invoiceId: updated.id,
        subscriptionId: null,
        currency: updated.currency,
        totalDeferredMinor: Number(updated.subtotalMinor),
        periodStart: period.periodStart,
        periodEnd: period.periodEnd,
      });
    }
    return updated;
  });
}

export async function recordPayment(input: {
  invoiceId: string;
  amountMinor: number;
  providerReference: string;
  feeMinor?: number;
  paidAt?: Date;
}): Promise<typeof s.invoices.$inferSelect> {
  const amount = Math.max(0, Math.round(input.amountMinor));
  const fee = Math.max(0, Math.round(input.feeMinor ?? 0));
  return db.transaction(async (tx) => {
    const [invoice] = await tx.select().from(s.invoices).where(eq(s.invoices.id, input.invoiceId)).limit(1).for('update');
    if (!invoice) throw new Error('Invoice not found.');
    // This payment reference is already represented in the ledger. Repeated
    // verification/webhook delivery must not increment paid totals again.
    if (amount > 0) {
      const alreadyPosted = await tx
        .select({ id: s.financialLedgerEntries.id })
        .from(s.financialLedgerEntries)
        .where(
          and(
            eq(s.financialLedgerEntries.organizationId, invoice.organizationId),
            like(s.financialLedgerEntries.idempotencyKey, `payment:${input.providerReference}:%`),
          ),
        )
        .limit(1);
      if (alreadyPosted.length > 0) return invoice;
    }
    const paid = Number(invoice.amountPaidMinor) + amount;
    const due = Math.max(0, Number(invoice.amountMinor) - paid);
    const status = due === 0 ? 'paid' : paid > 0 ? 'partially_paid' : invoice.status;
    const [updated] = await tx
      .update(s.invoices)
      .set({
        amountPaidMinor: paid,
        amountDueMinor: due,
        status,
        paidAt: due === 0 ? (input.paidAt ?? new Date()) : invoice.paidAt,
        paystackReference: input.providerReference,
        updatedAt: new Date(),
      })
      .where(eq(s.invoices.id, invoice.id))
      .returning();
    if (amount > 0) {
      await postLedgerEvent({
        organizationId: updated.organizationId,
        referenceType: 'payment',
        referenceId: input.providerReference,
        currency: updated.currency,
        idempotencyKey: `payment:${input.providerReference}`,
        entries: [
          { account: 'cash', debitMinor: Math.max(0, amount - fee), description: `Payment ${input.providerReference}` },
          { account: 'provider_fees', debitMinor: fee, description: `Provider fee ${input.providerReference}` },
          { account: 'accounts_receivable', creditMinor: amount, description: `Settlement ${updated.invoiceNumber}` },
        ],
      }, tx);
    }
    return updated;
  });
}

export interface IssueCreditNoteInput {
  invoiceId: string;
  amountMinor: number;
  reason: string;
  actor?: string | null;
  sourceRef?: string | null;
  /**
   * 'standard' (default) for cash refunds/disputes; 'goodwill' for ex-gratia
   * credits where service continues unchanged (service portion to the
   * refunds contra account, recognition schedule untouched).
   */
  allocationPolicy?: CreditNoteAllocationPolicy;
}

export async function issueCreditNote(input: IssueCreditNoteInput): Promise<typeof s.creditNotes.$inferSelect> {
  return db.transaction((tx) => issueCreditNoteInTransaction(tx, input));
}

export async function issueCreditNoteInTransaction(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], input: IssueCreditNoteInput): Promise<typeof s.creditNotes.$inferSelect> {
  const amount = Math.round(input.amountMinor);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Credit note amount must be positive.');
  const allocationPolicy: CreditNoteAllocationPolicy = input.allocationPolicy ?? 'standard';
  if (allocationPolicy !== 'standard' && allocationPolicy !== 'goodwill') throw new Error('Credit note allocation policy must be standard or goodwill.');
  const sourceRef = input.sourceRef?.trim() || null;
  const [invoice] = await tx.select().from(s.invoices).where(eq(s.invoices.id, input.invoiceId)).limit(1).for('update');
  if (!invoice) throw new Error('Invoice not found.');
  if (sourceRef) {
    const [existing] = await tx
      .select()
      .from(s.creditNotes)
      .where(and(eq(s.creditNotes.organizationId, invoice.organizationId), eq(s.creditNotes.sourceRef, sourceRef)))
      .limit(1);
    if (existing) {
      if (existing.invoiceId !== invoice.id || Number(existing.amountMinor) !== amount) {
        throw new Error('Credit note source reference was already used for a different correction.');
      }
      return existing;
    }
  }
  const priorNotes = await tx
    .select({ amountMinor: s.creditNotes.amountMinor })
    .from(s.creditNotes)
    .where(and(eq(s.creditNotes.organizationId, invoice.organizationId), eq(s.creditNotes.invoiceId, invoice.id)));
  const credited = priorNotes.reduce((sum, row) => sum + Number(row.amountMinor || 0), 0);
  const paid = Number(invoice.amountPaidMinor || invoice.amountMinor);
  const remaining = Math.max(0, paid - credited);
  if (amount > remaining) {
    throw new Error(`Credit note amount exceeds remaining creditable balance (${remaining} of ${paid} minor units remaining).`);
  }
  const settlement = await settleCreditNoteRecognitionInTransaction(tx, {
    invoice,
    amountMinor: amount,
    cumulativeCreditedBeforeMinor: credited,
    allocationPolicy,
  });
  const seq = firstSequenceValue(await tx.execute(sql`SELECT nextval('public.credit_note_number_seq')::int AS n`));
  const [row] = await tx
    .insert(s.creditNotes)
    .values({
      id: `cn_${crypto.randomBytes(8).toString('hex')}`,
      organizationId: invoice.organizationId,
      invoiceId: invoice.id,
      number: `CN-${new Date().getUTCFullYear()}-${String(seq).padStart(6, '0')}`,
      amountMinor: amount,
      currency: invoice.currency,
      reason: input.reason,
      status: 'issued',
      allocationPolicy,
      taxReversedMinor: settlement.taxReversedMinor,
      deferredReversedMinor: settlement.deferredReversedMinor,
      revenueReversedMinor: settlement.revenueReversedMinor,
      createdBy: input.actor ?? null,
      sourceRef,
    })
    .returning();
  const entries: Array<{ account: string; debitMinor?: number; creditMinor?: number; description?: string }> = [];
  if (settlement.taxReversedMinor > 0) {
    entries.push({ account: 'tax_payable', debitMinor: settlement.taxReversedMinor, description: `Tax reversed ${row.number}` });
  }
  if (settlement.deferredReversedMinor > 0) {
    entries.push({ account: 'deferred_revenue', debitMinor: settlement.deferredReversedMinor, description: `Unearned service refunded ${row.number}` });
  }
  if (settlement.earnedRevenueReversedMinor > 0) {
    entries.push({ account: 'subscription_revenue', debitMinor: settlement.earnedRevenueReversedMinor, description: `Earned revenue reversed ${row.number}` });
  }
  if (settlement.residualRevenueReversedMinor > 0) {
    entries.push({ account: 'refunds', debitMinor: settlement.residualRevenueReversedMinor, description: `Credit note ${row.number}` });
  }
  entries.push({ account: 'cash', creditMinor: amount, description: `Refund paid ${row.number}` });
  await postLedgerEvent({
    organizationId: invoice.organizationId,
    referenceType: 'credit_note',
    referenceId: row.id,
    currency: invoice.currency,
    idempotencyKey: `credit-note:${row.id}`,
    entries,
  }, tx);
  return row;
}

export async function requestRefund(input: {
  organizationId: string;
  invoiceId: string;
  amountMinor?: number;
  reason: string;
  idempotencyKey: string;
  actor?: string | null;
  isDemo?: boolean;
}): Promise<{ ok: boolean; status: number; message?: string; adjustmentId?: string }> {
  // No-refund policy: no app-initiated refunds, including operator refunds.
  // Provider-originated refunds still reconcile through the Paystack webhook
  // and finance-resolution paths; those paths do not call this function.
  if (!REFUNDS_ALLOWED) {
    return { ok: false, status: 403, message: REFUND_POLICY_ERROR };
  }
  // Request rows persist their idempotency key in paystack_event_id: the
  // provider's refund webhook only writes provider event ids ("wev_..."), so
  // this prefix cannot collide. A reservation (status=pending + refundreq: key)
  // is written BEFORE calling Paystack, so concurrent refund requests see each
  // other's outstanding amounts and cannot over-refund the paid total.
  const idempotencyRef = `refundreq:${input.idempotencyKey}`;
  type Outcome =
    | { kind: 'not_found' }
    | { kind: 'no_reference' }
    | { kind: 'already_requested'; adjustmentId: string; gatewayResponse: string }
    | { kind: 'fully_refunded' }
    | { kind: 'invalid_amount' }
    | { kind: 'exceeds'; remaining: number; paid: number }
    | { kind: 'reserved'; adjustmentId: string; amount: number; reference: string };

  const outcome: Outcome = await db.transaction(async (tx) => {
    const [invoice] = await tx
      .select()
      .from(s.invoices)
      .where(and(eq(s.invoices.id, input.invoiceId), eq(s.invoices.organizationId, input.organizationId)))
      .limit(1);
    if (!invoice) return { kind: 'not_found' };
    if (!invoice.paystackReference) return { kind: 'no_reference' };
    // Serialize all refund requests for this provider payment.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`refund:${input.organizationId}:${invoice.paystackReference}`}))`);
    const refundRows = await tx
      .select()
      .from(s.billingAdjustments)
      .where(and(eq(s.billingAdjustments.organizationId, input.organizationId), eq(s.billingAdjustments.reference, invoice.paystackReference), eq(s.billingAdjustments.kind, 'refund')));
    const sameKey = refundRows.find((row) => row.paystackEventId === idempotencyRef);
    if (sameKey && sameKey.status !== 'failed') {
      return { kind: 'already_requested', adjustmentId: sameKey.id, gatewayResponse: sameKey.gatewayResponse || '' };
    }
    const paid = Math.max(0, Number(invoice.amountPaidMinor || invoice.amountMinor));
    // Count provider-confirmed refunds plus our own pending reservations.
    // Provider "refund.pending" audit rows (pending + a wev_ event id) are not
    // counted because the processed event either reconciles a reservation or
    // arrives as its own processed row; counting both would double-count.
    const committed = refundRows
      .filter((row) => row.status === 'processed' || (row.status === 'pending' && (row.paystackEventId || '').startsWith('refundreq:')))
      .reduce((sum, row) => sum + Number(row.amountMinor || 0), 0);
    const remaining = Math.max(0, paid - committed);
    if (remaining <= 0) return { kind: 'fully_refunded' };
    const requested = input.amountMinor != null ? Math.round(input.amountMinor) : remaining;
    if (!Number.isFinite(requested) || requested <= 0) return { kind: 'invalid_amount' };
    if (requested > remaining) return { kind: 'exceeds', remaining, paid };
    const values = {
      status: 'pending',
      amountMinor: requested,
      reason: input.reason,
      gatewayResponse: 'Refund request in progress',
      updatedAt: new Date(),
    };
    if (sameKey) {
      const [revived] = await tx.update(s.billingAdjustments).set(values).where(eq(s.billingAdjustments.id, sameKey.id)).returning();
      return { kind: 'reserved', adjustmentId: revived.id, amount: requested, reference: invoice.paystackReference };
    }
    const [reservation] = await tx
      .insert(s.billingAdjustments)
      .values({
        id: `bad_${crypto.randomBytes(8).toString('hex')}`,
        organizationId: input.organizationId,
        reference: invoice.paystackReference,
        kind: 'refund',
        status: 'pending',
        amountMinor: requested,
        currency: invoice.currency,
        reason: input.reason,
        gatewayResponse: 'Refund request in progress',
        paystackEventId: idempotencyRef,
        isDemo: Boolean(input.isDemo),
      })
      .returning();
    return { kind: 'reserved', adjustmentId: reservation.id, amount: requested, reference: invoice.paystackReference };
  });

  if (outcome.kind === 'not_found') return { ok: false, status: 404, message: 'Invoice not found.' };
  if (outcome.kind === 'no_reference') return { ok: false, status: 400, message: 'This invoice has no provider payment reference to refund.' };
  if (outcome.kind === 'already_requested') {
    // A timeout is not a failed refund: the provider may have accepted it.
    // Replays must never send another refund, and the response must not imply
    // that the original request completed successfully.
    if (outcome.gatewayResponse.startsWith('Provider refund outcome unknown')) {
      return {
        ok: false,
        status: 409,
        adjustmentId: outcome.adjustmentId,
        message: 'Refund outcome is awaiting provider reconciliation; do not resubmit the refund.',
      };
    }
    return { ok: true, status: 200, adjustmentId: outcome.adjustmentId, message: 'Refund already requested.' };
  }
  if (outcome.kind === 'fully_refunded') return { ok: false, status: 400, message: 'This invoice has already been fully refunded.' };
  if (outcome.kind === 'invalid_amount') return { ok: false, status: 400, message: 'Refund amount must be positive.' };
  if (outcome.kind === 'exceeds') {
    return {
      ok: false,
      status: 400,
      message: `Refund amount exceeds the remaining refundable balance (${outcome.remaining} of ${outcome.paid} minor units remaining).`,
    };
  }

  const provider = getPaymentProvider('paystack');
  let result: Awaited<ReturnType<typeof provider.initiateRefund>>;
  try {
    result = await provider.initiateRefund({ reference: outcome.reference, amountMinor: outcome.amount, reason: input.reason });
  } catch (err) {
    // The provider call may have reached Paystack. Keep the reservation pending
    // (and counted against the refundable balance) so a retry cannot double-refund;
    // finance must reconcile before it is released.
    await db
      .update(s.billingAdjustments)
      .set({ gatewayResponse: `Provider refund outcome unknown; reconcile before retrying${err instanceof Error ? `: ${err.message.slice(0, 160)}` : ''}`, updatedAt: new Date() })
      .where(eq(s.billingAdjustments.id, outcome.adjustmentId))
      .catch(() => undefined);
    return { ok: false, status: 502, message: 'Provider refund outcome unknown; the request is recorded for reconciliation and will not be re-sent automatically.' };
  }
  if (!result.ok) {
    await db
      .update(s.billingAdjustments)
      .set({ status: 'failed', gatewayResponse: result.message || 'Provider refund rejected', updatedAt: new Date() })
      .where(eq(s.billingAdjustments.id, outcome.adjustmentId));
    return { ok: false, status: 502, message: result.message || 'Provider refund failed.' };
  }
  await db
    .update(s.billingAdjustments)
    .set({ gatewayResponse: result.reference || 'Provider refund initiated', updatedAt: new Date() })
    .where(eq(s.billingAdjustments.id, outcome.adjustmentId));
  return { ok: true, status: 202, adjustmentId: outcome.adjustmentId, message: 'Refund requested; provider confirmation pending.' };
}

export async function generateInvoicePdf(invoiceId: string, organizationId: string): Promise<Buffer> {
  const [invoice] = await db
    .select()
    .from(s.invoices)
    .where(and(eq(s.invoices.id, invoiceId), eq(s.invoices.organizationId, organizationId)))
    .limit(1);
  if (!invoice) throw new Error('Invoice not found.');
  const [org] = await db.select().from(s.organizations).where(eq(s.organizations.id, organizationId)).limit(1);
  const [profile] = await db.select().from(s.billingProfiles).where(eq(s.billingProfiles.organizationId, organizationId)).limit(1);
  const items = await db.select().from(s.invoiceItems).where(eq(s.invoiceItems.invoiceId, invoiceId));
  const notes = await db.select().from(s.creditNotes).where(eq(s.creditNotes.invoiceId, invoiceId));

  const doc = new PDFDocument({ size: 'A4', margin: 48 });
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const { promise: done, resolve, reject } = Promise.withResolvers<Buffer>();
  doc.on('end', () => resolve(Buffer.concat(chunks)));
  doc.on('error', reject);
  doc.fontSize(18).text('Tessera by AI Azimara', { continued: false });
  doc.fontSize(10).fillColor('#555555').text('Agentic Relationship Intelligence');
  doc.moveDown();
  doc.fillColor('#000000').fontSize(14).text(`Invoice ${invoice.invoiceNumber}`);
  doc.fontSize(10).text(`Status: ${invoice.status}`);
  doc.text(`Issued: ${invoice.issuedAt.toISOString().slice(0, 10)}`);
  if (invoice.dueAt) doc.text(`Due: ${invoice.dueAt.toISOString().slice(0, 10)}`);
  doc.moveDown();
  doc.fontSize(11).text('Bill to');
  doc.fontSize(10).text(profile?.legalName || org?.name || organizationId);
  if (profile?.addressLine) doc.text(profile.addressLine);
  if (profile?.city || profile?.country) doc.text([profile?.city, profile?.country].filter(Boolean).join(', '));
  if (profile?.taxId) doc.text(`Tax ID: ${profile.taxId}`);
  doc.moveDown();
  doc.fontSize(11).text('Line items');
  if (items.length === 0) {
    doc.fontSize(10).text(`${invoice.planName} (${invoice.billingCycle})`);
  } else {
    for (const item of items) {
      doc.fontSize(10).text(`${item.description} x${Number(item.quantity)} — ${(Number(item.amountMinor) / 100).toFixed(2)} ${invoice.currency}`);
    }
  }
  doc.moveDown();
  doc.fontSize(10).text(`Subtotal: ${(Number(invoice.subtotalMinor) / 100).toFixed(2)} ${invoice.currency}`);
  if (Number(invoice.discountMinor) > 0) doc.text(`Discount: -${(Number(invoice.discountMinor) / 100).toFixed(2)} ${invoice.currency}`);
  doc.text(`Tax: ${(Number(invoice.taxMinor) / 100).toFixed(2)} ${invoice.currency}`);
  doc.fontSize(12).text(`Total: ${(Number(invoice.amountMinor) / 100).toFixed(2)} ${invoice.currency}`);
  doc.fontSize(10).text(`Paid: ${(Number(invoice.amountPaidMinor) / 100).toFixed(2)} ${invoice.currency}`);
  doc.text(`Due: ${(Number(invoice.amountDueMinor) / 100).toFixed(2)} ${invoice.currency}`);
  if (notes.length > 0) {
    doc.moveDown().fontSize(11).text('Credit notes');
    for (const note of notes) doc.fontSize(10).text(`${note.number}: ${(Number(note.amountMinor) / 100).toFixed(2)} ${note.currency} — ${note.reason}`);
  }
  doc.moveDown().fontSize(8).fillColor('#777777').text('Generated by Tessera. Payment provider references are retained on the invoice record.');
  doc.end();
  return done;
}
