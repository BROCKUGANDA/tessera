import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { recordSecurityEvent } from './audit.ts';

// Webhook signing secrets are needed in plaintext to HMAC outgoing pings, but
// they must not sit raw in the database/backups. AES-256-GCM envelope when a
// key is configured; deployments without WEBHOOK_SECRET_ENCRYPTION_KEY keep
// legacy raw storage (back-compat) with a startup warning.
//
// Key rotation: encryption always uses WEBHOOK_SECRET_ENCRYPTION_KEY. Decryption
// also accepts WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS so a key can be rotated
// without losing stored webhook/OAuth secrets (set the old key as *_PREVIOUS for
// one deploy, re-encrypt rows with scripts/rotate-secret-keys.mjs, then clear
// *_PREVIOUS). See docs/commercial-readiness/evidence/operations/secret_rotation_runbook.md.

const KEY_ENV = 'WEBHOOK_SECRET_ENCRYPTION_KEY';
const PREVIOUS_KEY_ENV = 'WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS';
const GENERATED_KEY_FILE = '.local/webhook-encryption.key';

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

function deriveKeyFrom(raw: string): Buffer {
  return crypto.createHash('sha256').update(raw).digest();
}

function deriveKey(): Buffer | null {
  const raw = (process.env[KEY_ENV] || '').trim();
  if (!raw) return null;
  return deriveKeyFrom(raw);
}

function derivePreviousKey(): Buffer | null {
  const raw = (process.env[PREVIOUS_KEY_ENV] || '').trim();
  if (!raw) return null;
  return deriveKeyFrom(raw);
}

export function encryptWebhookSecret(plaintext: string): string {
  const key = deriveKey();
  if (!key) return plaintext;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const envelope = Buffer.concat([iv, tag, enc]).toString('base64');
  return `enc:v1:${envelope}`;
}

function decryptWithKey(blob: Buffer, key: Buffer): string {
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const enc = blob.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

export function decryptWebhookSecret(stored: string): string | null {
  if (!stored.startsWith('enc:v1:')) return stored; // legacy raw row
  const key = deriveKey();
  if (!key) {
    flagUndecryptable('WEBHOOK_SECRET_ENCRYPTION_KEY is not configured');
    return null;
  }
  const blob = Buffer.from(stored.slice('enc:v1:'.length), 'base64');
  try {
    return decryptWithKey(blob, key);
  } catch {
    const previous = derivePreviousKey();
    if (previous) {
      try {
        return decryptWithKey(blob, previous);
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
  return Boolean((process.env[KEY_ENV] || '').trim());
}

/**
 * True when a stored webhook secret must be re-encrypted: an envelope still
 * decryptable only with the previous key, or a legacy raw row while encryption
 * is configured.
 */
export function webhookSecretNeedsReencrypt(stored: string): boolean {
  if (!stored.startsWith('enc:v1:')) {
    // Legacy raw row: with encryption configured it must be re-encrypted into an
    // envelope; without a key raw storage is the configured mode and nothing to do.
    return Boolean((process.env[KEY_ENV] || '').trim());
  }
  const key = deriveKey();
  const previous = derivePreviousKey();
  if (!key || !previous) return false;
  const blob = Buffer.from(stored.slice('enc:v1:'.length), 'base64');
  try {
    decryptWithKey(blob, key);
    return false;
  } catch {
    try {
      decryptWithKey(blob, previous);
      return true;
    } catch {
      return false;
    }
  }
}
