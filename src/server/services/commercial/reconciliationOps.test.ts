import assert from 'node:assert/strict';
import test from 'node:test';
import { buildReconciliationMismatchCsv } from '../../../domain/financeReconciliation.ts';
import { reconciliationRetentionDays, shouldRunScheduledReconciliation } from './reconciliationOps.ts';

test('reconciliation retention defaults to 365 days and clamps to [30, 3650]', () => {
  assert.equal(reconciliationRetentionDays({}), 365);
  assert.equal(reconciliationRetentionDays({ RECONCILIATION_RUN_RETENTION_DAYS: '90' }), 90);
  assert.equal(reconciliationRetentionDays({ RECONCILIATION_RUN_RETENTION_DAYS: '5' }), 30);
  assert.equal(reconciliationRetentionDays({ RECONCILIATION_RUN_RETENTION_DAYS: '99999' }), 3650);
  assert.equal(reconciliationRetentionDays({ RECONCILIATION_RUN_RETENTION_DAYS: 'not-a-number' }), 365);
});

test('scheduled reconciliation runs at most once per UTC day and only when enabled with a secret', () => {
  const now = new Date('2027-03-15T12:00:00.000Z');
  assert.equal(shouldRunScheduledReconciliation({ enabled: false, secretPresent: true, lastRunAt: null, now }), false);
  assert.equal(shouldRunScheduledReconciliation({ enabled: true, secretPresent: false, lastRunAt: null, now }), false);
  assert.equal(shouldRunScheduledReconciliation({ enabled: true, secretPresent: true, lastRunAt: null, now }), true);
  assert.equal(shouldRunScheduledReconciliation({ enabled: true, secretPresent: true, lastRunAt: new Date('2027-03-15T01:00:00.000Z'), now }), false, 'already ran today');
  assert.equal(shouldRunScheduledReconciliation({ enabled: true, secretPresent: true, lastRunAt: new Date('2027-03-14T23:59:59.000Z'), now }), true, 'yesterday counts as a new day');
});

test('mismatch CSV export is spreadsheet-safe and complete', () => {
  const csv = buildReconciliationMismatchCsv({
    mismatches: [
      { reference: 'ref-amount', type: 'amount_mismatch', localAmountMinor: 1000, remoteAmountMinor: 999 },
      { reference: '=HYPERLINK("http://evil")', type: 'missing_in_ledger' },
      { reference: 'ref-fee', type: 'fee_mismatch', localFeeMinor: 50, remoteFeeMinor: 60 },
    ],
  });
  const lines = csv.split('\r\n');
  assert.equal(lines[0], 'reference,type,localAmountMinor,remoteAmountMinor,localCurrency,remoteCurrency,localFeeMinor,remoteFeeMinor');
  assert.equal(lines[1], 'ref-amount,amount_mismatch,1000,999,,,,');
  assert.ok(lines[2]?.startsWith('"\'=HYPERLINK'), `formula prefix must be neutralized, got: ${lines[2]}`);
  assert.equal(lines[3], 'ref-fee,fee_mismatch,,,,,50,60');
  assert.equal(buildReconciliationMismatchCsv({ mismatches: [] }), lines[0], 'empty run still exports a header-only CSV');
});
