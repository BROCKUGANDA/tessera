import crypto from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { encodeLegacyBetterAuthPassword } from './betterAuthPassword.ts';
import {
  hashPassword,
  isCurrentPasswordHash,
  parseScryptHash,
} from './localAuth.ts';

/**
 * Dual-store password upgrades.
 *
 * Two rows hold the same credential:
 *   - public.users.password_hash (self-describing v2 string or legacy hex) +
 *     public.users.password_salt (hex salt, kept for rollback readers)
 *   - public.better_auth_account.password for provider_id='credential'
 *
 * Every write here updates both rows in one database transaction (users row
 * locked first, then the credential row) so a failure can never leave only one
 * store on the new password. Decision callbacks re-check the values observed
 * before the transaction, so a concurrent password change/reset is never
 * overwritten by a stale login rehash.
 */

export interface PasswordCredentialSnapshot {
  userId: string;
  userPasswordHash: string | null;
  userPasswordSalt: string | null;
  credentialRowId: string | null;
  credentialPassword: string | null;
}

export type PasswordUpgradeReason =
  | 'upgraded'
  | 'synced'
  | 'already-current'
  | 'user-missing'
  | 'user-changed'
  | 'credential-changed'
  | 'no-credential'
  | 'unrecognized-format';

export interface PasswordUpgradeOutcome {
  upgraded: boolean;
  reason: PasswordUpgradeReason;
}

export type PasswordUpgradeDecision =
  | {
      action: 'write';
      outcome: 'upgraded' | 'synced';
      userPasswordHash: string;
      userPasswordSalt: string;
      credentialPassword: string;
      /** Create the credential row when it does not exist yet. */
      insertCredentialIfMissing: boolean;
    }
  | {
      action: 'noop';
      reason: 'already-current' | 'user-missing' | 'user-changed' | 'credential-changed';
    };

export interface PasswordCredentialStore {
  readByUserId(userId: string): Promise<PasswordCredentialSnapshot | null>;
  readByEmail(email: string): Promise<PasswordCredentialSnapshot | null>;
  /**
   * Atomically re-read both rows under row locks, ask `decide` what to do, and
   * write both stores together when the decision is `write`.
   */
  apply(
    userId: string,
    decide: (current: PasswordCredentialSnapshot | null) => PasswordUpgradeDecision,
  ): Promise<PasswordUpgradeOutcome>;
}

function outcomeFor(decision: PasswordUpgradeDecision): PasswordUpgradeOutcome {
  return decision.action === 'write'
    ? { upgraded: true, reason: decision.outcome }
    : { upgraded: false, reason: decision.reason };
}

function snapshotOf(
  userRow: { id: string; passwordHash: string | null; passwordSalt: string | null },
  credentialRow: { id: string; password: string | null } | undefined,
): PasswordCredentialSnapshot {
  return {
    userId: userRow.id,
    userPasswordHash: userRow.passwordHash,
    userPasswordSalt: userRow.passwordSalt,
    credentialRowId: credentialRow?.id ?? null,
    credentialPassword: credentialRow?.password ?? null,
  };
}

const userSummaryColumns = {
  id: s.users.id,
  passwordHash: s.users.passwordHash,
  passwordSalt: s.users.passwordSalt,
};

const credentialSummaryColumns = {
  id: s.betterAuthAccounts.id,
  password: s.betterAuthAccounts.password,
};

async function readCredentialRow(userId: string): Promise<{ id: string; password: string | null } | undefined> {
  const rows = await db
    .select(credentialSummaryColumns)
    .from(s.betterAuthAccounts)
    .where(and(eq(s.betterAuthAccounts.userId, userId), eq(s.betterAuthAccounts.providerId, 'credential')));
  return rows[0];
}

