import crypto from 'node:crypto';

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

export function decryptWebhookSecret(stored: string): string {
  if (!stored.startsWith('enc:v1:')) return stored; // legacy raw row
  const key = deriveKey();
  if (!key) return stored;
  const blob = Buffer.from(stored.slice('enc:v1:'.length), 'base64');
  try {
    return decryptWithKey(blob, key);
  } catch {
    const previous = derivePreviousKey();
    if (previous) {
      try {
        return decryptWithKey(blob, previous);
      } catch {
        /* fall through to legacy behaviour */
      }
    }
    return stored;
  }
}

export function webhookEncryptionConfigured(): boolean {
  return Boolean((process.env[KEY_ENV] || '').trim());
}

/** True when an envelope would be decrypted with the previous key rather than the current one. */
export function webhookSecretNeedsReencrypt(stored: string): boolean {
  if (!stored.startsWith('enc:v1:')) return false;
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
