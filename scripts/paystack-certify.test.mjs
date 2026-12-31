import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  assertEvidenceSafe,
  buildEvidence,
  certifyModeGuard,
  classifyPaystackKey,
  createCells,
  formatCellLines,
  recordCell,
  redactEmail,
  redactReference,
  scrubText,
  signPaystackWebhookReplay,
  summarizeCells,
} from './lib/paystackCertify.mjs';

test('certification only accepts test-mode Paystack keys', () => {
  assert.equal(classifyPaystackKey('sk_test_abcdefghij'), 'test');
  assert.equal(classifyPaystackKey('sk_live_abcdefghij'), 'live');
  assert.equal(classifyPaystackKey(''), 'missing');
  assert.equal(classifyPaystackKey('short'), 'missing');
  assert.equal(certifyModeGuard('sk_test_abcdefghij').allowed, true);
  const live = certifyModeGuard('sk_live_abcdefghij');
  assert.equal(live.allowed, false);
  assert.match(live.reason, /live Paystack key/i);
  assert.equal(certifyModeGuard('').allowed, false);
});

test('evidence identifiers and text are redacted', () => {
  const ref = redactReference('TSR-TEST-ABC123');
  assert.match(ref, /^ref:[0-9a-f]{12}$/);
  assert.ok(!ref.includes('TSR-TEST-ABC123'));
  assert.equal(redactReference('TSR-TEST-ABC123'), ref);
  assert.match(redactEmail('Owner@Example.com'), /^email:[0-9a-f]{12}$/);
  const scrubbed = scrubText('key sk_test_abcdef123456 secret whsec_abc123456789 mail ops@example.com header Bearer tok_abc123');
  assert.ok(!scrubbed.includes('sk_test_abcdef123456'));
  assert.ok(!scrubbed.includes('whsec_abc123456789'));
  assert.ok(!scrubbed.includes('ops@example.com'));
  assert.ok(!scrubbed.includes('tok_abc123'));
  assert.match(scrubbed, /\[redacted-secret\]/);
  assert.match(scrubbed, /\[redacted-email\]/);
  assert.match(scrubbed, /\[redacted-token\]/);
});

test('matrix cells distinguish passes from manual-required steps', () => {
  const cells = createCells();
  assert.equal(cells.length, 14);
  assert.ok(cells.every((cell) => cell.status === 'not-run'));
  recordCell(cells, 'S5-01', 'passed', 'initialized');
  recordCell(cells, 'S5-11', 'manual-required', 'dashboard');
  recordCell(cells, 'S5-07', 'failed', 'webhook email ops@example.com');
  assert.equal(cells.find((cell) => cell.id === 'S5-07').detail, 'webhook email [redacted-email]');
  assert.throws(() => recordCell(cells, 'S5-99', 'passed', 'x'));
  assert.throws(() => recordCell(cells, 'S5-01', 'ok', 'x'));

  const summary = summarizeCells(cells);
  assert.deepEqual(summary.counts, { passed: 1, failed: 1, manualRequired: 1, notRun: 11 });
  assert.deepEqual(summary.failedCellIds, ['S5-07']);
  assert.deepEqual(summary.manualCellIds, ['S5-11']);
  assert.equal(summary.hasFailures, true);
  assert.equal(formatCellLines(cells).length, 14);
});

test('evidence builder is test-mode only and refuses secret-shaped content', () => {
  const cells = createCells();
  recordCell(cells, 'S5-01', 'passed', 'ok');
  const evidence = buildEvidence({
    ranAt: '2026-12-31T00:00:00.000Z',
    keyKind: 'test',
    stagingHost: 'https://staging.example.com/base',
    cells,
  });
  assert.equal(evidence.mode, 'test');
  assert.equal(evidence.keyKind, 'test');
  assert.equal(evidence.stagingHost, 'staging.example.com');
  assert.equal(evidence.summary.hasFailures, false);
  assert.equal(assertEvidenceSafe(evidence), true);

  const leaked = buildEvidence({
    ranAt: '2026-12-31T00:00:00.000Z',
    keyKind: 'test',
    stagingHost: 'https://staging.example.com',
    cells: [{ id: 'S5-01', title: 'x', status: 'passed', detail: 'token sk_test_abcdef123456' }],
  });
  assert.throws(() => assertEvidenceSafe(leaked), /secret-shaped/);
});

test('webhook replay signs with the whsec scheme when configured, else the legacy secret-key scheme', () => {
  const body = JSON.stringify({ event: 'charge.success', data: { id: 1 } });
  const withWhsec = signPaystackWebhookReplay(body, {
    webhookSigningSecret: 'whsec_test_secret',
    secretKey: 'sk_test_key',
    timestampSeconds: 1767225600,
  });
  const expectedWhsec = crypto.createHmac('sha512', 'whsec_test_secret').update(`1767225600.${body}`).digest('hex');
  assert.equal(withWhsec['Paystack-Signature'], `t=1767225600,v1=${expectedWhsec}`);
  assert.equal(withWhsec['x-paystack-signature'], undefined);

  const legacy = signPaystackWebhookReplay(body, { secretKey: 'sk_test_key' });
  const expectedLegacy = crypto.createHmac('sha512', 'sk_test_key').update(body).digest('hex');
  assert.equal(legacy['x-paystack-signature'], expectedLegacy);
  assert.equal(legacy['Paystack-Signature'], undefined);

  assert.throws(() => signPaystackWebhookReplay(body, {}), /required/);
});