const drizzlePasswordCredentialStore: PasswordCredentialStore = {
  async readByUserId(userId: string): Promise<PasswordCredentialSnapshot | null> {
    const [userRow] = await db.select(userSummaryColumns).from(s.users).where(eq(s.users.id, userId)).limit(1);
    if (!userRow) return null;
    return snapshotOf(userRow, await readCredentialRow(userId));
  },

  async readByEmail(email: string): Promise<PasswordCredentialSnapshot | null> {
    // Same deterministic choice as findUserByEmail: oldest duplicate row wins.
    const [userRow] = await db
      .select(userSummaryColumns)
      .from(s.users)
      .where(sql`lower(${s.users.email}) = ${email.trim().toLowerCase()}`)
      .orderBy(asc(s.users.createdAt))
      .limit(1);
    if (!userRow) return null;
    return snapshotOf(userRow, await readCredentialRow(userRow.id));
  },

  async apply(
    userId: string,
    decide: (current: PasswordCredentialSnapshot | null) => PasswordUpgradeDecision,
  ): Promise<PasswordUpgradeOutcome> {
    return db.transaction(async (tx) => {
      // Lock order is always users -> better_auth_account (mirroring uses the
      // same order) to avoid deadlocks between concurrent credential updates.
      const [userRow] = await tx
        .select(userSummaryColumns)
        .from(s.users)
        .where(eq(s.users.id, userId))
        .for('update');
      if (!userRow) return outcomeFor(decide(null));
      const [credentialRow] = await tx
        .select(credentialSummaryColumns)
        .from(s.betterAuthAccounts)
        .where(and(eq(s.betterAuthAccounts.userId, userId), eq(s.betterAuthAccounts.providerId, 'credential')))
        .for('update');
      const current = snapshotOf(userRow, credentialRow);
      const decision = decide(current);
      if (decision.action !== 'write') return outcomeFor(decision);

      const now = new Date();
      await tx
        .update(s.users)
        .set({ passwordHash: decision.userPasswordHash, passwordSalt: decision.userPasswordSalt, updatedAt: now })
        .where(eq(s.users.id, userId));
      if (credentialRow) {
        await tx
          .update(s.betterAuthAccounts)
          .set({ password: decision.credentialPassword, updatedAt: now })
          .where(eq(s.betterAuthAccounts.id, credentialRow.id));
      } else if (decision.insertCredentialIfMissing) {
        await tx
          .insert(s.betterAuthAccounts)
          .values({
            id: `bacct_${crypto.randomBytes(10).toString('hex')}`,
            accountId: userId,
            providerId: 'credential',
            userId,
            password: decision.credentialPassword,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [s.betterAuthAccounts.providerId, s.betterAuthAccounts.accountId],
            set: { password: decision.credentialPassword, updatedAt: now },
          });
      }
      return outcomeFor(decision);
    });
  },
};

function expectedCredentialForUserHash(hash: string | null, salt: string | null): string | null {
  if (!hash) return null;
  if (parseScryptHash(hash)) return hash;
  if (!salt) return null;
  try {
    return encodeLegacyBetterAuthPassword(salt, hash);
  } catch {
    return null;
  }
}

export interface LegacySignInUpgradeInput {
  userId: string;
  password: string;
  /** users.password_hash/password_salt values the login just verified. */
  verifiedUserHash: string | null;
  verifiedUserSalt: string | null;
}

/**
 * Rehash-on-login for /api/public/auth/sign-in. The caller has already verified
 * `password` against users.password_hash/password_salt. Upgrades both stores
 * only when the credential account is still consistent with the verified legacy
 * columns (or missing); a changed credential is never overwritten.
 */
