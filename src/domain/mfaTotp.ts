
import crypto from 'node:crypto';

// Self-contained TOTP (RFC 6238, HMAC-SHA1) with base32 (RFC 4648) secrets.
// No external authenticator dependency: speakeasy/otplib intentionally avoided.

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export interface TotpSecret {
  base32: string; // RFC 4648, unpadded (secret length is a multiple of 5 bytes)
  bytes: Buffer;
}

/** Random TOTP seed (default 20 bytes = 160 bits, SHA1 block size) base32-encoded. */
export function generateTotpSecret(bytes = 20): TotpSecret {
  const raw = crypto.randomBytes(bytes);
  return { base32: base32Encode(raw), bytes: raw };
}

/** RFC 4648 base32 encode (padding omitted; input length is a multiple of 5). */
export function base32Encode(input: Buffer): string {
  const out: string[] = [];
  for (let i = 0; i < input.length; i += 5) {
    const chunk = input.subarray(i, Math.min(i + 5, input.length));
    const bits: number[] = [];
    for (const b of chunk) for (let k = 7; k >= 0; k--) bits.push((b >> k) & 1);
    while (bits.length < 40) bits.push(0);
    for (let g = 0; g < 8; g++) {
      let v = 0;
      for (let k = 0; k < 5; k++) v = (v << 1) | bits[g * 5 + k];
      out.push(BASE32_ALPHABET[v]);
    }
  }
  return out.join('');
}

/** RFC 4648 base32 decode (case-insensitive; ignores spaces and '=' padding). */
export function base32Decode(input: string): Buffer {
  const cleaned = input.replace(/[=\s]/g, '').toUpperCase();
  const bits: number[] = [];
  for (const ch of cleaned) {
    const v = BASE32_ALPHABET.indexOf(ch);
    if (v < 0) throw new Error(`Invalid base32 character: ${ch}`);
    for (let k = 4; k >= 0; k--) bits.push((v >> k) & 1);
  }
  const bytes: number[] = [];
  for (let i = 0; i + 7 < bits.length; i += 8) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i + k];
    bytes.push(b);
  }
  return Buffer.from(bytes);
}

/** HOTP (RFC 4226) value for one counter, HMAC-SHA1, dynamic truncation. */
export function hotp(secret: Buffer, counter: number, digits = 6): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter), 0);
  const mac = crypto.createHmac('sha1', secret).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const code =
    (((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3]) %
    Math.pow(10, digits);
  return String(code).padStart(digits, '0');
}

/** TOTP (RFC 6238) code for a moment in time. */
export function totpAt(secret: Buffer, timestampMs: number, period = 30, digits = 6): string {
  const counter = Math.floor(timestampMs / 1000 / period);
  return hotp(secret, counter, digits);
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

export interface TotpVerifyResult {
  valid: boolean;
  matchedDriftSteps: number; // -1 | 0 | +1 window step that matched, 99 when none
  matchedStep?: number; // absolute time-step counter that matched (for replay prevention)
}

/**
 * Verify a TOTP code within a +/- window time steps (RFC 6238 clock skew).
 * `windowSteps` counts steps before/after now; the authenticator step is recomputed
 * for each candidate so replay of an old code inside the window stays possible by
 * design (documented in AUDIT_MFA.md; servers narrow this by consuming codes).
 */
export function verifyTotp(secretBase32: string, code: string, windowSteps = 1, period = 30, digits = 6, nowMs = Date.now()): TotpVerifyResult {
  const cleaned = String(code ?? '').replace(/\s/g, '');
  if (!/^\d+$/.test(cleaned) || cleaned.length !== digits) return { valid: false, matchedDriftSteps: 99 };
  let secret: Buffer;
  try {
    secret = base32Decode(secretBase32);
  } catch {
    return { valid: false, matchedDriftSteps: 99 };
  }
  if (secret.length === 0) return { valid: false, matchedDriftSteps: 99 };
  const step = Math.floor(nowMs / 1000 / period);
  for (let drift = -windowSteps; drift <= windowSteps; drift++) {
    const candidate = totpAt(secret, (step + drift) * period * 1000, period, digits);
    if (safeEqual(candidate, cleaned)) return { valid: true, matchedDriftSteps: drift, matchedStep: step + drift };
  }
  return { valid: false, matchedDriftSteps: 99 };
}

export interface OtpauthParams {
  secretBase32: string;
  accountName: string;
  issuer: string;
  digits?: number;
  period?: number;
}

/** otpauth:// URI for authenticator apps (secret is returned exactly once at enroll). */
export function otpauthUri(params: OtpauthParams): string {
  const label = `${encodeURIComponent(params.issuer)}:${encodeURIComponent(params.accountName)}`;
  const url = new URL(`otpauth://totp/${label}`);
  url.searchParams.set('secret', params.secretBase32);
  url.searchParams.set('issuer', params.issuer);
  url.searchParams.set('algorithm', 'SHA1');
  url.searchParams.set('digits', String(params.digits ?? 6));
  url.searchParams.set('period', String(params.period ?? 30));
  return url.toString();
}
