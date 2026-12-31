import crypto from 'node:crypto';
import { pool } from '../../db/index.ts';
import { deliverEmail, emailApiKey, type EmailPayload } from './emailTransport.ts';
import { dataEncryptionConfigured, decryptDataAtRest, encryptDataAtRest, isDataAtRestEnvelope } from './fieldEncryption.ts';

export interface OutboxEmailInput extends EmailPayload {
  label: string;
}

const BACKOFF_SECONDS = [60, 300, 1800, 7200, 21600];
export const OUTBOX_HTML_PURPOSE = 'email-outbox-html';
export const OUTBOX_TEXT_PURPOSE = 'email-outbox-text';

function outboxAad(rowId: string, part: 'html' | 'text'): string {
  return `${rowId}:${part}`;
}

/** Encrypt an outbox body with the row id + part bound as AAD. Empty values stay empty. */
export function encryptOutboxBody(body: string | null | undefined, rowId: string, part: 'html' | 'text'): string | null {
  if (body == null || body === '') return null;
  if (!dataEncryptionConfigured()) return body;
  return encryptDataAtRest(body, part === 'html' ? OUTBOX_HTML_PURPOSE : OUTBOX_TEXT_PURPOSE, outboxAad(rowId, part));
}

/** Decrypt an outbox body; legacy plaintext rows (pre-encryption) pass through for migration. */
export function decryptOutboxBody(body: string | null | undefined, rowId: string, part: 'html' | 'text'): string | null {
  if (body == null || body === '') return body == null ? null : '';
  if (!isDataAtRestEnvelope(body)) return body; // legacy plaintext row; backfill script encrypts it
  return decryptDataAtRest(body, part === 'html' ? OUTBOX_HTML_PURPOSE : OUTBOX_TEXT_PURPOSE, outboxAad(rowId, part));
}

export function outboxBackoffSeconds(attempt: number): number {
  return BACKOFF_SECONDS[Math.min(Math.max(attempt - 1, 0), BACKOFF_SECONDS.length - 1)];
}

