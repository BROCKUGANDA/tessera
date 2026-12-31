import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { recordSecurityEvent } from './audit.ts';
import { decryptFieldV2, encryptFieldV2 } from './fieldEncryption.ts';

// Webhook signing secrets and remote-agent OAuth client secrets must be available
// in plaintext to sign outgoing requests / exchange tokens, but they must not sit
// raw in the database or backups. v2 envelopes use HKDF-SHA256 purpose-derived
// keys and AAD; legacy enc:v1 envelopes remain readable and are upgraded by
// scripts/reencrypt-secrets.ts.
//
// Key rotation: encryption always uses WEBHOOK_SECRET_ENCRYPTION_KEY. Decryption
// also accepts WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS so a key can be rotated
// without losing stored webhook/OAuth secrets (set the old key as *_PREVIOUS for
// one deploy, re-encrypt rows with scripts/reencrypt-secrets.ts, then clear
// *_PREVIOUS). See docs/commercial-readiness/evidence/operations/secret_rotation_runbook.md.

const KEY_ENV = 'WEBHOOK_SECRET_ENCRYPTION_KEY';
const PREVIOUS_KEY_ENV = 'WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS';
const GENERATED_KEY_FILE = '.local/webhook-encryption.key';
const LEGACY_PREFIX = 'enc:v1:';
const V2_PREFIX = 'enc:v2:';

export const WEBHOOK_SIGNING_SECRET_PURPOSE = 'webhook-signing-secret';
export const OAUTH_CLIENT_SECRET_PURPOSE = 'a2a-oauth-client-secret';

export type SecretEnvelopeState = 'raw' | 'v1' | 'v2-current' | 'v2-previous' | 'undecryptable';

/**
 * Boot-time key bootstrap: when WEBHOOK_SECRET_ENCRYPTION_KEY is unset outside
 * production, generate a stable per-install key persisted to a local file so
 * webhook signing secrets encrypt at rest by default instead of sitting raw.
 * Production deployments keep requiring the env var (validateProductionConfig).
 */
export function ensureWebhookEncryptionKey(): void {
  if ((process.env[KEY_ENV] || '').trim()) return;
  if (process.env['NODE_ENV'] === 'production') return;
  try {
    const file = path.join(process.cwd(), GENERATED_KEY_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let key = '';
    if (fs.existsSync(file)) key = fs.readFileSync(file, 'utf8').trim();
    if (!key) {
      key = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(file, key, { mode: 0o600 });
    }
    process.env[KEY_ENV] = key;
    console.warn(
      `WEBHOOK_SECRET_ENCRYPTION_KEY is not set; generated a local key at ${GENERATED_KEY_FILE} so webhook signing secrets encrypt at rest. Set the env var for deployments and keep WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS during rotation.`,
    );
  } catch {
    // Key bootstrap must never fail boot; raw-at-rest warning still fires below.
  }
}

function rawKey(name: string): string {
  return (process.env[name] || '').trim();
}

/** Legacy v1 key derivation (SHA-256 of the raw env value). Read-only compatibility. */
function deriveLegacyKey(raw: string): Buffer {
  return crypto.createHash('sha256').update(raw).digest();
}

function decryptLegacy(stored: string, key: Buffer): string {
  const blob = Buffer.from(stored.slice(LEGACY_PREFIX.length), 'base64');
  if (blob.length < 28) throw new Error('Webhook secret envelope truncated.');
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const enc = blob.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

export function encryptWebhookSecret(plaintext: string, purpose = WEBHOOK_SIGNING_SECRET_PURPOSE): string {
  const rootKey = rawKey(KEY_ENV);
  if (!rootKey) return plaintext;
  const sealed = encryptFieldV2(plaintext, { rootKey, purpose }); // v2:<payload>
  return `${V2_PREFIX}${sealed.slice(3)}`;
}

function decryptWebhookWithRoot(stored: string, rootKey: string, purpose: string): string {
  if (stored.startsWith(V2_PREFIX)) {
    return decryptFieldV2(`v2:${stored.slice(V2_PREFIX.length)}`, { rootKey, purpose });
  }
  if (stored.startsWith(LEGACY_PREFIX)) return decryptLegacy(stored, deriveLegacyKey(rootKey));
  throw new Error('Unsupported webhook secret envelope.');
}

export function decryptWebhookSecret(stored: string, purpose = WEBHOOK_SIGNING_SECRET_PURPOSE): string | null {
  if (!stored.startsWith(V2_PREFIX) && !stored.startsWith(LEGACY_PREFIX)) return stored; // legacy raw row
  const current = rawKey(KEY_ENV);
  if (!current) {
    flagUndecryptable('WEBHOOK_SECRET_ENCRYPTION_KEY is not configured');
    return null;
  }
  try {
    return decryptWebhookWithRoot(stored, current, purpose);
  } catch {
    const previous = rawKey(PREVIOUS_KEY_ENV);
    if (previous && previous !== current) {
      try {
        return decryptWebhookWithRoot(stored, previous, purpose);
      } catch {
        /* undecryptable even with the previous key */
      }
    }
    flagUndecryptable('envelope undecryptable with current and previous keys');
    return null; // never hand the ciphertext back as the secret
  }
}

function flagUndecryptable(reason: string): void {
  void recordSecurityEvent({
    organizationId: null,
    severity: 'high',
    eventType: 'secret.undecryptable',
    summary: `Webhook signing secret envelope undecryptable (${reason}); refusing to return ciphertext as the secret.`,
  }).catch(() => undefined);
}

export function webhookEncryptionConfigured(): boolean {
  return Boolean(rawKey(KEY_ENV));
}

/** Classify a stored webhook/OAuth secret for rotation/audit accounting without exposing plaintext. */
export function webhookSecretState(stored: string, purpose = WEBHOOK_SIGNING_SECRET_PURPOSE): SecretEnvelopeState {
  if (!stored.startsWith(V2_PREFIX) && !stored.startsWith(LEGACY_PREFIX)) return 'raw';
  const current = rawKey(KEY_ENV);
  if (!current) return 'undecryptable';
  try {
    decryptWebhookWithRoot(stored, current, purpose);
    return stored.startsWith(V2_PREFIX) ? 'v2-current' : 'v1';
  } catch {
    const previous = rawKey(PREVIOUS_KEY_ENV);
    if (previous && previous !== current) {
      try {
        decryptWebhookWithRoot(stored, previous, purpose);
        return stored.startsWith(V2_PREFIX) ? 'v2-previous' : 'v1';
      } catch {
        /* undecryptable */
      }
    }
    return 'undecryptable';
  }
}

/**
 * True when a stored webhook/OAuth secret must be re-encrypted: a legacy v1
 * envelope, a v2 envelope readable only with the previous key, or a legacy raw
 * row while encryption is configured. Undecryptable rows return false here and
 * are reported separately by webhookSecretState / the rotation script.
 */
export function webhookSecretNeedsReencrypt(stored: string, purpose = WEBHOOK_SIGNING_SECRET_PURPOSE): boolean {
  if (!stored.startsWith(V2_PREFIX) && !stored.startsWith(LEGACY_PREFIX)) {
    return Boolean(rawKey(KEY_ENV));
  }
  const state = webhookSecretState(stored, purpose);
  return state === 'v1' || state === 'v2-previous';
}
