import crypto from 'node:crypto';
import type { BetterAuthOptions, DBAdapter, DBTransactionAdapter, Where } from 'better-auth';

/**
 * At-rest protection for Better Auth bearer credentials.
 *
 * Better Auth stores `better_auth_session.token` verbatim and hands the same
 * value to the browser as the signed session cookie. The session routes also
 * read that token back from the database and pass it into `updateSession` /
 * `deleteSession` (session refresh, expiry cleanup, revoke-other-sessions), so
 * a one-way hash cannot be used: the raw token is needed to re-issue the
 * cookie. Instead this module wraps the configured adapter and applies
 * deterministic authenticated encryption to the token columns, transparently:
 *
 *   - writes (create/update/updateMany): plaintext -> `enc:bat1:<iv|tag|ct>`
 *   - reads  (findOne/findMany/update/create/...): ciphertext -> plaintext
 *   - lookups (where on a protected field): the plaintext is encrypted first so
 *     equality / `in` queries still match, and the legacy plaintext form is
 *     also accepted so rows written before this wrapper are still found.
 *
 * Determinism is required because `session.token` is a lookup key (and has a
 * UNIQUE index). A synthetic IV is derived with HMAC-SHA256 from the plaintext
 * and the field-bound AAD; AES-256-GCM then encrypts under a purpose-derived
 * key. Identical tokens map to identical ciphertexts (safe: session tokens are
 * 32 random alphanumeric characters), and ciphertext cannot be moved between
 * fields or models because the AAD binds `model.field`.
 *
 * Key material is derived with HKDF-SHA256 from the same secret Better Auth
 * uses to sign cookies (`BETTER_AUTH_SECRET || SESSION_SECRET`). Separation
 * from the cookie-signing key is guaranteed by distinct HKDF info labels.
 * Rotating that secret already invalidates every Better Auth cookie, so old
 * session ciphertexts becoming unreadable is consistent with a forced sign-in.
 *
 * Legacy plaintext rows: reads return them unchanged (the cookie still carries
 * the raw token). `update` on a session targeted by raw token opportunistically
 * rewrites the stored token as ciphertext, so the normal sliding-window refresh
 * migrates active sessions; deletes match both forms. Remaining legacy rows
 * expire with the normal session lifetime (7 days by default).
 *
 * Account OAuth tokens (`accessToken`, `refreshToken`, `idToken`) are protected
 * the same way even though no social provider is configured today, so enabling
 * one later cannot silently reintroduce plaintext token storage.
 *
 * NOTE: this wrapper operates on the adapter factory's public surface (logical
 * model and field names), not on Drizzle internals, and wraps the adapter
 * handed to `transaction()` callbacks too. `better_auth_verification.value` is
 * not covered here: in the enabled flows it stores a user id, not a secret
 * (the reset/verification token lives in `identifier`; those Better Auth flows
 * are disabled in this app, and `verification.storeIdentifier: "hashed"` is set
 * in src/server/betterAuth.ts for defence in depth).
 */

export const BETTER_AUTH_TOKEN_ENVELOPE_PREFIX = 'enc:bat1:';

const IV_BYTES = 12;
const TAG_BYTES = 16;
const HKDF_SALT = 'tessera-better-auth-token-at-rest-v1';
const ENCRYPTION_INFO = 'tessera:better-auth-token:enc:v1:encryption';
const IV_INFO = 'tessera:better-auth-token:enc:v1:iv';
const AAD_PREFIX = 'tessera:better-auth-token:enc:v1:';

/**
 * Logical Better Auth model -> fields that must never sit plaintext in the DB.
 * Only bearer credentials belong here; password hashes, emails and OAuth
 * metadata stay readable for normal auth queries.
 */
const PROTECTED_FIELDS: Readonly<Record<string, readonly string[]>> = {
  session: ['token'],
  account: ['accessToken', 'refreshToken', 'idToken'],
};

/** Accept both Better Auth's logical model names and our mapped table names. */
const MODEL_ALIASES: Readonly<Record<string, string>> = {
  session: 'session',
  better_auth_session: 'session',
  account: 'account',
  better_auth_account: 'account',
};

interface TokenKeys {
  encKey: Buffer;
  ivKey: Buffer;
}

type Row = Record<string, any>;

