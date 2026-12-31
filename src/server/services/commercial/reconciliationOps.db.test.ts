import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq, like } from 'drizzle-orm';
import { withSystemDb } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';
import { alertOnReconciliationRun } from './paystackReconciliation.ts';
import { purgeOldReconciliationRuns, runScheduledReconciliation } from './reconciliationOps.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

test('retention purge deletes aged runs but always keeps the latest per provider', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const providerMain = `testrecon-${suffix}`;
  const providerSolo = `testrecon-solo-${suffix}`;
  const now = new Date('2027-06-01T12:00:00.000Z');
  const runIds = [`recon_ops_old1_${suffix}`, `recon_ops_old2_${suffix}`, `recon_ops_recent_${suffix}`, `recon_ops_solo_${suffix}`];
  const insertRun = (id: string, provider: string, reconciledAt: string) => withSystemDb(async (sys) => {
    await sys.insert(s.providerReconciliationRuns).values({
      id,
      provider,
      windowFrom: new Date('2027-01-01T00:00:00.000Z'),
      windowTo: new Date('2027-02-01T00:00:00.000Z'),
      reconciledAt: new Date(reconciledAt),
      reconciled: true,
      localSettled: 0,
      remoteSettled: 0,
      matched: 0,
      feeComparable: 0,
      feeUnknown: 0,
      summary: { mismatches: [] },
      createdBy: 'reconciliationOps.db.test',
    });
  });
  try {
    await insertRun(runIds[0] as string, providerMain, '2027-01-01T00:00:00.000Z'); // ~151d before `now`
    await insertRun(runIds[1] as string, providerMain, '2027-02-15T00:00:00.000Z'); // ~106d before `now`
    await insertRun(runIds[2] as string, providerMain, '2027-05-20T00:00:00.000Z'); // recent + latest for providerMain
    await insertRun(runIds[3] as string, providerSolo, '2026-01-01T00:00:00.000Z'); // ancient, but the ONLY run for its provider

    const deleted = await purgeOldReconciliationRuns(now, 90);
    assert.ok(deleted >= 2, 'at least the two aged non-latest runs are purged');
    const remaining = await withSystemDb(async (sys) => {
      const byId = new Map<string, boolean>();
      for (const id of runIds) {
        const [row] = await sys.select({ id: s.providerReconciliationRuns.id }).from(s.providerReconciliationRuns).where(eq(s.providerReconciliationRuns.id, id)).limit(1);
        byId.set(id, Boolean(row));
      }
      return byId;
    });
    assert.equal(remaining.get(runIds[0] as string), false, 'aged run purged');
    assert.equal(remaining.get(runIds[1] as string), false, 'aged run purged');
    assert.equal(remaining.get(runIds[2] as string), true, 'recent/latest run retained');
    assert.equal(remaining.get(runIds[3] as string), true, 'sole run for a provider is never purged');
  } finally {
    await withSystemDb(async (sys) => {
      await sys.delete(s.providerReconciliationRuns).where(like(s.providerReconciliationRuns.id, `recon_ops_%_${suffix}`));
    }).catch(() => undefined);
  }
});

test('mismatch alerting records exactly one deduped high-severity event per run', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const runId = `recon_ops_alert_${suffix}`;
  try {
    await withSystemDb(async (sys) => {
      await sys.insert(s.providerReconciliationRuns).values({
        id: runId,
        provider: 'paystack',
        windowFrom: new Date('2027-01-01T00:00:00.000Z'),
        windowTo: new Date('2027-02-01T00:00:00.000Z'),
        reconciledAt: new Date('2027-02-02T00:00:00.000Z'),
        reconciled: false,
        localSettled: 3,
        remoteSettled: 3,
        matched: 2,
        feeComparable: 0,
        feeUnknown: 2,
        summary: { mismatches: [{ reference: 'ref-x', type: 'amount_mismatch' }] },
        createdBy: 'reconciliationOps.db.test',
      });
    });
    assert.equal(await alertOnReconciliationRun(runId), true, 'first alert records an event');
    assert.equal(await alertOnReconciliationRun(runId), false, 'second alert is deduped');
    const events = await withSystemDb(async (sys) => sys
      .select({ id: s.securityEvents.id, severity: s.securityEvents.severity, eventType: s.securityEvents.eventType })
      .from(s.securityEvents)
      .where(and(eq(s.securityEvents.eventType, 'provider_reconciliation_mismatch'), like(s.securityEvents.summary, `%${runId}%`))));
    assert.equal(events.length, 1);
    assert.equal(events[0]?.severity, 'high');
  } finally {
    await withSystemDb(async (sys) => {
      await sys.delete(s.securityEvents).where(like(s.securityEvents.summary, `%${runId}%`));
      await sys.delete(s.providerReconciliationRuns).where(eq(s.providerReconciliationRuns.id, runId));
    }).catch(() => undefined);
  }
});

test('scheduled reconciliation stays disabled unless explicitly enabled', { skip: !dbTestsEnabled }, async () => {
  const result = await runScheduledReconciliation(new Date('2027-06-01T12:00:00.000Z'), {});
  assert.deepEqual(result, { ran: false, reason: 'disabled' });
});
