import crypto from 'node:crypto';

/**
 * Versioned field-level encryption for secrets and sensitive fields at rest.
 *
 * Design (OWASP ASVS crypto / cryptographic storage):
 *  - AES-256-GCM authenticated encryption (12-byte random IV, 16-byte tag).
 *  - Per-purpose keys derived from the configured root secret with HKDF-SHA256
 *    (salt + purpose-bound info), so the same root key never encrypts two
 *    different field domains with the same key.
 *  - Additional authenticated data (AAD) binds envelope version + purpose +
 *    caller-supplied context (for example row id and column) so ciphertext
 *    cannot be moved between records or columns undetected.
 *  - Self-describing versioned envelope (`v2:<base64url(iv|tag|ciphertext)>`).
 *    Legacy v1 envelopes are handled by the owning service, which keeps the
 *    old key derivation/decryption path only for reading existing data.
 */

const ENVELOPE_VERSION = 'v2';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HKDF_SALT = 'tessera-field-encryption-v2';
export const DATA_AT_REST_PREFIX = 'enc:v2:';

export interface FieldCryptoContext {
  /** Root secret from the environment (never logged). */
  rootKey: string;
  /** Domain/purpose label; also used for key separation via HKDF info. */
  purpose: string;
  /** Optional record/column binding included in AAD. */
  aad?: string;
}

function aadBytes(purpose: string, aad?: string): Buffer {
  return Buffer.from(`tessera:${purpose}:${ENVELOPE_VERSION}${aad ? `:${aad}` : ''}`, 'utf8');
}

/** HKDF-SHA256 root key to a purpose-specific 256-bit AES key. */
export function deriveFieldKey(rootKey: string, purpose: string): Buffer {
  if (!rootKey) throw new Error('Field encryption key is not configured.');
  if (!purpose || !purpose.trim()) throw new Error('Field encryption purpose is required.');
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      Buffer.from(rootKey, 'utf8'),
      Buffer.from(HKDF_SALT, 'utf8'),
      Buffer.from(`tessera:${purpose}:${ENVELOPE_VERSION}`, 'utf8'),
      32,
    ),
  );
}

/** Encrypt a UTF-8 value and return `v2:<base64url(iv|tag|ciphertext)>`. */
export function encryptFieldV2(plaintext: string, ctx: FieldCryptoContext): string {
  const key = deriveFieldKey(ctx.rootKey, ctx.purpose);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aadBytes(ctx.purpose, ctx.aad));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENVELOPE_VERSION}:${Buffer.concat([iv, tag, ciphertext]).toString('base64url')}`;
}

/** True when a value is a well-formed-looking v2 field envelope. */
export function isFieldEnvelopeV2(stored: string): boolean {
  return typeof stored === 'string' && stored.startsWith(`${ENVELOPE_VERSION}:`);
}

/**
 * Decrypt and authenticate a `v2:` envelope. Throws a generic error for any
 * malformed, tampered, wrong-purpose or wrong-key input; never returns partial
 * plaintext and never echoes ciphertext or key material.
 */
export function decryptFieldV2(envelope: string, ctx: FieldCryptoContext): string {
  if (!isFieldEnvelopeV2(envelope)) throw new Error('Unsupported field envelope version.');
  const raw = Buffer.from(envelope.slice(ENVELOPE_VERSION.length + 1), 'base64url');
  if (raw.length < IV_BYTES + TAG_BYTES) throw new Error('Field envelope is truncated.');
  const iv = raw.subarray(0, IV_BYTES);
  const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = raw.subarray(IV_BYTES + TAG_BYTES);
  const key = deriveFieldKey(ctx.rootKey, ctx.purpose);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  decipher.setAAD(aadBytes(ctx.purpose, ctx.aad));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/** Random URL-safe identifier helper for envelope prefixes / lookup salts. */
export function randomToken(bytes = 24): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

/**
 * Root key for general application data at rest (for example email bodies and
 * provider credentials). Dedicated DATA_ENCRYPTION_KEY takes precedence; the
 * existing webhook encryption key is the backward-compatible fallback so
 * deployments gain encryption without an extra secret. Keys are always expanded
 * per purpose through HKDF, so fields use distinct derived keys.
 */
export function dataEncryptionRootKeys(env: NodeJS.ProcessEnv = process.env): string[] {
  const keys: string[] = [];
  const current = (env['DATA_ENCRYPTION_KEY'] || '').trim() || (env['WEBHOOK_SECRET_ENCRYPTION_KEY'] || '').trim();
  if (current) keys.push(current);
  const previous = (env['DATA_ENCRYPTION_KEY_PREVIOUS'] || '').trim() || (env['WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS'] || '').trim();
  if (previous && !keys.includes(previous)) keys.push(previous);
  return keys;
}

export function dataEncryptionRootKey(env: NodeJS.ProcessEnv = process.env): string | null {
  return dataEncryptionRootKeys(env)[0] ?? null;
}

export function dataEncryptionConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(dataEncryptionRootKey(env));
}

/** Encrypt a general data-at-rest field as `enc:v2:<payload>` with purpose/AAD binding. */
export function encryptDataAtRest(plaintext: string, purpose: string, aad?: string): string {
  const rootKey = dataEncryptionRootKey();
  if (!rootKey) throw new Error('Data encryption key is not configured.');
  const sealed = encryptFieldV2(plaintext, { rootKey, purpose, aad });
  return `${DATA_AT_REST_PREFIX}${sealed.slice(ENVELOPE_VERSION.length + 1)}`;
}

export function isDataAtRestEnvelope(stored: string | null | undefined): boolean {
  return typeof stored === 'string' && stored.startsWith(DATA_AT_REST_PREFIX);
}

function decryptDataAtRestWithKey(stored: string, purpose: string, aad: string | undefined, rootKey: string): string {
  return decryptFieldV2(`${ENVELOPE_VERSION}:${stored.slice(DATA_AT_REST_PREFIX.length)}`, { rootKey, purpose, aad });
}

/** Classify a data-at-rest value for rotation/audit accounting without exposing plaintext. */
export function dataAtRestState(
  stored: string | null | undefined,
  purpose: string,
  aad?: string,
  env: NodeJS.ProcessEnv = process.env,
): 'plaintext' | 'current' | 'previous' | 'undecryptable' {
  if (!isDataAtRestEnvelope(stored)) return 'plaintext';
  const keys = dataEncryptionRootKeys(env);
  if (keys.length === 0) return 'undecryptable';
  try {
    decryptDataAtRestWithKey(stored as string, purpose, aad, keys[0]!);
    return 'current';
  } catch {
    if (keys[1]) {
      try {
        decryptDataAtRestWithKey(stored as string, purpose, aad, keys[1]);
        return 'previous';
      } catch {
        /* undecryptable */
      }
    }
    return 'undecryptable';
  }
}

/** Decrypt/authenticate a data-at-rest field, accepting a previous root key during rotation. */
export function decryptDataAtRest(stored: string, purpose: string, aad?: string): string {
  if (!isDataAtRestEnvelope(stored)) throw new Error('Unsupported data-at-rest envelope version.');
  const keys = dataEncryptionRootKeys();
  if (keys.length === 0) throw new Error('Data encryption key is not configured.');
  let lastError: unknown;
  for (const rootKey of keys) {
    try {
      return decryptDataAtRestWithKey(stored, purpose, aad, rootKey);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Data-at-rest envelope undecryptable.');
}
