import crypto from 'node:crypto';
import { decryptFieldV2, encryptFieldV2 } from './fieldEncryption.ts';

// TOTP seeds must not sit raw in the database or backups: AES-256-GCM envelope when
// MFA_SECRET_ENCRYPTION_KEY is configured. Deployments without the key fail closed
// (enroll/verify return configured:false) instead of storing seeds at rest raw.
//
// v2 envelopes use HKDF-SHA256 purpose-derived keys and AAD; legacy mfav1 envelopes
// remain readable for backward compatibility and are upgraded by
// scripts/reencrypt-secrets.ts.
//
// Key rotation: encryption always uses MFA_SECRET_ENCRYPTION_KEY. Decryption also
// accepts MFA_SECRET_ENCRYPTION_KEY_PREVIOUS so a key can be rotated without losing
// existing TOTP enrolments (set the old key as *_PREVIOUS for one deploy, re-encrypt
// rows with scripts/reencrypt-secrets.ts, then clear *_PREVIOUS).
// See docs/commercial-readiness/evidence/operations/secret_rotation_runbook.md.

const KEY_ENV = 'MFA_SECRET_ENCRYPTION_KEY';
const PREVIOUS_KEY_ENV = 'MFA_SECRET_ENCRYPTION_KEY_PREVIOUS';
const LEGACY_PREFIX = 'mfav1:';
const V2_PREFIX = 'mfav2:';
const PURPOSE = 'mfa-totp-seed';

export type SecretEnvelopeState = 'raw' | 'v1' | 'v2-current' | 'v2-previous' | 'undecryptable';

function rawKey(name: string): string {
  return (process.env[name] || '').trim();
}

/** Legacy v1 key derivation (SHA-256 of the raw env value). Read-only compatibility. */
function deriveLegacyKey(raw: string): Buffer {
  return crypto.createHash('sha256').update(raw).digest();
}

function decryptLegacy(stored: string, key: Buffer): string {
  const blob = Buffer.from(stored.slice(LEGACY_PREFIX.length), 'base64');
  if (blob.length < 28) throw new Error('MFA secret envelope truncated.');
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const enc = blob.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

export function mfaEncryptionConfigured(): boolean {
  return Boolean(rawKey(KEY_ENV));
}

export function encryptMfaSecret(plaintext: string): string {
  const rootKey = rawKey(KEY_ENV);
  if (!rootKey) throw new Error('MFA encryption key is not configured.');
  const sealed = encryptFieldV2(plaintext, { rootKey, purpose: PURPOSE }); // v2:<payload>
  return `${V2_PREFIX}${sealed.slice(3)}`;
}

function decryptMfaWithRoot(stored: string, rootKey: string): string {
  if (stored.startsWith(V2_PREFIX)) {
    return decryptFieldV2(`v2:${stored.slice(V2_PREFIX.length)}`, { rootKey, purpose: PURPOSE });
  }
  if (stored.startsWith(LEGACY_PREFIX)) return decryptLegacy(stored, deriveLegacyKey(rootKey));
  throw new Error('MFA secret envelope malformed.');
}

export function decryptMfaSecret(stored: string): string {
  if (!stored.startsWith(V2_PREFIX) && !stored.startsWith(LEGACY_PREFIX)) {
    throw new Error('MFA secret envelope malformed.');
  }
  const current = rawKey(KEY_ENV);
  if (!current) throw new Error('MFA encryption key is not configured.');
  try {
    return decryptMfaWithRoot(stored, current);
  } catch (currentError) {
    const previous = rawKey(PREVIOUS_KEY_ENV);
    if (previous && previous !== current) {
      try {
        return decryptMfaWithRoot(stored, previous);
      } catch {
        /* fall through to currentError */
      }
    }
    throw currentError;
  }
}

/** Classify a stored MFA value for rotation/audit accounting without exposing plaintext. */
export function mfaSecretState(stored: string): SecretEnvelopeState {
  if (!stored.startsWith(V2_PREFIX) && !stored.startsWith(LEGACY_PREFIX)) return 'raw';
  const current = rawKey(KEY_ENV);
  if (!current) return 'undecryptable';
  try {
    decryptMfaWithRoot(stored, current);
    return stored.startsWith(V2_PREFIX) ? 'v2-current' : 'v1';
  } catch {
    const previous = rawKey(PREVIOUS_KEY_ENV);
    if (previous && previous !== current) {
      try {
        decryptMfaWithRoot(stored, previous);
        return stored.startsWith(V2_PREFIX) ? 'v2-previous' : 'v1';
      } catch {
        /* undecryptable */
      }
    }
    return 'undecryptable';
  }
}

/** True when a stored MFA secret needs re-encryption with the current key/envelope. */
export function mfaSecretNeedsReencrypt(stored: string): boolean {
  const state = mfaSecretState(stored);
  return state === 'v1' || state === 'v2-previous' || state === 'raw';
}
