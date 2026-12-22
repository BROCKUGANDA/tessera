import crypto from 'node:crypto';

// TOTP seeds must not sit raw in the database or backups: AES-256-GCM envelope when
// MFA_SECRET_ENCRYPTION_KEY is configured. Deployments without the key fail closed
// (enroll/verify return configured:false) instead of storing seeds at rest raw.
//
// Key rotation: encryption always uses MFA_SECRET_ENCRYPTION_KEY. Decryption also
// accepts MFA_SECRET_ENCRYPTION_KEY_PREVIOUS so a key can be rotated without losing
// existing TOTP enrolments (set the old key as *_PREVIOUS for one deploy, re-encrypt
// rows with scripts/rotate-secret-keys.mjs, then clear *_PREVIOUS).
// See docs/commercial-readiness/evidence/operations/secret_rotation_runbook.md.

const KEY_ENV = 'MFA_SECRET_ENCRYPTION_KEY';
const PREVIOUS_KEY_ENV = 'MFA_SECRET_ENCRYPTION_KEY_PREVIOUS';
const ENVELOPE_PREFIX = 'mfav1:';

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

function decryptWithKey(blob: Buffer, key: Buffer): string {
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const enc = blob.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

export function decryptMfaSecret(stored: string): string {
  if (!stored.startsWith(ENVELOPE_PREFIX)) throw new Error('MFA secret envelope malformed.');
  const key = deriveKey();
  if (!key) throw new Error('MFA_SECRET_ENCRYPTION_KEY is not configured.');
  const blob = Buffer.from(stored.slice(ENVELOPE_PREFIX.length), 'base64');
  if (blob.length < 28) throw new Error('MFA secret envelope truncated.');
  try {
    return decryptWithKey(blob, key);
  } catch (currentError) {
    const previous = derivePreviousKey();
    if (previous) {
      try {
        return decryptWithKey(blob, previous);
      } catch {
        /* fall through to currentError */
      }
    }
    throw currentError;
  }
}

/** True when the envelope decrypts with *_PREVIOUS but not with the current key. */
export function mfaSecretNeedsReencrypt(stored: string): boolean {
  if (!stored.startsWith(ENVELOPE_PREFIX)) return false;
  const key = deriveKey();
  const previous = derivePreviousKey();
  if (!key || !previous) return false;
  const blob = Buffer.from(stored.slice(ENVELOPE_PREFIX.length), 'base64');
  if (blob.length < 28) return false;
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
