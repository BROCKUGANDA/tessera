import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { pool } from '../../db/index.ts';
import { sendWelcomeEmail } from './email.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

test(
  'sendWelcomeEmail enqueues the outbox row instead of calling the provider inline (CR-015)',
  { skip: !dbTestsEnabled },
  async () => {
    const previousKey = process.env['RESEND_API_KEY'];
    const previousFetch = globalThis.fetch;
    const recipient = `outbox-test-${Date.now()}@example.com`;
    process.env['RESEND_API_KEY'] = 're_test_key';
    globalThis.fetch = (async () => {
      throw new Error('provider must not be called from request code');
    }) as typeof fetch;
    try {
      const queued = await sendWelcomeEmail(recipient, 'Outbox Tester');
      assert.equal(queued, true);
      const { rows } = await pool.query(
        'SELECT status, label FROM email_outbox WHERE recipient = $1',
        [recipient],
      );
      assert.equal(rows.length, 1);
      assert.equal(rows[0].status, 'pending');
    } finally {
      globalThis.fetch = previousFetch;
      if (previousKey === undefined) delete process.env['RESEND_API_KEY'];
      else process.env['RESEND_API_KEY'] = previousKey;
      await pool.query('DELETE FROM email_outbox WHERE recipient = $1', [recipient]);
    }
  },
);
