import crypto from 'node:crypto';
import { isSafeInternalNext } from '../../domain/signupIntent.ts';

const SCRYPT_KEYLEN = 64;
const SALT_BYTES = 16;

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
}

/**
 * Pre-2027 legacy work factor. Existing rows use hex hash + hex salt columns,
 * and Better Auth credential rows use `scrypt-v1$16384$8$1$<salt>$<hash>`.
 * These parameters are frozen forever so legacy credentials keep verifying.
 */
export const LEGACY_SCRYPT_PARAMS: Readonly<ScryptParams> = Object.freeze({ N: 16384, r: 8, p: 1 });

/**
 * OWASP Password Storage Cheat Sheet scrypt option N=2^15, r=8, p=3
 * (32 MiB, ~786k N*r*p work: ~6x the legacy 16 MiB / 131k work).
 *
 * Deployment is Render `2c-4g` x 2 instances. Benchmarked candidates:
 *   N=2^15,r=8,p=3  (32 MiB)  median ~0.90-1.43s
 *   N=2^16,r=8,p=2  (64 MiB)  median ~1.69-1.70s
 *   N=2^17,r=8,p=1 (128 MiB)  median ~1.14-2.02s
 * Across runs on a shared 12-logical-CPU Windows host under variable load, the
 * implemented async path measured (median): p=3 hash/verify ~0.51-0.55s with
 * 32.1 MiB peak RSS delta; p=2 ~0.73-0.82s with 64.1 MiB; p=1 ~0.78-0.79s with
 * 128.1 MiB. The OWASP-listed p=3 profile had the lowest latency and 4x less
 * memory than N=2^17, leaving headroom for two concurrent hashes per 2-vCPU
 * instance (bounded below) and two instances. Production defaults are never
 * downgraded by test/env settings.
 */
export const DEFAULT_SCRYPT_PARAMS: Readonly<ScryptParams> = Object.freeze({ N: 32768, r: 8, p: 3 });

export const PASSWORD_HASH_V1_PREFIX = 'scrypt-v1';
export const PASSWORD_HASH_V2_PREFIX = 'scrypt-v2';

const SCRYPT_PARAMS_ENV = 'AUTH_SCRYPT_PARAMS';
const SCRYPT_PARAMS_ENV_MAX = 'AUTH_SCRYPT_MAX_CONCURRENCY';
const SCRYPT_QUEUE_ENV_MAX = 'AUTH_SCRYPT_MAX_QUEUE';
const SCRYPT_QUEUE_TIMEOUT_ENV = 'AUTH_SCRYPT_QUEUE_TIMEOUT_MS';

// Bounds for self-describing hashes read back from storage. They stop a corrupt
// or malicious row from forcing unbounded memory/CPU work during verification.
const MIN_N = 1024;
const MAX_N = 1 << 20;
const MIN_R = 1;
const MAX_R = 32;
const MIN_P = 1;
const MAX_P = 16;
const MAX_MEMORY_BYTES = 256 * 1024 * 1024;
const MAX_WORK = 4 * 1024 * 1024; // N * r * p

const SELF_DESCRIBING_HASH_RE = /^scrypt-v([12])\$(\d{1,7})\$(\d{1,2})\$(\d{1,2})\$([0-9a-f]{32})\$([0-9a-f]{128})$/i;
const LEGACY_HASH_RE = /^[0-9a-f]{128}$/i;
const LEGACY_SALT_RE = /^[0-9a-f]{32}$/i;

export interface ParsedScryptHash {
  version: 1 | 2;
  params: ScryptParams;
  salt: string;
  hash: string;
}

function isPowerOfTwo(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0 && (value & (value - 1)) === 0;
}

function scryptParamsWithinBounds(params: ScryptParams): boolean {
  return (
    isPowerOfTwo(params.N) &&
    params.N >= MIN_N &&
    params.N <= MAX_N &&
    Number.isSafeInteger(params.r) &&
    params.r >= MIN_R &&
    params.r <= MAX_R &&
    Number.isSafeInteger(params.p) &&
    params.p >= MIN_P &&
    params.p <= MAX_P &&
    128 * params.N * params.r <= MAX_MEMORY_BYTES &&
    params.N * params.r * params.p <= MAX_WORK
  );
}

function assertScryptParams(params: ScryptParams): void {
  if (!scryptParamsWithinBounds(params)) {
    throw new RangeError('Unsupported scrypt parameters.');
  }
}

function parseScryptParamsSpec(spec: string): ScryptParams | null {
  const parts = spec.split(',').map((part) => part.trim());
  if (parts.length !== 3) return null;
  const [N, r, p] = parts.map((part) => Number(part));
  if (!Number.isSafeInteger(N) || !Number.isSafeInteger(r) || !Number.isSafeInteger(p)) return null;
  const params = { N: N as number, r: r as number, p: p as number };
  return scryptParamsWithinBounds(params) ? params : null;
}

