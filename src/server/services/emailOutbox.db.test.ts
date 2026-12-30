import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { pool } from '../../db/index.ts';
import { claimEmailBatch, deliverClaimedEmail } from './emailOutbox.ts';
import type { EmailDelivery } from './emailTransport.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';
const label = `test:outbox:${Date.now()}`;

async function insertRow(id: string, maxAttempts = 5): Promise<void> {
  await pool.query(
    `INSERT INTO email_outbox (id, label, recipient, subject, html_body, max_attempts)
     VALUES ($1, $2, 'nobody@example.com', 'Subject', '<p>Body</p>', $3)`,
    [id, label, maxAttempts],
  );
}

test(
  'email outbox claims a row once, retries transient failures, and dead-letters permanent ones (CR-015)',
  { skip: !dbTestsEnabled },
  async () => {
    const ids = [`eml_test_${Date.now()}_a`, `eml_test_${Date.now()}_b`, `eml_test_${Date.now()}_c`];
    try {
      await insertRow(ids[0]);
      await insertRow(ids[1], 1);
      await insertRow(ids[2]);

      const firstClaim = await claimEmailBatch(10, label);
      assert.equal(firstClaim.length, 3);
      assert.equal((await claimEmailBatch(10, label)).length, 0);

      const rowA = firstClaim.find((row) => row.id === ids[0]);
      const rowB = firstClaim.find((row) => row.id === ids[1]);
      const rowC = firstClaim.find((row) => row.id === ids[2]);
      assert.ok(rowA);
      assert.ok(rowB);
      assert.ok(rowC);

      const retryableFailure: EmailDelivery = {
        ok: false,
        statusCode: 503,
        retryable: true,
        error: 'provider unavailable',
        providerMessageId: null,
      };
      assert.equal(await deliverClaimedEmail(rowA, async () => retryableFailure), 'retry');
      const afterRetry = await pool.query(
        'SELECT status, attempts FROM email_outbox WHERE id = $1',
        [rowA!.id],
      );
      assert.equal(afterRetry.rows[0].status, 'pending');
      assert.equal(Number(afterRetry.rows[0].attempts), 1);

      assert.equal(await deliverClaimedEmail(rowB, async () => retryableFailure), 'dead');
      assert.equal(
        (await pool.query('SELECT status FROM email_outbox WHERE id = $1', [rowB!.id])).rows[0]
          .status,
        'dead_letter',
      );

      const permanentFailure: EmailDelivery = {
        ok: false,
        statusCode: 422,
        retryable: false,
        error: 'invalid recipient',
        providerMessageId: null,
      };
      assert.equal(await deliverClaimedEmail(rowC, async () => permanentFailure), 'dead');

      // Success path on a new row.
      const successId = `${ids[0]}_ok`;
      await insertRow(successId);
      const [successRow] = await claimEmailBatch(50, label);
      assert.ok(successRow);
      assert.equal(
        await deliverClaimedEmail(successRow!, async () => ({
          ok: true,
          statusCode: 200,
          retryable: false,
          error: '',
          providerMessageId: 're_test',
        })),
        'sent',
      );
      const sent = await pool.query(
        'SELECT status, provider_message_id FROM email_outbox WHERE id = $1',
        [successId],
      );
      assert.equal(sent.rows[0].status, 'sent');
      assert.equal(sent.rows[0].provider_message_id, 're_test');
    } finally {
      await pool.query('DELETE FROM email_outbox WHERE label = $1', [label]);
    }
  },
);
