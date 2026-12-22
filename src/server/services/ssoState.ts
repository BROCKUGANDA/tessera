import crypto from 'node:crypto';
import type { Request, Response } from 'express';

const STATE_TTL_MS = 10 * 60 * 1000;
const COOKIE_NAME = 'tessera_sso_state';
const COOKIE_PATH = '/api/v1/auth/workos/callback';

function safeNextPath(candidate: unknown): string {
  if (
    typeof candidate === 'string' &&
    candidate.length <= 500 &&
    candidate.startsWith('/') &&
    !candidate.startsWith('//') &&
    /^\/[A-Za-z0-9\-._~!$&'()*+,;=:@/%]*$/.test(candidate)
  ) {
    return candidate;
  }
  return '/app/home';
}

function cookieOptions(): { httpOnly: true; secure: boolean; sameSite: 'lax'; path: string; maxAge?: number } {
  return {
    httpOnly: true,
    secure: process.env['NODE_ENV'] === 'production',
    sameSite: 'lax',
    path: COOKIE_PATH,
  };
}

export function createSsoState(nextPath: unknown, now = Date.now()): string {
  const nonce = crypto.randomBytes(32).toString('base64url');
  const encodedNext = Buffer.from(safeNextPath(nextPath), 'utf8').toString('base64url');
  return `v1.${now}.${nonce}.${encodedNext}`;
}

function parseSsoState(state: unknown, now: number): string | null {
  if (typeof state !== 'string' || state.length > 1024) return null;
  const parts = state.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  const issuedAt = Number(parts[1]);
  const nonce = parts[2] ?? '';
  const encodedNext = parts[3] ?? '';
  if (!Number.isSafeInteger(issuedAt) || issuedAt <= 0 || issuedAt > now + 60_000) return null;
  if (now - issuedAt > STATE_TTL_MS || !/^[A-Za-z0-9_-]{43}$/.test(nonce)) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(encodedNext)) return null;

  let decodedNext: string;
  try {
    const bytes = Buffer.from(encodedNext, 'base64url');
    if (bytes.toString('base64url') !== encodedNext) return null;
    decodedNext = bytes.toString('utf8');
    if (!Buffer.from(decodedNext, 'utf8').equals(bytes)) return null;
  } catch {
    return null;
  }
  if (safeNextPath(decodedNext) !== decodedNext) return null;
  return decodedNext;
}

function readStateCookie(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  const matches = cookieHeader
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${COOKIE_NAME}=`));
  if (matches.length !== 1) return null;
  const value = matches[0]!.slice(COOKIE_NAME.length + 1);
  return value.length > 0 && !/[\s;,]/.test(value) ? value : null;
}

function safelyEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, 'utf8');
  const rightBytes = Buffer.from(right, 'utf8');
  return leftBytes.length === rightBytes.length && crypto.timingSafeEqual(leftBytes, rightBytes);
}

export function setSsoStateCookie(response: Response, state: string): void {
  response.cookie(COOKIE_NAME, state, { ...cookieOptions(), maxAge: STATE_TTL_MS });
}

export function consumeSsoState(request: Request, response: Response, now = Date.now()): string | null {
  const cookieState = readStateCookie(request.headers.cookie);
  const queryState = typeof request.query.state === 'string' ? request.query.state : null;
  response.clearCookie(COOKIE_NAME, cookieOptions());

  if (!cookieState || !queryState || !safelyEqual(cookieState, queryState)) return null;
  return parseSsoState(queryState, now);
}
