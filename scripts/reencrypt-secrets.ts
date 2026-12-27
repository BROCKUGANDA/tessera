// Re-encrypts AES-256-GCM envelopes from *_PREVIOUS keys to the current keys after
// a rotation. Safe to re-run (idempotent): rows already readable with the current
// key are skipped. Prints counts only, never plaintext.
//
// Usage:
//   WEBHOOK_SECRET_ENCRYPTION_KEY=<new> WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS=<old> \
//   MFA_SECRET_ENCRYPTION_KEY=<new> MFA_SECRET_ENCRYPTION_KEY_PREVIOUS=<old> \
//   npx tsx scripts/reencrypt-secrets.ts [--apply]
//
// Without --apply it reports how many values would be re-encrypted (dry run).
//
// Columns covered:
//   - users.mfa_secret, users.mfa_pending_secret (MFA_SECRET_ENCRYPTION_KEY)
//   - webhook_endpoints.signing_secret (WEBHOOK_SECRET_ENCRYPTION_KEY)
//   - remote_agents.oauth_client_secret (WEBHOOK_SECRET_ENCRYPTION_KEY, via a2aOauth)
//
// See docs/commercial-readiness/evidence/operations/secret_rotation_runbook.md
import 'dotenv/config';
import pg from 'pg';
import { encryptMfaSecret, decryptMfaSecret, mfaEncryptionConfigured, mfaSecretNeedsReencrypt } from '../src/server/services/mfaSecrets.ts';
import {
  encryptWebhookSecret,
  decryptWebhookSecret,
  webhookEncryptionConfigured,
  webhookSecretNeedsReencrypt,
} from '../src/server/services/webhookSecrets.ts';

const argvFlagsReencrypt = process.argv.slice(2);
const unknownReencrypt = argvFlagsReencrypt.filter((a) => a !== '--apply');
if (unknownReencrypt.length > 0) {
  console.error(`reencrypt-secrets.ts: unknown argument(s) ${unknownReencrypt.join(', ')}; usage: npm run secrets:reencrypt [--apply]`);
  process.exit(1);
}
const apply = argvFlagsReencrypt.includes('--apply');

const sslMode = (process.env['SQL_SSL'] || '').trim().toLowerCase();
const ssl =
  sslMode === 'require'
    ? { rejectUnauthorized: false }
    : sslMode === 'verify-ca' || sslMode === 'verify-full'
      ? { rejectUnauthorized: true }
      : false;

const client = new pg.Client({
  host: process.env['SQL_HOST'],
  port: Number(process.env['SQL_PORT'] || process.env['PGPORT'] || 5432),
  user: process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'],
  password: process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'],
  database: process.env['SQL_DB_NAME'],
  ssl,
  connectionTimeoutMillis: 15_000,
});

interface Counters {
  scanned: number;
  alreadyCurrent: number;
  reencrypted: number;
  undecryptable: number;
  rawLegacy: number;
}

function emptyCounters(): Counters {
  return { scanned: 0, alreadyCurrent: 0, reencrypted: 0, undecryptable: 0, rawLegacy: 0 };
}

async function rotateMfaColumn(table: 'users', column: 'mfa_secret' | 'mfa_pending_secret'): Promise<Counters> {
  const counters = emptyCounters();
  if (!mfaEncryptionConfigured()) return counters;
  const rows = (await client.query(`SELECT id, ${column} AS value FROM public.${table} WHERE ${column} IS NOT NULL`)).rows;
  for (const row of rows) {
    counters.scanned += 1;
    const stored = String(row.value);
    if (!stored.startsWith('mfav1:')) {
      // Legacy raw seed at rest: encrypt-or-flag loudly instead of skipping silently.
      counters.rawLegacy += 1;
      if (apply) {
        await client.query(`UPDATE public.${table} SET ${column} = $1 WHERE id = $2`, [encryptMfaSecret(stored), row.id]);
        counters.reencrypted += 1;
      }
      continue;
    }
    let plaintext: string;
    try {
      plaintext = decryptMfaSecret(stored);
    } catch {
      counters.undecryptable += 1;
      continue;
    }
    // If the current key alone decrypts it, it is already re-encrypted (or was never rotated).
    if (!mfaSecretNeedsReencrypt(stored)) {
      counters.alreadyCurrent += 1;
      continue;
    }
    const nextValue = encryptMfaSecret(plaintext);
    if (apply) {
      await client.query(`UPDATE public.${table} SET ${column} = $1 WHERE id = $2`, [nextValue, row.id]);
    }
    counters.reencrypted += 1;
  }
  return counters;
}

