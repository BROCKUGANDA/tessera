import assert from 'node:assert/strict';
import test from 'node:test';
import { enqueueEmail, outboxBackoffSeconds } from './emailOutbox.ts';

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