/** True when a stored value is an envelope produced by this module. */
export function isBetterAuthTokenEnvelope(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(BETTER_AUTH_TOKEN_ENVELOPE_PREFIX);
}

function canonicalModel(model: string): string {
  return MODEL_ALIASES[model] ?? model;
}

function protectedFields(model: string): readonly string[] {
  return PROTECTED_FIELDS[canonicalModel(model)] ?? [];
}

function aadFor(model: string, field: string): Buffer {
  return Buffer.from(`${AAD_PREFIX}${model}.${field}`, 'utf8');
}

function deriveTokenKeys(secret: string): TokenKeys {
  if (typeof secret !== 'string' || secret.trim().length === 0) {
    throw new Error('Better Auth token protection requires BETTER_AUTH_SECRET or SESSION_SECRET.');
  }
  const root = Buffer.from(secret, 'utf8');
  const derive = (info: string): Buffer =>
    Buffer.from(crypto.hkdfSync('sha256', root, Buffer.from(HKDF_SALT, 'utf8'), Buffer.from(info, 'utf8'), 32));
  return { encKey: derive(ENCRYPTION_INFO), ivKey: derive(IV_INFO) };
}

function syntheticIv(keys: TokenKeys, aad: Buffer, plaintext: string): Buffer {
  return crypto
    .createHmac('sha256', keys.ivKey)
    .update(aad)
    .update(Buffer.from([0]))
    .update(plaintext, 'utf8')
    .digest()
    .subarray(0, IV_BYTES);
}

/** Deterministically encrypt one token value, binding it to `model.field`. */
export function encryptBetterAuthToken(plaintext: string, model: string, field: string, secret: string): string {
  const canonical = canonicalModel(model);
  return encryptBetterAuthTokenWithKeys(plaintext, canonical, field, deriveTokenKeys(secret));
}

/** Decrypt and authenticate an envelope; throws a generic error on any mismatch. */
export function decryptBetterAuthToken(envelope: string, model: string, field: string, secret: string): string {
  const canonical = canonicalModel(model);
  if (!isBetterAuthTokenEnvelope(envelope)) throw new Error('Unsupported Better Auth token envelope.');
  return decryptValueWithKeys(envelope, canonical, field, deriveTokenKeys(secret));
}

function encryptFields(model: string, data: Row, keys: TokenKeys): Row {
  const fields = protectedFields(model);
  if (!fields.length || !data || typeof data !== 'object' || Array.isArray(data)) return data;
  const canonical = canonicalModel(model);
  let out: Row | null = null;
  for (const field of fields) {
    const value = data[field];
    if (typeof value === 'string' && value.length > 0 && !isBetterAuthTokenEnvelope(value)) {
      out ??= { ...data };
      out[field] = encryptBetterAuthTokenWithKeys(value, canonical, field, keys);
    }
  }
  return out ?? data;
}