let warnedProductionOverride = false;

/**
 * Resolve the scrypt work profile.
 *
 * Production always uses DEFAULT_SCRYPT_PARAMS. `AUTH_SCRYPT_PARAMS="N,r,p"`
 * exists only so tests/benchmarks in non-production environments can stay fast;
 * it is ignored (with one warning) when NODE_ENV=production. Callers may pass
 * explicit params (unit tests only); no auth route does.
 */
function resolveScryptParams(explicit?: ScryptParams): ScryptParams {
  if (explicit) {
    assertScryptParams(explicit);
    return { N: explicit.N, r: explicit.r, p: explicit.p };
  }
  const raw = process.env[SCRYPT_PARAMS_ENV];
  if (raw) {
    if (process.env['NODE_ENV'] === 'production') {
      if (!warnedProductionOverride) {
        warnedProductionOverride = true;
        console.warn(`${SCRYPT_PARAMS_ENV} is ignored in production; using built-in scrypt parameters.`);
      }
    } else {
      const parsed = parseScryptParamsSpec(raw);
      if (parsed) return parsed;
      console.warn(`Ignoring invalid ${SCRYPT_PARAMS_ENV}; using built-in scrypt parameters.`);
    }
  }
  return { N: DEFAULT_SCRYPT_PARAMS.N, r: DEFAULT_SCRYPT_PARAMS.r, p: DEFAULT_SCRYPT_PARAMS.p };
}

function readBoundedIntEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function scryptMaxConcurrency(): number {
  // Two vCPUs per Render instance: two in-flight scrypt calls use both cores
  // without letting login bursts exhaust memory or starve the event loop.
  return readBoundedIntEnv(SCRYPT_PARAMS_ENV_MAX, 2, 1, 16);
}

function scryptMaxQueue(): number {
  return readBoundedIntEnv(SCRYPT_QUEUE_ENV_MAX, 32, 0, 1024);
}

function scryptQueueTimeoutMs(): number {
  return readBoundedIntEnv(SCRYPT_QUEUE_TIMEOUT_ENV, 15_000, 100, 120_000);
}

/** Raised when the bounded scrypt queue is full or a waiter times out. */
export class PasswordWorkBusyError extends Error {
  readonly reason: 'queue-full' | 'timeout';

  constructor(reason: 'queue-full' | 'timeout') {
    super(
      reason === 'queue-full'
        ? 'Password hashing queue is full; retry shortly.'
        : 'Password hashing timed out waiting for capacity; retry shortly.',
    );
    this.name = 'PasswordWorkBusyError';
    this.reason = reason;
  }
}

interface ScryptWaiter {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

let activeScryptCalls = 0;
const scryptWaiters: ScryptWaiter[] = [];

function releaseScryptSlot(): void {
  activeScryptCalls = Math.max(0, activeScryptCalls - 1);
  while (scryptWaiters.length > 0 && activeScryptCalls < scryptMaxConcurrency()) {
    const waiter = scryptWaiters.shift();
    if (!waiter) break;
    activeScryptCalls += 1;
    waiter.resolve();
  }
}

function acquireScryptSlot(): Promise<() => void> {
  if (activeScryptCalls < scryptMaxConcurrency()) {
    activeScryptCalls += 1;
    return Promise.resolve(releaseScryptSlot);
  }
  if (scryptWaiters.length >= scryptMaxQueue()) {
    return Promise.reject(new PasswordWorkBusyError('queue-full'));
  }
  return new Promise<() => void>((resolve, reject) => {
    const waiter: ScryptWaiter = {
      resolve: () => {
        clearTimeout(waiter.timer);
        resolve(releaseScryptSlot);
      },
      reject,
      timer: setTimeout(() => {
        const index = scryptWaiters.indexOf(waiter);
        if (index >= 0) scryptWaiters.splice(index, 1);
        reject(new PasswordWorkBusyError('timeout'));
      }, scryptQueueTimeoutMs()),
    };
    waiter.timer.unref?.();
    scryptWaiters.push(waiter);
  });
}

function runScryptWork(password: string, salt: string, params: ScryptParams): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const maxmem = 128 * params.N * params.r + 1024 * 1024;
    crypto.scrypt(
      password,
      salt,
      SCRYPT_KEYLEN,
      { N: params.N, r: params.r, p: params.p, maxmem },
      (error, derivedKey) => {
        if (error) reject(error);
        else resolve(derivedKey);
      },
    );
  });
}

