
import crypto from 'node:crypto';

// TOTP seeds must not sit raw in the database or backups: AES-256-GCM envelope when
// MFA_SECRET_ENCRYPTION_KEY is configured. Deployments without the key fail closed
// (enroll/verify return configured:false) instead of storing seeds at rest raw.

const KEY_ENV = 'MFA_SECRET_ENCRYPTION_KEY';
const ENVELOPE_PREFIX = 'mfav1:';

function deriveKey(): Buffer | null {
  const raw = (process.env[KEY_ENV] || '').trim();
  if (!raw) return null;
  return crypto.createHash('sha256').update(raw).digest();
}

export function mfaEncryptionConfigured(): boolean {
  return Boolean((process.env[KEY_ENV] || '').trim());
}

export function encryptMfaSecret(plaintext: string): string {
  const key = deriveKey();
  if (!key) throw new Error('MFA_SECRET_ENCRYPTION_KEY is not configured.');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENVELOPE_PREFIX}${Buffer.concat([iv, tag, enc]).toString('base64')}`;
}

export function decryptMfaSecret(stored: string): string {
  if (!stored.startsWith(ENVELOPE_PREFIX)) throw new Error('MFA secret envelope malformed.');
  const key = deriveKey();
  if (!key) throw new Error('MFA_SECRET_ENCRYPTION_KEY is not configured.');
  const blob = Buffer.from(stored.slice(ENVELOPE_PREFIX.length), 'base64');
  if (blob.length < 28) throw new Error('MFA secret envelope truncated.');
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const enc = blob.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}