export async function upgradePasswordAfterLegacySignIn(
  input: LegacySignInUpgradeInput,
  store: PasswordCredentialStore = drizzlePasswordCredentialStore,
): Promise<PasswordUpgradeOutcome> {
  const { userId, password, verifiedUserHash, verifiedUserSalt } = input;
  const pre = await store.readByUserId(userId);
  if (!pre) return { upgraded: false, reason: 'user-missing' };
  if (pre.userPasswordHash !== verifiedUserHash || pre.userPasswordSalt !== verifiedUserSalt) {
    return { upgraded: false, reason: 'user-changed' };
  }

  const expectedCredential = expectedCredentialForUserHash(verifiedUserHash, verifiedUserSalt);
  const parsed = parseScryptHash(verifiedUserHash);

  // Already on the current v2 format: no rehash is needed. Repair a missing or
  // stale users.password_salt / missing credential row without overwriting a
  // credential that moved to a different password.
  if (isCurrentPasswordHash(verifiedUserHash) && parsed && verifiedUserHash) {
    const targetSalt = parsed.salt;
    if (pre.credentialPassword === verifiedUserHash && pre.userPasswordSalt === targetSalt) {
      return { upgraded: false, reason: 'already-current' };
    }
    if (pre.credentialPassword !== null && pre.credentialPassword !== verifiedUserHash) {
      return { upgraded: false, reason: 'credential-changed' };
    }
    return store.apply(userId, (current) => {
      if (!current) return { action: 'noop', reason: 'user-missing' };
      if (current.userPasswordHash !== verifiedUserHash || current.userPasswordSalt !== verifiedUserSalt) {
        return { action: 'noop', reason: 'user-changed' };
      }
      if (current.credentialPassword !== null && current.credentialPassword !== verifiedUserHash) {
        return { action: 'noop', reason: 'credential-changed' };
      }
      return {
        action: 'write',
        outcome: 'synced',
        userPasswordHash: verifiedUserHash,
        userPasswordSalt: targetSalt,
        credentialPassword: verifiedUserHash,
        insertCredentialIfMissing: true,
      };
    });
  }

  // Legacy hex+salt or an older v2 work profile: derive a fresh current hash
  // from the plaintext the login just proved correct.
  if (expectedCredential === null) return { upgraded: false, reason: 'credential-changed' };
  if (pre.credentialPassword !== null && pre.credentialPassword !== expectedCredential) {
    return { upgraded: false, reason: 'credential-changed' };
  }
  const fresh = await hashPassword(password);
  return store.apply(userId, (current) => {
    if (!current) return { action: 'noop', reason: 'user-missing' };
    if (current.userPasswordHash !== verifiedUserHash || current.userPasswordSalt !== verifiedUserSalt) {
      return { action: 'noop', reason: 'user-changed' };
    }
    if (current.credentialPassword !== null && current.credentialPassword !== expectedCredential) {
      return { action: 'noop', reason: 'credential-changed' };
    }
    return {
      action: 'write',
      outcome: 'upgraded',
      userPasswordHash: fresh.hash,
      userPasswordSalt: fresh.salt,
      credentialPassword: fresh.hash,
      insertCredentialIfMissing: true,
    };
  });
}

export interface BetterAuthSignInUpgradeInput {
  email: string;
  password: string;
}

/**
 * Rehash-on-login for the Better Auth `/sign-in/email` path. Better Auth has
 * already verified `password` against better_auth_account.password (the active
 * credential authority). Safe to call only after sign-in succeeded.
 */
export async function upgradePasswordAfterBetterAuthSignIn(
  input: BetterAuthSignInUpgradeInput,
  store: PasswordCredentialStore = drizzlePasswordCredentialStore,
): Promise<PasswordUpgradeOutcome> {
  const snapshot = await store.readByEmail(input.email);
  if (!snapshot) return { upgraded: false, reason: 'user-missing' };
  if (!snapshot.credentialPassword) return { upgraded: false, reason: 'no-credential' };
  const observedCredential = snapshot.credentialPassword;
  const parsed = parseScryptHash(observedCredential);
  if (!parsed) return { upgraded: false, reason: 'unrecognized-format' };

  if (isCurrentPasswordHash(observedCredential)) {
    // Better Auth is authoritative; mirror its current v2 credential into the
    // rollback columns when they drifted, without re-hashing the password.
    if (snapshot.userPasswordHash === observedCredential && snapshot.userPasswordSalt === parsed.salt) {
      return { upgraded: false, reason: 'already-current' };
    }
    return store.apply(snapshot.userId, (current) => {
      if (!current) return { action: 'noop', reason: 'user-missing' };
      if (current.credentialPassword !== observedCredential) return { action: 'noop', reason: 'credential-changed' };
      return {
        action: 'write',
        outcome: 'synced',
        userPasswordHash: observedCredential,
        userPasswordSalt: parsed.salt,
        credentialPassword: observedCredential,
        insertCredentialIfMissing: false,
      };
    });
  }

  // Legacy scrypt-v1 credential (or an older v2 profile): upgrade both stores.
  const fresh = await hashPassword(input.password);
  return store.apply(snapshot.userId, (current) => {
    if (!current) return { action: 'noop', reason: 'user-missing' };
    if (current.credentialPassword !== observedCredential) return { action: 'noop', reason: 'credential-changed' };
    return {
      action: 'write',
      outcome: 'upgraded',
      userPasswordHash: fresh.hash,
      userPasswordSalt: fresh.salt,
      credentialPassword: fresh.hash,
      insertCredentialIfMissing: true,
    };
  });
}