// Internal fast path so a single adapter call derives keys once instead of once per field.
function encryptBetterAuthTokenWithKeys(plaintext: string, canonicalModelName: string, field: string, keys: TokenKeys): string {
  const aad = aadFor(canonicalModelName, field);
  const iv = syntheticIv(keys, aad, plaintext);
  const cipher = crypto.createCipheriv('aes-256-gcm', keys.encKey, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${BETTER_AUTH_TOKEN_ENVELOPE_PREFIX}${Buffer.concat([iv, tag, ciphertext]).toString('base64url')}`;
}

function decryptValueWithKeys(envelope: string, canonicalModelName: string, field: string, keys: TokenKeys): string {
  const raw = Buffer.from(envelope.slice(BETTER_AUTH_TOKEN_ENVELOPE_PREFIX.length), 'base64url');
  if (raw.length < IV_BYTES + TAG_BYTES + 1) throw new Error('Better Auth token envelope is malformed.');
  const iv = raw.subarray(0, IV_BYTES);
  const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = raw.subarray(IV_BYTES + TAG_BYTES);
  const aad = aadFor(canonicalModelName, field);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', keys.encKey, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const expectedIv = syntheticIv(keys, aad, plaintext);
    if (expectedIv.length !== iv.length || !crypto.timingSafeEqual(expectedIv, iv)) {
      throw new Error('Synthetic IV mismatch.');
    }
    return plaintext;
  } catch {
    throw new Error(`Stored Better Auth ${canonicalModelName}.${field} value could not be decrypted.`);
  }
}

function decryptRow(model: string, row: any, keys: TokenKeys): any {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
  const fields = protectedFields(model);
  if (!fields.length) return row;
  const canonical = canonicalModel(model);
  let out: Row | null = null;
  for (const field of fields) {
    const value = row[field];
    if (isBetterAuthTokenEnvelope(value)) {
      const next: Row = out ?? { ...row };
      next[field] = decryptValueWithKeys(value, canonical, field, keys);
      out = next;
    }
  }
  return out ?? row;
}

interface TransformedWhere {
  where: Where[] | undefined;
  /** Raw plaintext token from an `eq` clause on `session.token`, if any. */
  rawSessionToken?: string;
}

function transformWhere(model: string, where: Where[] | undefined, keys: TokenKeys): TransformedWhere {
  const fields = protectedFields(model);
  if (!where || where.length === 0 || fields.length === 0) return { where };
  const canonical = canonicalModel(model);
  const out: Where[] = [];
  let changed = false;
  let rawSessionToken: string | undefined;

  for (const clause of where) {
    const field = clause.field;
    const operator = clause.operator ?? 'eq';
    const supported = operator === 'eq' || operator === 'in';
    if (!fields.includes(field) || !supported) {
      out.push(clause);
      continue;
    }

    // A clause already carrying ciphertext is a direct DB-form lookup; leave it
    // alone so callers that obtained the stored token still match exactly.
    if (operator === 'eq') {
      const value = clause.value;
      if (typeof value !== 'string' || value.length === 0 || isBetterAuthTokenEnvelope(value)) {
        out.push(clause);
        continue;
      }
      // Do not move an AND token clause into the OR group if the caller already
      // uses OR connectors; semantics of such a mixed predicate are ambiguous.
      const otherOr = where.some((other) => other !== clause && other.connector === 'OR');
      if (otherOr) {
        out.push({ ...clause, value: encryptBetterAuthTokenWithKeys(value, canonical, field, keys) });
        changed = true;
        continue;
      }
      out.push(
        { ...clause, value: encryptBetterAuthTokenWithKeys(value, canonical, field, keys), connector: 'OR' },
        { ...clause, value, connector: 'OR' },
      );
      changed = true;
      if (canonical === 'session' && field === 'token') rawSessionToken = value;
      continue;
    }

    // operator === 'in'
    const value = clause.value;
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
      out.push(clause);
      continue;
    }
    const strings = value as string[];
    const rawValues = strings.filter((entry) => entry.length > 0 && !isBetterAuthTokenEnvelope(entry));
    if (rawValues.length === 0) {
      out.push(clause);
      continue;
    }
    const otherOr = where.some((other) => other !== clause && other.connector === 'OR');
    const encryptedValues = strings.map((entry) =>
      entry.length > 0 && !isBetterAuthTokenEnvelope(entry)
        ? encryptBetterAuthTokenWithKeys(entry, canonical, field, keys)
        : entry,
    );
    changed = true;
    if (otherOr) {
      out.push({ ...clause, value: encryptedValues });
      continue;
    }
    out.push({ ...clause, value: encryptedValues, connector: 'OR' }, { ...clause, value: rawValues, connector: 'OR' });
  }

  return { where: changed ? out : where, rawSessionToken };
}

/**
 * Wrap a Better Auth adapter factory so session and account bearer tokens are
 * encrypted at rest while Better Auth continues to see raw values.
 *
 * `secret` must be the same value passed to `betterAuth({ secret })`
 * (`BETTER_AUTH_SECRET || SESSION_SECRET`).
 */
export function protectBetterAuthTokenStorage(
  baseFactory: (options: BetterAuthOptions) => DBAdapter,
  config: { secret: string | undefined },
): (options: BetterAuthOptions) => DBAdapter {
  const secret = String(config.secret ?? '');

  return (options: BetterAuthOptions): DBAdapter => {
    const base = baseFactory(options);
    // Derive lazily on the first token operation. Production boot already
    // requires SESSION_SECRET via validateProductionConfig; deferring the
    // derivation keeps route-only/test imports of the auth module from failing
    // while still failing closed before any session/token read or write.
    let cachedKeys: TokenKeys | null = null;
    const getKeys = (): TokenKeys => (cachedKeys ??= deriveTokenKeys(secret));
    return wrapAdapter(base, getKeys);
  };
}

function wrapAdapter(base: DBAdapter, getKeys: () => TokenKeys): DBAdapter {
  const build = (b: DBAdapter): DBAdapter => {
    let wrapped: DBAdapter;
    // The wrapper talks to the base adapter through dynamic dispatch: methods
    // are generic on DBAdapter and args are forwarded verbatim, so a loose view
    // keeps the pass-through code readable.
    const raw = b as unknown as Row;
    const adapter: Row = {
      ...b,
      async create(args: Row) {
        const keys = getKeys();
        const model = String(args.model);
        const data = encryptFields(model, args.data, keys);
        const created = await raw.create({ ...args, data });
        return decryptRow(model, created, keys);
      },
      async findOne(args: Row) {
        const keys = getKeys();
        const model = String(args.model);
        const { where } = transformWhere(model, args.where, keys);
        const row = await raw.findOne({ ...args, where });
        return decryptRow(model, row, keys);
      },
      async findMany(args: Row) {
        const keys = getKeys();
        const model = String(args.model);
        const { where } = transformWhere(model, args.where, keys);
        const rows = await raw.findMany({ ...args, where });
        return Array.isArray(rows) ? rows.map((row) => decryptRow(model, row, keys)) : rows;
      },
      async count(args: Row) {
        const keys = getKeys();
        const model = String(args.model);
        const { where } = transformWhere(model, args.where, keys);
        return raw.count({ ...args, where });
      },
      async update(args: Row) {
        const keys = getKeys();
        const model = String(args.model);
        const { where, rawSessionToken } = transformWhere(model, args.where, keys);
        let update = encryptFields(model, args.update, keys);
        // Migrate a legacy plaintext session row on its next write (refresh).
        if (canonicalModel(model) === 'session' && rawSessionToken && update['token'] === undefined) {
          update = { ...update, token: encryptBetterAuthTokenWithKeys(rawSessionToken, 'session', 'token', keys) };
        }
        const updated = await raw.update({ ...args, where, update });
        return decryptRow(model, updated, keys);
      },
      async updateMany(args: Row) {
        const keys = getKeys();
        const model = String(args.model);
        const { where, rawSessionToken } = transformWhere(model, args.where, keys);
        let update = encryptFields(model, args.update, keys);
        if (canonicalModel(model) === 'session' && rawSessionToken && update['token'] === undefined) {
          update = { ...update, token: encryptBetterAuthTokenWithKeys(rawSessionToken, 'session', 'token', keys) };
        }
        return raw.updateMany({ ...args, where, update });
      },
      async delete(args: Row) {
        const keys = getKeys();
        const model = String(args.model);
        const { where } = transformWhere(model, args.where, keys);
        return raw.delete({ ...args, where });
      },
      async deleteMany(args: Row) {
        const keys = getKeys();
        const model = String(args.model);
        const { where } = transformWhere(model, args.where, keys);
        return raw.deleteMany({ ...args, where });
      },
      async consumeOne(args: Row) {
        const keys = getKeys();
        const model = String(args.model);
        const { where } = transformWhere(model, args.where, keys);
        if (typeof raw.consumeOne !== 'function') {
          throw new Error('Wrapped Better Auth adapter does not implement consumeOne.');
        }
        const row = await raw.consumeOne({ ...args, where });
        return decryptRow(model, row, keys);
      },
      async incrementOne(args: Row) {
        const keys = getKeys();
        const model = String(args.model);
        const { where } = transformWhere(model, args.where, keys);
        if (typeof raw.incrementOne !== 'function') {
          throw new Error('Wrapped Better Auth adapter does not implement incrementOne.');
        }
        const set = args.set ? encryptFields(model, args.set, keys) : args.set;
        const row = await raw.incrementOne({ ...args, where, set });
        return decryptRow(model, row, keys);
      },
      async transaction(callback: (trx: DBTransactionAdapter) => Promise<unknown>) {
        if (typeof raw.transaction !== 'function') {
          // Already a transaction-bound adapter: join it instead of nesting.
          return callback(wrapped as unknown as DBTransactionAdapter);
        }
        return raw.transaction(async (trx: DBAdapter) => callback(build(trx)));
      },
    };
    wrapped = adapter as unknown as DBAdapter;
    return wrapped;
  };

  return build(base);
}
