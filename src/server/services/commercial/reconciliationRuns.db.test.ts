import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import { withSystemDb } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

test('persisted reconciliation runs retain fee coverage and mismatch details for the admin finance view', { skip: !dbTestsEnabled }, async () => {
  const id = `recon_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const summary = {
    localSettled: 2,
    remoteSettled: 2,
    matched: 2,
    feeComparable: 1,
    feeUnknown: 1,
    mismatches: [{ reference: 'ref-fee', type: 'fee_evidence_missing', remoteFeeMinor: 170 }],
    transfers: { count: 1, totalMinor: 10000, currencies: { USD: 10000 } },
  };
  try {
    const row = await withSystemDb(async (sys) => {
      await sys.insert(s.providerReconciliationRuns).values({
        id,
        provider: 'paystack',
        windowFrom: new Date('2026-12-01T00:00:00.000Z'),
        windowTo: new Date('2026-12-31T00:00:00.000Z'),
        reconciledAt: new Date('2026-12-31T12:00:00.000Z'),
        reconciled: false,
        localSettled: 2,
        remoteSettled: 2,
        matched: 2,
        feeComparable: 1,
        feeUnknown: 1,
        summary,
        createdBy: 'reconcile-paystack CLI',
      });
      const [stored] = await sys.select().from(s.providerReconciliationRuns).where(eq(s.providerReconciliationRuns.id, id)).limit(1);
      return stored;
    });
    assert.equal(row.reconciled, false);
    assert.equal(row.feeComparable, 1);
    assert.equal(row.feeUnknown, 1);
    assert.deepEqual(row.summary, summary);
    assert.equal(row.windowFrom.toISOString(), '2026-12-01T00:00:00.000Z');
  } finally {
    await withSystemDb(async (sys) => {
      await sys.delete(s.providerReconciliationRuns).where(eq(s.providerReconciliationRuns.id, id));
    });
  }
});