async function rotateWebhookColumns(): Promise<{ webhookEndpoints: Counters; remoteAgents: Counters }> {
  const webhookEndpoints = emptyCounters();
  const remoteAgents = emptyCounters();
  if (!webhookEncryptionConfigured()) return { webhookEndpoints, remoteAgents };

  const epRows = (await client.query('SELECT id, signing_secret AS value FROM public.webhook_endpoints')).rows;
  for (const row of epRows) {
    webhookEndpoints.scanned += 1;
    const stored = String(row.value ?? '');
    if (!stored.startsWith('enc:v1:')) {
      // Legacy raw secret at rest: encrypt-or-flag loudly instead of skipping silently.
      webhookEndpoints.rawLegacy += 1;
      if (apply) {
        await client.query('UPDATE public.webhook_endpoints SET signing_secret = $1 WHERE id = $2', [encryptWebhookSecret(stored), row.id]);
        webhookEndpoints.reencrypted += 1;
      }
      continue;
    }
    if (!webhookSecretNeedsReencrypt(stored)) {
      webhookEndpoints.alreadyCurrent += 1;
      continue;
    }
    const plaintext = decryptWebhookSecret(stored);
    if (plaintext === null) {
      webhookEndpoints.undecryptable += 1;
      continue;
    }
    if (apply) {
      await client.query('UPDATE public.webhook_endpoints SET signing_secret = $1 WHERE id = $2', [encryptWebhookSecret(plaintext), row.id]);
    }
    webhookEndpoints.reencrypted += 1;
  }

  const raRows = (await client.query('SELECT id, oauth_client_secret AS value FROM public.remote_agents WHERE oauth_client_secret IS NOT NULL')).rows;
  for (const row of raRows) {
    remoteAgents.scanned += 1;
    const stored = String(row.value ?? '');
    if (!stored.startsWith('enc:v1:')) {
      // Legacy raw secret at rest: encrypt-or-flag loudly instead of skipping silently.
      remoteAgents.rawLegacy += 1;
      if (apply) {
        await client.query('UPDATE public.remote_agents SET oauth_client_secret = $1 WHERE id = $2', [encryptWebhookSecret(stored), row.id]);
        remoteAgents.reencrypted += 1;
      }
      continue;
    }
    if (!webhookSecretNeedsReencrypt(stored)) {
      remoteAgents.alreadyCurrent += 1;
      continue;
    }
    const plaintext = decryptWebhookSecret(stored);
    if (plaintext === null) {
      remoteAgents.undecryptable += 1;
      continue;
    }
    if (apply) {
      await client.query('UPDATE public.remote_agents SET oauth_client_secret = $1 WHERE id = $2', [encryptWebhookSecret(plaintext), row.id]);
    }
    remoteAgents.reencrypted += 1;
  }
  return { webhookEndpoints, remoteAgents };
}

async function main(): Promise<void> {
  await client.connect();
  const usersMfa = await rotateMfaColumn('users', 'mfa_secret');
  const usersMfaPending = await rotateMfaColumn('users', 'mfa_pending_secret');
  const { webhookEndpoints, remoteAgents } = await rotateWebhookColumns();
  console.log(
    JSON.stringify(
      {
        at: new Date().toISOString(),
        mode: apply ? 'apply' : 'dry-run',
        users_mfa_secret: usersMfa,
        users_mfa_pending_secret: usersMfaPending,
        webhook_endpoints_signing_secret: webhookEndpoints,
        remote_agents_oauth_client_secret: remoteAgents,
      },
      null,
      2,
    ),
  );
  const rawLegacy =
    usersMfa.rawLegacy + usersMfaPending.rawLegacy + webhookEndpoints.rawLegacy + remoteAgents.rawLegacy;
  if (rawLegacy > 0) {
    console.error(`[reencrypt] legacy raw secret rows detected (rawLegacy=${rawLegacy}); encrypt-or-flag applied, exiting non-zero so rotation cannot silently leave secrets raw at rest.`);
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error('Secret re-encryption failed:', err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  })
  .finally(async () => {
    await client.end().catch(() => undefined);
  });