export async function enqueueEmail(input: OutboxEmailInput): Promise<boolean> {
  if (!emailApiKey()) return false;
  const id = `eml_${crypto.randomBytes(10).toString('hex')}`;
  try {
    const htmlBody = encryptOutboxBody(input.html, id, 'html');
    const textBody = input.text ? encryptOutboxBody(input.text, id, 'text') : null;
    if (htmlBody == null) return false;
    await pool.query(
      `INSERT INTO email_outbox (id, label, recipient, subject, html_body, text_body)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, input.label, input.to, input.subject, htmlBody, textBody],
    );
    return true;
  } catch (err) {
    console.error(`Email enqueue failed [${input.label}]:`, err instanceof Error ? err.message : err);
    return false;
  }
}

export interface ClaimedEmailRow {
  id: string;
  label: string;
  recipient: string;
  subject: string;
  html_body: string;
  text_body: string | null;
  attempts: number;
  max_attempts: number;
}

/**
 * Atomically claims up to `limit` due rows with FOR UPDATE SKIP LOCKED. A second
 * worker/instance cannot claim the same row until the lease expires or it is
 * returned to pending.
 */
export async function claimEmailBatch(limit = 25, label?: string): Promise<ClaimedEmailRow[]> {
  const { rows } = await pool.query<ClaimedEmailRow>(
    `WITH due AS (
       SELECT id FROM email_outbox
        WHERE status IN ('pending', 'sending')
          AND next_attempt_at <= now()
          AND (status = 'pending' OR locked_until IS NULL OR locked_until <= now())
          AND ($2::text IS NULL OR label = $2)
        ORDER BY next_attempt_at ASC
        LIMIT $1
        FOR UPDATE SKIP LOCKED
     )
     UPDATE email_outbox o
        SET status = 'sending', locked_until = now() + interval '60 seconds'
       FROM due
      WHERE o.id = due.id
     RETURNING o.id, o.label, o.recipient, o.subject, o.html_body, o.text_body, o.attempts, o.max_attempts`,
    [limit, label ?? null],
  );
  return rows;
}

export async function deliverClaimedEmail(
  row: ClaimedEmailRow,
  deliver = deliverEmail,
): Promise<'sent' | 'retry' | 'dead'> {
  let htmlBody: string | null;
  let textBody: string | null;
  try {
    htmlBody = decryptOutboxBody(row.html_body, row.id, 'html');
    textBody = decryptOutboxBody(row.text_body, row.id, 'text');
    if (htmlBody == null) throw new Error('Outbox html body is empty.');
  } catch {
    const nextAttempt = row.attempts + 1;
    await pool.query(
      `UPDATE email_outbox
          SET status = 'dead_letter', attempts = $2, locked_until = NULL,
              last_error = $3, dead_lettered_at = now(), html_body = '', text_body = NULL
        WHERE id = $1`,
      [row.id, nextAttempt, 'Email body could not be decrypted at rest; message dead-lettered.'.slice(0, 500)],
    );
    console.error(`Email dead-lettered [${row.label}]: stored body could not be decrypted.`);
    return 'dead';
  }
  const result = await deliver({
    to: row.recipient,
    subject: row.subject,
    html: htmlBody,
    ...(textBody ? { text: textBody } : {}),
  });
  const nextAttempt = row.attempts + 1;
  if (result.ok) {
    await pool.query(
      `UPDATE email_outbox
          SET status = 'sent', attempts = $2, sent_at = now(), locked_until = NULL,
              provider_message_id = $3, last_error = NULL, html_body = '', text_body = NULL
        WHERE id = $1`,
      [row.id, nextAttempt, result.providerMessageId],
    );
    return 'sent';
  }
  if (nextAttempt >= row.max_attempts || !result.retryable) {
    await pool.query(
      `UPDATE email_outbox
          SET status = 'dead_letter', attempts = $2, locked_until = NULL,
              last_error = $3, dead_lettered_at = now(), html_body = '', text_body = NULL
        WHERE id = $1`,
      [row.id, nextAttempt, result.error.slice(0, 500)],
    );
    console.error(`Email dead-lettered [${row.label}]: ${result.error.slice(0, 200)}`);
    return 'dead';
  }
  await pool.query(
    `UPDATE email_outbox
        SET status = 'pending', attempts = $2, locked_until = NULL, last_error = $3,
            next_attempt_at = now() + make_interval(secs => $4)
      WHERE id = $1`,
    [row.id, nextAttempt, result.error.slice(0, 500), outboxBackoffSeconds(nextAttempt)],
  );
  return 'retry';
}

export async function drainEmailOutbox(
  opts: { limit?: number; deliver?: typeof deliverEmail } = {},
): Promise<{ claimed: number; sent: number; retried: number; dead: number }> {
  const rows = await claimEmailBatch(opts.limit ?? 25);
  let sent = 0;
  let retried = 0;
  let dead = 0;
  for (const row of rows) {
    const outcome = await deliverClaimedEmail(row, opts.deliver);
    if (outcome === 'sent') sent += 1;
    else if (outcome === 'retry') retried += 1;
    else dead += 1;
  }
  return { claimed: rows.length, sent, retried, dead };
}

let poller: NodeJS.Timeout | null = null;
let draining = false;

export function ensureEmailOutboxPoller(): void {
  if (poller) return;
  const tick = () => {
    if (draining) return;
    draining = true;
    void drainEmailOutbox()
      .catch((err) =>
        console.error('Email outbox drain failed:', err instanceof Error ? err.message : err),
      )
      .finally(() => {
        draining = false;
      });
  };
  poller = setInterval(tick, Math.max(1000, Number(process.env['EMAIL_OUTBOX_POLL_MS'] || 15000)));
  poller.unref?.();
  tick();
}

/** Stop the email outbox poller (e.g. when this instance loses background leadership). */
export function stopEmailOutboxPoller(): void {
  if (!poller) return;
  clearInterval(poller);
  poller = null;
}
