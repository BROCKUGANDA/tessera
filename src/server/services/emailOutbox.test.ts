import assert from 'node:assert/strict';
import test from 'node:test';
import { enqueueEmail, outboxBackoffSeconds, encryptOutboxBody, decryptOutboxBody } from './emailOutbox.ts';

test('email outbox retry backoff grows and caps (CR-015)', () => {
  assert.equal(outboxBackoffSeconds(1), 60);
  assert.equal(outboxBackoffSeconds(2), 300);
  assert.equal(outboxBackoffSeconds(3), 1800);
  assert.equal(outboxBackoffSeconds(4), 7200);
  assert.equal(outboxBackoffSeconds(5), 21600);
  assert.equal(outboxBackoffSeconds(99), 21600);
});

test('enqueueEmail is a no-op when the provider key is not configured (CR-015)', async () => {
  const previous = process.env['RESEND_API_KEY'];
  delete process.env['RESEND_API_KEY'];
  try {
    const result = await enqueueEmail({
      label: 'test',
      to: 'nobody@example.com',
      subject: 'Test',
      html: '<p>Test</p>',
    });
    assert.equal(result, false);
  } finally {
    if (previous === undefined) delete process.env['RESEND_API_KEY'];
    else process.env['RESEND_API_KEY'] = previous;
  }
});

test('email outbox bodies are encrypted with row/part AAD and fail closed on tamper or cross-row move', () => {
  const savedDataKey = process.env['DATA_ENCRYPTION_KEY'];
  const savedWebhookKey = process.env['WEBHOOK_SECRET_ENCRYPTION_KEY'];
  process.env['DATA_ENCRYPTION_KEY'] = 'unit-test-data-key-0123456789abcdef0123456789';
  delete process.env['WEBHOOK_SECRET_ENCRYPTION_KEY'];
  try {
    const html = '<p>Reset link: https://tessera.aiazimara.com/reset?token=secret-token</p>';
    const cipher = encryptOutboxBody(html, 'eml_test_1', 'html');
    assert.ok(cipher && cipher.startsWith('enc:v2:'));
    assert.ok(!cipher!.includes('secret-token'));
    assert.equal(decryptOutboxBody(cipher, 'eml_test_1', 'html'), html);
    assert.throws(() => decryptOutboxBody(cipher, 'eml_test_2', 'html'), 'row-id AAD must bind ciphertext to its row');
    assert.throws(() => decryptOutboxBody(cipher, 'eml_test_1', 'text'), 'part AAD must bind html vs text');
    assert.throws(() => decryptOutboxBody(`${cipher!.slice(0, -2)}xx`, 'eml_test_1', 'html'));
    // Legacy plaintext rows remain readable until backfilled.
    assert.equal(decryptOutboxBody('<p>legacy</p>', 'eml_old', 'html'), '<p>legacy</p>');
    assert.equal(encryptOutboxBody('', 'eml_empty', 'text'), null);
    assert.equal(decryptOutboxBody(null, 'eml_empty', 'text'), null);
  } finally {
    if (savedDataKey === undefined) delete process.env['DATA_ENCRYPTION_KEY'];
    else process.env['DATA_ENCRYPTION_KEY'] = savedDataKey;
    if (savedWebhookKey === undefined) delete process.env['WEBHOOK_SECRET_ENCRYPTION_KEY'];
    else process.env['WEBHOOK_SECRET_ENCRYPTION_KEY'] = savedWebhookKey;
  }
});