/**
 * Mirror a Better Auth credential write (change-password, set-password,
 * reset-password) into the legacy rollback columns. Called from the Better Auth
 * account create/update database hooks; re-checks under row locks that the
 * credential still holds `encodedPassword` before touching users.
 */
export async function mirrorBetterAuthPasswordToUsers(
  userId: string,
  encodedPassword: string,
): Promise<PasswordUpgradeOutcome> {
  const parsed = parseScryptHash(encodedPassword);
  if (!parsed) return { upgraded: false, reason: 'unrecognized-format' };
  return db.transaction(async (tx) => {
    // Same lock order as PasswordCredentialStore.apply: users -> credential.
    const [userRow] = await tx
      .select(userSummaryColumns)
      .from(s.users)
      .where(eq(s.users.id, userId))
      .for('update');
    if (!userRow) return { upgraded: false, reason: 'user-missing' };
    const [credentialRow] = await tx
      .select(credentialSummaryColumns)
      .from(s.betterAuthAccounts)
      .where(and(eq(s.betterAuthAccounts.userId, userId), eq(s.betterAuthAccounts.providerId, 'credential')))
      .for('update');
    if (!credentialRow || credentialRow.password !== encodedPassword) {
      return { upgraded: false, reason: 'credential-changed' };
    }
    if (userRow.passwordHash === encodedPassword && userRow.passwordSalt === parsed.salt) {
      return { upgraded: false, reason: 'already-current' };
    }
    await tx
      .update(s.users)
      .set({ passwordHash: encodedPassword, passwordSalt: parsed.salt, updatedAt: new Date() })
      .where(eq(s.users.id, userId));
    return { upgraded: true, reason: 'synced' };
  });
}

/**
 * Best-effort wrapper for the Better Auth /sign-in/email after hook. Never
 * throws into the login path and never logs the password or hash material.
 */
export async function tryUpgradePasswordAfterBetterAuthSignIn(email: string, password: string): Promise<void> {
  try {
    const outcome = await upgradePasswordAfterBetterAuthSignIn({ email, password });
    if (!outcome.upgraded && outcome.reason !== 'already-current') {
      console.warn('Password credential upgrade skipped after Better Auth sign-in:', outcome.reason);
    }
  } catch (error) {
    console.error('Password credential upgrade failed after Better Auth sign-in:', error instanceof Error ? error.message : 'unknown error');
  }
}

/**
 * Best-effort wrapper for Better Auth account create/update database hooks so
 * change-password/set-password/reset-password stay mirrored into the rollback
 * columns. Never throws into the credential write path.
 */
export async function tryMirrorBetterAuthPasswordToUsers(account: {
  providerId?: string | null;
  userId?: string | null;
  password?: string | null;
}): Promise<void> {
  if (account.providerId !== 'credential' || typeof account.password !== 'string' || !account.password || !account.userId) return;
  try {
    const outcome = await mirrorBetterAuthPasswordToUsers(String(account.userId), account.password);
    if (!outcome.upgraded && outcome.reason !== 'already-current') {
      console.warn('Better Auth password mirror skipped:', outcome.reason);
    }
  } catch (error) {
    console.error('Better Auth password mirror failed:', error instanceof Error ? error.message : 'unknown error');
  }
}
