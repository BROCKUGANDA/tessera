import crypto from 'node:crypto';

// Webhook signing secrets are needed in plaintext to HMAC outgoing pings, but
// they must not sit raw in the database/backups. AES-256-GCM envelope when a
// key is configured; deployments without WEBHOOK_SECRET_ENCRYPTION_KEY keep
// legacy raw storage (back-compat) with a startup warning.

const KEY_ENV = 'WEBHOOK_SECRET_ENCRYPTION_KEY';

function deriveKey(): Buffer | null {
  const raw = (process.env[KEY_ENV] || '').trim();
  if (!raw) return null;
  return crypto.createHash('sha256').update(raw).digest();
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

export function decryptWebhookSecret(stored: string): string {
  if (!stored.startsWith('enc:v1:')) return stored; // legacy raw row
  const key = deriveKey();
  if (!key) return stored;
  try {
    const blob = Buffer.from(stored.slice('enc:v1:'.length), 'base64');
    const iv = blob.subarray(0, 12);
    const tag = blob.subarray(12, 28);
    const enc = blob.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  } catch {
    return stored;
  }
}

export function webhookEncryptionConfigured(): boolean {
  return Boolean((process.env[KEY_ENV] || '').trim());
}