/**
 * Async, memory-bounded scrypt. Hashing/verification never blocks the event loop
 * and never exceeds `AUTH_SCRYPT_MAX_CONCURRENCY` concurrent derivations; extra
 * callers wait in a bounded FIFO queue (32 by default) for at most 15 seconds.
 */
async function runScrypt(password: string, salt: string, params: ScryptParams): Promise<Buffer> {
  assertScryptParams(params);
  const release = await acquireScryptSlot();
  try {
    return await runScryptWork(password, salt, params);
  } finally {
    release();
  }
}

/** Serialize a self-describing scrypt hash (`scrypt-v1$...` or `scrypt-v2$...`). */
export function encodeScryptHash(version: 1 | 2, params: ScryptParams, salt: string, hash: string): string {
  assertScryptParams(params);
  if (!LEGACY_SALT_RE.test(salt) || !LEGACY_HASH_RE.test(hash)) {
    throw new RangeError('Invalid scrypt salt or hash encoding.');
  }
  // Preserve input hex case: legacy scrypt-v1 verification passed the stored
  // salt string to scrypt verbatim, so rewriting its case could change the KDF.
  return `scrypt-v${version}$${params.N}$${params.r}$${params.p}$${salt}$${hash}`;
}

/**
 * Parse a versioned, self-describing scrypt hash. Returns null for unknown
 * versions, malformed fields, or parameters outside the safe work/memory bounds.
 */
export function parseScryptHash(value: unknown): ParsedScryptHash | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return null;
  const match = SELF_DESCRIBING_HASH_RE.exec(value);
  if (!match) return null;
  const version = Number(match[1]) as 1 | 2;
  const params = { N: Number(match[2]), r: Number(match[3]), p: Number(match[4]) };
  if (!scryptParamsWithinBounds(params)) return null;
  return { version, params, salt: match[5] as string, hash: match[6] as string };
}

/** True when `hash` is a v2 credential using the current runtime work profile. */
export function isCurrentPasswordHash(hash: string | null | undefined): boolean {
  if (typeof hash !== 'string') return false;
  const parsed = parseScryptHash(hash);
  if (!parsed || parsed.version !== 2) return false;
  const current = resolveScryptParams();
  return (
    parsed.params.N === current.N &&
    parsed.params.r === current.r &&
    parsed.params.p === current.p
  );
}

