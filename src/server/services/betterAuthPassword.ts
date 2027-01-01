import {
  LEGACY_SCRYPT_PARAMS,
  encodeScryptHash,
  hashPassword,
  timingEqualizer,
  verifyPassword,
  type PasswordWorkOptions,
} from './localAuth.ts';

/**
 * Better Auth stores one password string per credential account. Tessera also
 * keeps the legacy `users.password_hash/password_salt` columns for rollback, so
 * both stores now use the same self-describing, versioned format:
 *
 *   scrypt-v2$<N>$<r>$<p>$<saltHex>$<hashHex>      (current)
 *   scrypt-v1$16384$8$1$<saltHex>$<hashHex>        (pre-2027 backfill/legacy)
 *
 * Verification accepts both versions; new hashes always use v2 and the current
 * OWASP-aligned work profile from localAuth.ts.
 */

/** Legacy v1 encoding used by the 20270124 credential backfill. */
export function encodeLegacyBetterAuthPassword(salt: string, legacyHashHex: string): string {
  return encodeScryptHash(1, LEGACY_SCRYPT_PARAMS, salt, legacyHashHex);
}

/**
 * Kept under the historical name for callers/tests that build the legacy
 * `scrypt-v1$...` representation from the old hex hash + salt columns. New
 * writes use the self-describing v2 string returned by hashPassword().
 */
export const encodeBetterAuthPassword = encodeLegacyBetterAuthPassword;

export async function hashBetterAuthPassword(password: string, options: PasswordWorkOptions = {}): Promise<string> {
  const { hash } = await hashPassword(password, options);
  return hash;
}

export async function verifyBetterAuthPassword(
  password: string,
  stored: string,
  options: PasswordWorkOptions = {},
): Promise<boolean> {
  if (typeof stored !== 'string' || stored.length === 0 || stored.length > 512) {
    await timingEqualizer(password, options).catch(() => undefined);
    return false;
  }
  // Handles v2, legacy v1 and malformed/unknown encodings (fail closed after
  // dummy work); never parse or compare digests with non-constant-time equality.
  return verifyPassword(password, stored, null, options);
}

/** Constant-work dummy verification hook used only if a caller needs it. */
export async function dummyBetterAuthPasswordWork(password: string, options: PasswordWorkOptions = {}): Promise<void> {
  await timingEqualizer(password, options);
}
