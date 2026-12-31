// One-off / idempotent backfill for data-at-rest encryption. Safe to re-run.
//
// Covers:
//   - payment_methods.provider_method_ref -> non-reversible pmh_ lookup hash,
//     provider_method_ref_enc = AES-256-GCM envelope (org-bound AAD)
//   - subscriptions.paystack_subscription_code '<SUB>|<email_token>' -> clean
//     code + paystack_email_token_enc + paystack_email_token_hash
//   - email_outbox.html_body/text_body legacy plaintext -> enc:v2 envelope
//     (bound to row id + part); terminal sent/dead rows have bodies cleared
//
// Usage: npx tsx scripts/backfill-at-rest-encryption.ts [--apply]
// Without --apply it reports counts only (dry run). Requires DATA_ENCRYPTION_KEY
// or WEBHOOK_SECRET_ENCRYPTION_KEY so nothing is silently left plaintext.
import 'dotenv/config';
import pg from 'pg';
import { resolvePgSsl } from '../src/db/ssl.ts';
import { dataAtRestState, dataEncryptionConfigured, decryptDataAtRest } from '../src/server/services/fieldEncryption.ts';
import { OUTBOX_HTML_PURPOSE, OUTBOX_TEXT_PURPOSE, decryptOutboxBody, encryptOutboxBody } from '../src/server/services/emailOutbox.ts';
import {
  PAYMENT_METHOD_REF_HASH_PREFIX,
  PAYMENT_METHOD_REF_PURPOSE,
  SUBSCRIPTION_TOKEN_PURPOSE,
  protectPaymentMethodRef,
  protectSubscriptionCredentials,
  splitLegacySubscriptionCode,
} from '../src/server/services/commercial/paystackCredentials.ts';

const args = process.argv.slice(2);
const unknown = args.filter((a) => a !== '--apply');
if (unknown.length > 0) {
  console.error(`backfill-at-rest-encryption.ts: unknown argument(s) ${unknown.join(', ')}; usage: npx tsx scripts/backfill-at-rest-encryption.ts [--apply]`);
  process.exit(1);
}
const apply = args.includes('--apply');

if (!dataEncryptionConfigured()) {
  console.error('[backfill] DATA_ENCRYPTION_KEY / WEBHOOK_SECRET_ENCRYPTION_KEY is not configured; refusing to run because data would remain plaintext.');
  process.exit(1);
}

const client = new pg.Client({
  host: process.env['SQL_HOST'],
  port: Number(process.env['SQL_PORT'] || process.env['PGPORT'] || 5432),
  user: process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'],
  password: process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'],
  database: process.env['SQL_DB_NAME'],
  ssl: resolvePgSsl(),
  connectionTimeoutMillis: 15_000,
});

interface Counters {
  scanned: number;
  migrated: number;
  alreadyProtected: number;
  terminalCleared?: number;
  problems: number;
}

function emptyCounters(): Counters {
  return { scanned: 0, migrated: 0, alreadyProtected: 0, problems: 0 };
}

async function backfillPaymentMethods(): Promise<Counters> {
  const c = emptyCounters();
  const { rows } = await client.query(
    'SELECT id, organization_id, provider_method_ref, provider_method_ref_enc FROM public.payment_methods',
  );
  for (const row of rows) {
    c.scanned += 1;
    const org = String(row.organization_id);
    if (row.provider_method_ref_enc) {
      const state = dataAtRestState(String(row.provider_method_ref_enc), PAYMENT_METHOD_REF_PURPOSE, org);
      if (state === 'current') {
        c.alreadyProtected += 1;
        continue;
      }
      if (state !== 'previous') {
        c.problems += 1;
        continue;
      }
      // Encrypted under the previous data key: decrypt and re-encrypt with current.
      const ref = decryptDataAtRest(String(row.provider_method_ref_enc), PAYMENT_METHOD_REF_PURPOSE, org);
      const rotated = protectPaymentMethodRef(ref, org);
      if (!rotated.encrypted) {
        c.problems += 1;
        continue;
      }
      if (apply) {
        await client.query(
          'UPDATE public.payment_methods SET provider_method_ref = $1, provider_method_ref_enc = $2 WHERE id = $3',
          [rotated.lookup, rotated.encrypted, row.id],
        );
      }
      c.migrated += 1;
      continue;
    }
    const ref = String(row.provider_method_ref || '');
    if (ref.startsWith(PAYMENT_METHOD_REF_HASH_PREFIX)) {
      c.problems += 1;
      continue;
    }
    const protectedRef = protectPaymentMethodRef(ref, org);
    if (!protectedRef.encrypted) {
      c.problems += 1;
      continue;
    }
    if (apply) {
      await client.query(
        'UPDATE public.payment_methods SET provider_method_ref = $1, provider_method_ref_enc = $2 WHERE id = $3 AND provider_method_ref_enc IS NULL',
        [protectedRef.lookup, protectedRef.encrypted, row.id],
      );
    }
    c.migrated += 1;
  }
  return c;
}

