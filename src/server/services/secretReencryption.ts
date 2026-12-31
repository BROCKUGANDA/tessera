import {
  decryptMfaSecret,
  encryptMfaSecret,
  mfaEncryptionConfigured,
  mfaSecretState,
  type SecretEnvelopeState,
} from './mfaSecrets.ts';
import {
  decryptWebhookSecret,
  encryptWebhookSecret,
  webhookEncryptionConfigured,
  webhookSecretState,
  WEBHOOK_SIGNING_SECRET_PURPOSE,
  OAUTH_CLIENT_SECRET_PURPOSE,
} from './webhookSecrets.ts';

export interface SecretRotationCounters {
  scanned: number;
  alreadyCurrent: number;
  reencrypted: number;
  undecryptable: number;
  rawLegacy: number;
}

export interface QueryClient {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

export interface RotationOptions {
  apply: boolean;
}

export function emptyRotationCounters(): SecretRotationCounters {
  return { scanned: 0, alreadyCurrent: 0, reencrypted: 0, undecryptable: 0, rawLegacy: 0 };
}

interface ColumnSpec {
  table: 'users' | 'webhook_endpoints' | 'remote_agents';
  column: string;
  kind: 'mfa' | 'webhook' | 'oauth';
}

async function rotateColumn(client: QueryClient, spec: ColumnSpec, opts: RotationOptions): Promise<SecretRotationCounters> {
  const counters = emptyRotationCounters();
  const configured = spec.kind === 'mfa' ? mfaEncryptionConfigured() : webhookEncryptionConfigured();
  if (!configured) return counters;

  const { rows } = await client.query(`SELECT id, ${spec.column} AS value FROM public.${spec.table} WHERE ${spec.column} IS NOT NULL`);
  for (const row of rows) {
    counters.scanned += 1;
    const id = String(row.id);
    const stored = String(row.value ?? '');
    const state: SecretEnvelopeState =
      spec.kind === 'mfa'
        ? mfaSecretState(stored)
        : webhookSecretState(stored, spec.kind === 'oauth' ? OAUTH_CLIENT_SECRET_PURPOSE : WEBHOOK_SIGNING_SECRET_PURPOSE);

    if (state === 'v2-current') {
      counters.alreadyCurrent += 1;
      continue;
    }
    if (state === 'undecryptable') {
      counters.undecryptable += 1;
      continue;
    }

    let plaintext: string;
    if (state === 'raw') {
      counters.rawLegacy += 1;
      plaintext = stored;
    } else {
      try {
        plaintext =
          spec.kind === 'mfa'
            ? decryptMfaSecret(stored)
            : (decryptWebhookSecret(stored, spec.kind === 'oauth' ? OAUTH_CLIENT_SECRET_PURPOSE : WEBHOOK_SIGNING_SECRET_PURPOSE) ?? '');
        if (spec.kind !== 'mfa' && plaintext === '' && stored !== '') throw new Error('decrypt failed');
      } catch {
        counters.undecryptable += 1;
        continue;
      }
    }

    const nextValue =
      spec.kind === 'mfa'
        ? encryptMfaSecret(plaintext)
        : encryptWebhookSecret(plaintext, spec.kind === 'oauth' ? OAUTH_CLIENT_SECRET_PURPOSE : WEBHOOK_SIGNING_SECRET_PURPOSE);

    if (opts.apply) {
      await client.query(`UPDATE public.${spec.table} SET ${spec.column} = $1 WHERE id = $2`, [nextValue, id]);
    }
    counters.reencrypted += 1;
  }
  return counters;
}

export interface SecretRotationReport {
  users_mfa_secret: SecretRotationCounters;
  users_mfa_pending_secret: SecretRotationCounters;
  webhook_endpoints_signing_secret: SecretRotationCounters;
  webhook_endpoints_previous_signing_secret: SecretRotationCounters;
  remote_agents_oauth_client_secret: SecretRotationCounters;
}

export async function rotateSecrets(client: QueryClient, opts: RotationOptions): Promise<SecretRotationReport> {
  return {
    users_mfa_secret: await rotateColumn(client, { table: 'users', column: 'mfa_secret', kind: 'mfa' }, opts),
    users_mfa_pending_secret: await rotateColumn(client, { table: 'users', column: 'mfa_pending_secret', kind: 'mfa' }, opts),
    webhook_endpoints_signing_secret: await rotateColumn(client, { table: 'webhook_endpoints', column: 'signing_secret', kind: 'webhook' }, opts),
    webhook_endpoints_previous_signing_secret: await rotateColumn(client, { table: 'webhook_endpoints', column: 'previous_signing_secret', kind: 'webhook' }, opts),
    remote_agents_oauth_client_secret: await rotateColumn(client, { table: 'remote_agents', column: 'oauth_client_secret', kind: 'oauth' }, opts),
  };
}

export function rotationHasProblems(report: SecretRotationReport, opts: RotationOptions): boolean {
  const all = Object.values(report);
  const undecryptable = all.reduce((sum, c) => sum + c.undecryptable, 0);
  const rawLegacy = all.reduce((sum, c) => sum + c.rawLegacy, 0);
  return undecryptable > 0 || (!opts.apply && rawLegacy > 0);
}
