// Re-encrypts field-level secrets to the current v2 envelope/key after a key
// rotation or a legacy v1/raw upgrade. Safe to re-run (idempotent): rows already
// readable with the current key in a v2 envelope are skipped. Prints counts only,
// never plaintext.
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
//   - webhook_endpoints.signing_secret, webhook_endpoints.previous_signing_secret
//     (WEBHOOK_SECRET_ENCRYPTION_KEY, webhook-signing purpose)
//   - remote_agents.oauth_client_secret (WEBHOOK_SECRET_ENCRYPTION_KEY, OAuth purpose)
//
// Exits non-zero when undecryptable envelopes remain, or when legacy raw values
// remain after a dry run (so a rotation cannot silently leave secrets plaintext).
// See docs/commercial-readiness/evidence/operations/secret_rotation_runbook.md
import 'dotenv/config';
import pg from 'pg';
import { resolvePgSsl } from '../src/db/ssl.ts';
import { rotateSecrets, rotationHasProblems } from '../src/server/services/secretReencryption.ts';

const argvFlagsReencrypt = process.argv.slice(2);
const unknownReencrypt = argvFlagsReencrypt.filter((a) => a !== '--apply');
if (unknownReencrypt.length > 0) {
  console.error(`reencrypt-secrets.ts: unknown argument(s) ${unknownReencrypt.join(', ')}; usage: npm run secrets:reencrypt [--apply]`);
  process.exit(1);
}
const apply = argvFlagsReencrypt.includes('--apply');

const client = new pg.Client({
  host: process.env['SQL_HOST'],
  port: Number(process.env['SQL_PORT'] || process.env['PGPORT'] || 5432),
  user: process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'],
  password: process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'],
  database: process.env['SQL_DB_NAME'],
  ssl: resolvePgSsl(),
  connectionTimeoutMillis: 15_000,
});

async function main(): Promise<void> {
  await client.connect();
  const report = await rotateSecrets(client, { apply });
  console.log(JSON.stringify({ at: new Date().toISOString(), mode: apply ? 'apply' : 'dry-run', ...report }, null, 2));
  if (rotationHasProblems(report, { apply })) {
    console.error('[reencrypt] rotation incomplete: undecryptable envelopes or legacy raw values remain; inspect counts above.');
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
