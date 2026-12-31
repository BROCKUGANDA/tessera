import crypto from 'node:crypto';
import { and, desc, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';

/**
 * Inline email verification codes for the sign-up OTP flow.
 *
 * Security properties:
 * - 6 digits generated with crypto.randomInt (never Math.random).
 * - Only an HMAC-SHA-256 digest keyed by the server secret is stored. The HMAC
 *   input binds the code to the user id and normalised email, so a digest copied
 *   to another account or address never verifies. Plaintext codes only exist in
 *   memory and in the outgoing email; they are never logged.
 * - 10-minute TTL, max 5 attempts, single-use (atomic consume) and invalidation
 *   of any outstanding code when a new one is issued or the email is verified
 *   through the fallback link.
 *
 * The store is injectable so TTL/attempt/single-use behaviour can be unit
 * tested deterministically without PostgreSQL.
 */

export const EMAIL_VERIFICATION_CODE_TTL_MS = 10 * 60 * 1000;
export const EMAIL_VERIFICATION_MAX_ATTEMPTS = 5;
export const EMAIL_VERIFICATION_CODE_LENGTH = 6;
const CODE_RE = /^\d{6}$/;

export interface EmailVerificationCodeRecord {
  id: string;
  userId: string;
  email: string;
  codeHash: string;
  attempts: number;
  maxAttempts: number;
  expiresAt: Date;
  lastAttemptAt: Date | null;
  consumedAt: Date | null;
  createdAt: Date;
}

export interface EmailVerificationCodeIssueInput {
  userId: string;
  email: string;
  codeHash: string;
  maxAttempts: number;
  expiresAt: Date;
  now: Date;
}

export interface EmailVerificationCodeStore {
  /** Replaces any outstanding code for the user with the new digest. */
  issue(input: EmailVerificationCodeIssueInput): Promise<EmailVerificationCodeRecord>;
  findActive(userId: string): Promise<EmailVerificationCodeRecord | null>;
  /** Atomically increments attempts only while the code is live and under the cap. */
  recordFailedAttempt(id: string, now: Date, maxAttempts: number): Promise<{ attempts: number } | null>;
  /** Atomically marks the code consumed only if it is live, unconsumed and under the cap. */
  consume(id: string, now: Date): Promise<EmailVerificationCodeRecord | null>;
  invalidateActive(userId: string, now: Date): Promise<number>;
}

export function verificationCodeSecret(): string | null {
  const secret = (process.env['SESSION_SECRET'] || '').trim();
  return secret || null;
}

/** Uniform 6-digit code (leading zeros preserved). Uses CSPRNG by default. */
export function generateEmailVerificationCode(randomInt: (min: number, max: number) => number = crypto.randomInt): string {
  const bound = 10 ** EMAIL_VERIFICATION_CODE_LENGTH;
  return String(randomInt(0, bound)).padStart(EMAIL_VERIFICATION_CODE_LENGTH, '0');
}

/** HMAC-SHA-256 digest keyed by the server secret and bound to user + email. */
export function hashEmailVerificationCode(params: {
  userId: string;
  email: string;
  code: string;
  secret?: string | null;
}): string | null {
  const secret = params.secret === undefined ? verificationCodeSecret() : params.secret;
  if (!secret) return null;
  const userId = String(params.userId || '').trim();
  const email = String(params.email || '').trim().toLowerCase();
  const code = String(params.code || '').trim();
  if (!userId || !email || !code) return null;
  return crypto.createHmac('sha256', secret).update(`email_verification_code.${userId}.${email}.${code}`).digest('hex');
}

function safeHashEquals(left: string, right: string): boolean {
  if (!/^[0-9a-f]{64}$/i.test(left) || !/^[0-9a-f]{64}$/i.test(right)) return false;
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Timing-safe comparison of a candidate code against a stored digest. */
export function verifyEmailVerificationCodeHash(params: {
  userId: string;
  email: string;
  code: string;
  codeHash: string;
  secret?: string | null;
}): boolean {
  const candidate = hashEmailVerificationCode({
    userId: params.userId,
    email: params.email,
    code: params.code,
    ...(params.secret === undefined ? {} : { secret: params.secret }),
  });
  if (!candidate || !params.codeHash) return false;
  return safeHashEquals(candidate, params.codeHash);
}

export function createPostgresEmailVerificationCodeStore(): EmailVerificationCodeStore {
  return {
    async issue(input) {
      return db.transaction(async (tx) => {
        // Serialise concurrent issue calls per user so exactly one outstanding
        // code can exist after simultaneous sign-up/resend requests.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`email_verification_code:${input.userId}`}))`);
        await tx.delete(s.emailVerificationCodes).where(eq(s.emailVerificationCodes.userId, input.userId));
        const [row] = await tx
          .insert(s.emailVerificationCodes)
          .values({
            id: `evc_${crypto.randomBytes(10).toString('hex')}`,
            userId: input.userId,
            email: input.email,
            codeHash: input.codeHash,
            attempts: 0,
            maxAttempts: input.maxAttempts,
            expiresAt: input.expiresAt,
            lastAttemptAt: null,
            consumedAt: null,
            createdAt: input.now,
          })
          .returning();
        if (!row) throw new Error('Email verification code insert returned no row.');
        return row;
      });
    },
    async findActive(userId) {
      const [row] = await db
        .select()
        .from(s.emailVerificationCodes)
        .where(and(eq(s.emailVerificationCodes.userId, userId), isNull(s.emailVerificationCodes.consumedAt)))
        .orderBy(desc(s.emailVerificationCodes.createdAt))
        .limit(1);
      return row ?? null;
    },
    async recordFailedAttempt(id, now, maxAttempts) {
      const [row] = await db
        .update(s.emailVerificationCodes)
        .set({ attempts: sql`${s.emailVerificationCodes.attempts} + 1`, lastAttemptAt: now })
        .where(
          and(
            eq(s.emailVerificationCodes.id, id),
            isNull(s.emailVerificationCodes.consumedAt),
            lt(s.emailVerificationCodes.attempts, maxAttempts),
          ),
        )
        .returning({ attempts: s.emailVerificationCodes.attempts });
      return row ?? null;
    },
    async consume(id, now) {
      const [row] = await db
        .update(s.emailVerificationCodes)
        .set({ consumedAt: now, lastAttemptAt: now })
        .where(
          and(
            eq(s.emailVerificationCodes.id, id),
            isNull(s.emailVerificationCodes.consumedAt),
            lt(s.emailVerificationCodes.attempts, s.emailVerificationCodes.maxAttempts),
            gt(s.emailVerificationCodes.expiresAt, now),
          ),
        )
        .returning();
      return row ?? null;
    },
    async invalidateActive(userId, now) {
      const rows = await db
        .update(s.emailVerificationCodes)
        .set({ consumedAt: now })
        .where(and(eq(s.emailVerificationCodes.userId, userId), isNull(s.emailVerificationCodes.consumedAt)))
        .returning({ id: s.emailVerificationCodes.id });
      return rows.length;
    },
  };
}

export type VerifyEmailVerificationCodeResult =
  | { ok: true; userId: string }
  | { ok: false; reason: 'invalid' | 'expired' | 'locked' | 'unavailable' };

export interface EmailVerificationCodeService {
  issue(userId: string, email: string): Promise<{ code: string; expiresAt: Date } | null>;
  verify(userId: string, email: string, code: string): Promise<VerifyEmailVerificationCodeResult>;
  invalidate(userId: string): Promise<number>;
}

export interface EmailVerificationCodeServiceOptions {
  store?: EmailVerificationCodeStore;
  now?: () => Date;
  /** Explicit secret (tests); when omitted the current SESSION_SECRET is read per call. */
  secret?: string;
  codeGenerator?: () => string;
}

export function createEmailVerificationCodeService(options: EmailVerificationCodeServiceOptions = {}): EmailVerificationCodeService {
  const store = options.store ?? createPostgresEmailVerificationCodeStore();
  const clock = options.now ?? (() => new Date());
  const codeGenerator = options.codeGenerator ?? (() => generateEmailVerificationCode());
  const secretForCall = (): string | null => (options.secret === undefined ? verificationCodeSecret() : options.secret || null);

  return {
    async issue(userId, email) {
      const secret = secretForCall();
      if (!secret || !userId || !String(email || '').trim()) return null;
      const normalizedEmail = String(email).trim().toLowerCase();
      const code = codeGenerator();
      if (!CODE_RE.test(code)) throw new Error('Email verification code generator produced an invalid code.');
      const codeHash = hashEmailVerificationCode({ userId, email: normalizedEmail, code, secret });
      if (!codeHash) return null;
      const now = clock();
      const expiresAt = new Date(now.getTime() + EMAIL_VERIFICATION_CODE_TTL_MS);
      const row = await store.issue({
        userId,
        email: normalizedEmail,
        codeHash,
        maxAttempts: EMAIL_VERIFICATION_MAX_ATTEMPTS,
        expiresAt,
        now,
      });
      return { code, expiresAt: row.expiresAt };
    },

    async verify(userId, email, rawCode) {
      const code = String(rawCode ?? '').trim();
      if (!CODE_RE.test(code)) return { ok: false, reason: 'invalid' };
      const secret = secretForCall();
      if (!secret || !userId || !String(email || '').trim()) return { ok: false, reason: 'unavailable' };
      const normalizedEmail = String(email).trim().toLowerCase();
      const now = clock();
      const active = await store.findActive(userId);
      if (!active) return { ok: false, reason: 'invalid' };
      // The digest is bound to the normalised email recorded at issue time.
      if (active.email.trim().toLowerCase() !== normalizedEmail) return { ok: false, reason: 'invalid' };
      if (active.expiresAt.getTime() <= now.getTime()) {
        await store.invalidateActive(userId, now).catch(() => undefined);
        return { ok: false, reason: 'expired' };
      }
      if (active.attempts >= active.maxAttempts) return { ok: false, reason: 'locked' };

      const candidate = hashEmailVerificationCode({ userId, email: normalizedEmail, code, secret });
      if (!candidate || !safeHashEquals(candidate, active.codeHash)) {
        const updated = await store.recordFailedAttempt(active.id, now, active.maxAttempts);
        if (!updated) return { ok: false, reason: 'invalid' };
        return { ok: false, reason: updated.attempts >= active.maxAttempts ? 'locked' : 'invalid' };
      }

      // Single-use: the conditional UPDATE is the authority. A replayed or
      // concurrently-issued/invalidated code cannot consume a second time.
      const consumed = await store.consume(active.id, now);
      if (!consumed) return { ok: false, reason: 'invalid' };
      return { ok: true, userId };
    },

    async invalidate(userId) {
      return store.invalidateActive(userId, clock());
    },
  };
}

/** Process-wide service used by the auth routes; reads SESSION_SECRET per call. */
export const emailVerificationCodeService = createEmailVerificationCodeService();