function timingSafeHexEqual(expectedHex: string, actual: Buffer): boolean {
  const expected = Buffer.from(expectedHex, 'hex');
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export interface PasswordWorkOptions {
  /** Test/benchmark-only work profile override. Never set by request handlers. */
  params?: ScryptParams;
}

/**
 * Hash a password with the current scrypt profile. `hash` is the self-describing
 * `scrypt-v2$N$r$p$salt$hash` value stored in BOTH users.password_hash and
 * better_auth_account.password; `salt` is also kept in users.password_salt for
 * rollback compatibility with legacy readers.
 */
export async function hashPassword(password: string, options: PasswordWorkOptions = {}): Promise<{ hash: string; salt: string }> {
  const params = resolveScryptParams(options.params);
  const salt = crypto.randomBytes(SALT_BYTES).toString('hex');
  const actual = await runScrypt(password, salt, params);
  return { hash: encodeScryptHash(2, params, salt, actual.toString('hex')), salt };
}

// Constant-work dummy for unknown accounts: pays the same scrypt cost as a real
// check so response timing does not reveal whether the email exists.
const DUMMY_SALT = '00'.repeat(SALT_BYTES);

export async function timingEqualizer(password: string, options: PasswordWorkOptions = {}): Promise<void> {
  const params = resolveScryptParams(options.params);
  try {
    await runScrypt(password, DUMMY_SALT, params);
  } catch (error) {
    if (error instanceof PasswordWorkBusyError) throw error;
    /* equalize only */
  }
}

/**
 * Legacy formats use 131,072 N*r*p work versus the current profile's 786,432.
 * After a legacy check, pay the difference as one additional scrypt so a legacy
 * account is not measurably faster than an unknown account or a current-format
 * account (unknown-account equalization stays at the full current work).
 * Weak test overrides skip padding because their target work is below legacy.
 */
async function padLegacyVerificationWork(password: string, options: PasswordWorkOptions): Promise<void> {
  const target = resolveScryptParams(options.params);
  const legacyWork = LEGACY_SCRYPT_PARAMS.N * LEGACY_SCRYPT_PARAMS.r * LEGACY_SCRYPT_PARAMS.p;
  const targetWork = target.N * target.r * target.p;
  if (targetWork <= legacyWork) return;
  const paddingP = Math.ceil((targetWork - legacyWork) / (LEGACY_SCRYPT_PARAMS.N * LEGACY_SCRYPT_PARAMS.r));
  if (paddingP < 1 || paddingP > MAX_P) return;
  await runScrypt(password, DUMMY_SALT, { N: LEGACY_SCRYPT_PARAMS.N, r: LEGACY_SCRYPT_PARAMS.r, p: paddingP });
}

/**
 * Verify a password against any supported stored representation:
 *   - `scrypt-v2$N$r$p$salt$hash` (current, self-describing; also accepted in
 *     users.password_hash) and legacy `scrypt-v1$...` Better Auth strings;
 *   - legacy `users.password_hash` hex + `users.password_salt` hex with the
 *     frozen N=16384,r=8,p=1 profile.
 * Malformed or unknown encodings fail closed after paying dummy work so a
 * corrupt row is not observably cheaper than a wrong password. Digest
 * comparison is always constant-time.
 */
export async function verifyPassword(
  password: string,
  hash: string | null | undefined,
  salt: string | null | undefined,
  options: PasswordWorkOptions = {},
): Promise<boolean> {
  const parsed = parseScryptHash(hash);
  if (parsed) {
    try {
      const actual = await runScrypt(password, parsed.salt, parsed.params);
      const matches = timingSafeHexEqual(parsed.hash, actual);
      if (parsed.version === 1) await padLegacyVerificationWork(password, options);
      return matches;
    } catch (error) {
      if (error instanceof PasswordWorkBusyError) throw error;
      return false;
    }
  }
  if (typeof hash === 'string' && LEGACY_HASH_RE.test(hash) && typeof salt === 'string' && LEGACY_SALT_RE.test(salt)) {
    try {
      const actual = await runScrypt(password, salt, LEGACY_SCRYPT_PARAMS);
      const matches = timingSafeHexEqual(hash, actual);
      await padLegacyVerificationWork(password, options);
      return matches;
    } catch (error) {
      if (error instanceof PasswordWorkBusyError) throw error;
      return false;
    }
  }
  await timingEqualizer(password, options).catch(() => undefined);
  return false;
}

interface ResetClaims {
  sub: string;
  email: string;
  purpose: 'password_reset';
  exp: number;
  v?: number;
}

interface VerifyClaims {
  sub: string;
  email: string;
  purpose: 'email_verification';
  exp: number;
  /** Validated internal continuation (e.g. paid checkout) preserved across the link fallback. */
  next?: string;
}

function resetSecret(): string {
  return (process.env['SESSION_SECRET'] || '').trim();
}

export function mintPasswordResetToken(userId: string, email: string, ttlSeconds = 60 * 60, version = 0): string | null {
  const secret = resetSecret();
  if (!secret) return null;
  const payload = Buffer.from(
    JSON.stringify({ sub: userId, email, purpose: 'password_reset', exp: Math.floor(Date.now() / 1000) + ttlSeconds, v: version } satisfies ResetClaims),
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`pwreset.${payload}`).digest('base64url');
  return `${payload}.${sig}`;
}

export function mintEmailVerificationToken(userId: string, email: string, ttlSeconds = 60 * 60 * 24, next?: string): string | null {
  const secret = resetSecret();
  if (!secret) return null;
  const claims: VerifyClaims = { sub: userId, email, purpose: 'email_verification', exp: Math.floor(Date.now() / 1000) + ttlSeconds };
  // Only a same-origin internal path may ride inside the signed link; invalid
  // values are dropped rather than rejecting the whole verification link.
  if (isSafeInternalNext(next)) claims.next = next;
  const payload = Buffer.from(
    JSON.stringify(claims),
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`emailverify.${payload}`).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyEmailVerificationToken(token: string): VerifyClaims | null {
  const secret = resetSecret();
  if (!secret) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  try {
    const expected = crypto.createHmac('sha256', secret).update(`emailverify.${payload}`).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as VerifyClaims;
    if (claims.purpose !== 'email_verification' || !claims.sub || !claims.email) return null;
    if (typeof claims.exp !== 'number' || claims.exp * 1000 < Date.now()) return null;
    if (claims.next !== undefined && !isSafeInternalNext(claims.next)) delete claims.next;
    return claims;
  } catch {
    return null;
  }
}

export function verifyPasswordResetToken(token: string): ResetClaims | null {
  const secret = resetSecret();
  if (!secret) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  try {
    const expected = crypto.createHmac('sha256', secret).update(`pwreset.${payload}`).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as ResetClaims;
    if (claims.purpose !== 'password_reset' || !claims.sub || !claims.email) return null;
    if (typeof claims.exp !== 'number' || claims.exp * 1000 < Date.now()) return null;
    return claims;
  } catch {
    return null;
  }
}