async function backfillSubscriptions(): Promise<Counters> {
  const c = emptyCounters();
  const { rows } = await client.query(
    'SELECT id, paystack_subscription_code, paystack_email_token_enc, paystack_email_token_hash FROM public.subscriptions',
  );
  for (const row of rows) {
    c.scanned += 1;
    const codeRaw = String(row.paystack_subscription_code || '');
    if (row.paystack_email_token_enc) {
      const state = dataAtRestState(String(row.paystack_email_token_enc), SUBSCRIPTION_TOKEN_PURPOSE);
      if (state === 'current') {
        c.alreadyProtected += 1;
        continue;
      }
      if (state !== 'previous') {
        c.problems += 1;
        continue;
      }
      const token = decryptDataAtRest(String(row.paystack_email_token_enc), SUBSCRIPTION_TOKEN_PURPOSE);
      const code = codeRaw.split('|')[0] || codeRaw;
      const rotated = protectSubscriptionCredentials(code, token);
      if (!rotated.paystackEmailTokenEnc) {
        c.problems += 1;
        continue;
      }
      if (apply) {
        await client.query(
          'UPDATE public.subscriptions SET paystack_subscription_code = $1, paystack_email_token_enc = $2, paystack_email_token_hash = $3 WHERE id = $4',
          [rotated.paystackSubscriptionCode, rotated.paystackEmailTokenEnc, rotated.paystackEmailTokenHash, row.id],
        );
      }
      c.migrated += 1;
      continue;
    }
    const parsed = splitLegacySubscriptionCode(codeRaw);
    if (!parsed || !parsed.token) {
      // No email token stored (or already a clean SUB_ code with no token).
      c.alreadyProtected += 1;
      continue;
    }
    const protectedCreds = protectSubscriptionCredentials(parsed.code, parsed.token);
    if (!protectedCreds.paystackEmailTokenEnc) {
      c.problems += 1;
      continue;
    }
    if (apply) {
      await client.query(
        'UPDATE public.subscriptions SET paystack_subscription_code = $1, paystack_email_token_enc = $2, paystack_email_token_hash = $3 WHERE id = $4 AND paystack_email_token_enc IS NULL',
        [protectedCreds.paystackSubscriptionCode, protectedCreds.paystackEmailTokenEnc, protectedCreds.paystackEmailTokenHash, row.id],
      );
    }
    c.migrated += 1;
  }
  return c;
}

async function backfillEmailOutbox(): Promise<Counters> {
  const c = emptyCounters();
  c.terminalCleared = 0;
  const { rows } = await client.query(
    'SELECT id, status, html_body, text_body FROM public.email_outbox WHERE html_body <> \'\' OR text_body IS NOT NULL',
  );
  for (const row of rows) {
    c.scanned += 1;
    const html = String(row.html_body || '');
    const text = row.text_body == null ? null : String(row.text_body);
    const terminal = row.status === 'sent' || row.status === 'dead_letter';
    if (terminal) {
      if (apply) {
        await client.query("UPDATE public.email_outbox SET html_body = '', text_body = NULL WHERE id = $1", [row.id]);
      }
      c.terminalCleared = (c.terminalCleared ?? 0) + 1;
      continue;
    }
    const bodyStates = [
      ...(html !== '' ? [dataAtRestState(html, OUTBOX_HTML_PURPOSE, `${row.id}:html`)] : []),
      ...(text != null && text !== '' ? [dataAtRestState(text, OUTBOX_TEXT_PURPOSE, `${row.id}:text`)] : []),
    ];
    if (!bodyStates.some((state) => state === 'plaintext' || state === 'previous' || state === 'undecryptable')) {
      c.alreadyProtected += 1;
      continue;
    }
    if (bodyStates.includes('undecryptable')) {
      c.problems += 1;
      continue;
    }
    try {
      const plainHtml = html === '' ? '' : (decryptOutboxBody(html, String(row.id), 'html') ?? '');
      const plainText = text == null || text === '' ? text : decryptOutboxBody(text, String(row.id), 'text');
      const nextHtml = encryptOutboxBody(plainHtml, String(row.id), 'html') ?? '';
      const nextText = plainText == null || plainText === '' ? plainText : encryptOutboxBody(plainText, String(row.id), 'text');
      if (plainHtml !== '' && !nextHtml.startsWith('enc:v2:')) throw new Error('html encryption failed');
      if (plainText && (!nextText || !nextText.startsWith('enc:v2:'))) throw new Error('text encryption failed');
      if (apply) {
        await client.query('UPDATE public.email_outbox SET html_body = $1, text_body = $2 WHERE id = $3', [nextHtml, nextText, row.id]);
      }
      c.migrated += 1;
    } catch {
      c.problems += 1;
    }
  }
  return c;
}

async function main(): Promise<void> {
  await client.connect();
  const paymentMethods = await backfillPaymentMethods();
  const subscriptions = await backfillSubscriptions();
  const emailOutbox = await backfillEmailOutbox();
  const report = { payment_methods: paymentMethods, subscriptions, email_outbox: emailOutbox };
  console.log(JSON.stringify({ at: new Date().toISOString(), mode: apply ? 'apply' : 'dry-run', ...report }, null, 2));
  const problems = Object.values(report).reduce((sum, entry) => sum + entry.problems, 0);
  if (problems > 0) {
    console.error('[backfill] one or more rows could not be protected; inspect counts and re-run.');
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error('At-rest backfill failed:', err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  })
  .finally(async () => {
    await client.end().catch(() => undefined);
  });
