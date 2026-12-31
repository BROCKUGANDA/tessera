import crypto from 'node:crypto';
import { hashPassword, verifyPassword } from './localAuth.ts';

/**
 * Better Auth stores one password string per credential account. Existing
 * Tessera users have scrypt hash + salt in separate columns, so bridge both
 * worlds with a self-describing format and keep the legacy columns for rollback.
 *
 *   scrypt-v1$16384$8$1$<saltHex>$<hashHex>
 */
const PREFIX = 'scrypt-v1$16384$8$1$';

export function encodeBetterAuthPassword(salt: string, hash: string): string {
  return `${PREFIX}${salt}$${hash}`;
}

export async function hashBetterAuthPassword(password: string): Promise<string> {
  const { hash, salt } = hashPassword(password);
  return encodeBetterAuthPassword(salt, hash);
}

export async function verifyBetterAuthPassword(password: string, stored: string): Promise<boolean> {
  if (typeof stored !== 'string' || !stored.startsWith(PREFIX)) return false;
  const parts = stored.slice(PREFIX.length).split('$');
  if (parts.length !== 2) return false;
  const [salt, hash] = parts;
  if (!/^[0-9a-f]{32}$/i.test(salt) || !/^[0-9a-f]{128}$/i.test(hash)) return false;
  return verifyPassword(password, hash, salt);
}

/** Constant-work dummy verification hook used only if a caller needs it. */
export function dummyBetterAuthPasswordWork(password: string): void {
  try {
    crypto.scryptSync(password, '00'.repeat(16), 64, { N: 16384, r: 8, p: 1 });
  } catch {
    /* equalize only */
  }
}
