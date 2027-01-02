
import { friendlyReason } from './introductions.ts';
import crypto from 'node:crypto';
import { Router, type Response, type NextFunction } from 'express';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { and, asc, eq, gt, lt } from 'drizzle-orm';
import { z } from 'zod';
import { firstFieldMessage } from '../zodFriendly.ts';
import { db, scopeRequestTenant } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import type { AuthedRequest } from '../middleware/auth.ts';
import { requireAuth } from '../middleware/auth.ts';
import { applyTenant } from '../../db/tenant.ts';
import { rateLimit } from '../middleware/rateLimit.ts';
import { appendAuditEvent } from '../services/audit.ts';
import { mintBoundSessionJwt } from '../services/sessionJwt.ts';
import { verifyMfaStepUpCode } from '../services/mfaStepUp.ts';
import { buildCsrfCookie, buildSessionCookie, issueCsrfToken } from '../cookies.ts';
import { verifyPasskeyEnrollmentProof } from '../services/passkeyEnrollment.ts';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
  type RegistrationResponseJSON,
  type AuthenticationResponseJSON,
} from '@simplewebauthn/server';

const RP_ID = (process.env['WEBAUTHN_RP_ID'] || 'localhost').trim() || 'localhost';
const RP_NAME = (process.env['WEBAUTHN_RP_NAME'] || 'Tessera').trim() || 'Tessera';
const RP_ORIGINS = (process.env['WEBAUTHN_ORIGIN'] || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);
const FALLBACK_ORIGIN = 'http://localhost:3000';

function isLocalHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname.endsWith('.localhost');
}

/**
 * Ceremony origins: env-configured WEBAUTHN_ORIGIN entries plus, when the
 * browser is on a local host, the origin it is actually on (Host header) so a
 * spare-port boot (localhost:3100, :5173, ...) verifies instead of failing
 * closed against a pinned :3000. APP_URL's origin is included as the
 * production entry; local hosts never match it but the list stays env-driven.
 */
function ceremonyOrigins(hostHeaderRaw: string | undefined): string[] {
  const origins = new Set<string>(RP_ORIGINS);
  if (origins.size === 0) origins.add(FALLBACK_ORIGIN);
  const appOrigin = (() => {
    try {
      const configured = (process.env['APP_URL'] || '').trim();
      if (configured) return new URL(configured).origin;
    } catch {
      /* ignore malformed APP_URL */
    }
    return null;
  })();
  if (appOrigin) origins.add(appOrigin);
  const host = String(hostHeaderRaw || '').trim();
  if (host) {
    const hostname = host.split(':')[0].toLowerCase();
    if (isLocalHostname(hostname)) {
      origins.add(`http://${host}`);
    }
  }
  return [...origins];
}
const CHALLENGE_TTL_MS = 5 * 60 * 1000;

interface StoredChallenge {
  challenge: string;
  email: string;
  userId: string | null;
  orgId: string | null;
  exp: number;
}

// Challenge state is PostgreSQL-backed (webauthn_challenges) so multi-instance deployments
// share pending flows; a store failure fails closed with a new options call.
// Keyed by email for login, userId for registration.


// PostgreSQL-backed challenge store shared across instances (multi-instance safe).
async function storeChallenge(key: string, stored: StoredChallenge): Promise<void> {
  try {
    await db
      .insert(s.webauthnChallenges)
      .values({
        key,
        challenge: JSON.stringify(stored),
        email: stored.email || '',
        userId: stored.userId ?? null,
        orgId: stored.orgId ?? null,
        expiresAt: new Date(stored.exp),
      })
      .onConflictDoUpdate({ target: s.webauthnChallenges.key, set: { challenge: JSON.stringify(stored), email: stored.email || '', userId: stored.userId ?? null, orgId: stored.orgId ?? null, expiresAt: new Date(stored.exp) } });
  } catch (err) {
    console.error('Passkey challenge store write failed:', err instanceof Error ? err.message : err);
  }
}

async function readChallenge(key: string): Promise<StoredChallenge | null> {
  try {
    await db.delete(s.webauthnChallenges).where(lt(s.webauthnChallenges.expiresAt, new Date()));
    const [row] = await db.select({ challenge: s.webauthnChallenges.challenge }).from(s.webauthnChallenges).where(eq(s.webauthnChallenges.key, key)).limit(1);
    if (!row) return null;
    const parsed = JSON.parse(row.challenge) as StoredChallenge;
    return parsed && typeof parsed.challenge === 'string' ? parsed : null;
  } catch (err) {
    console.error('Passkey challenge store read failed:', err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * Atomically claims (consumes) a challenge row: the DELETE returns the row only to
 * the first caller, so a replayed/duplicate ceremony cannot both verify against
 * the same challenge. Missing or expired rows return null and stay consumed.
 */
async function consumeChallenge(key: string): Promise<StoredChallenge | null> {
  try {
    const [row] = await db
      .delete(s.webauthnChallenges)
      .where(and(eq(s.webauthnChallenges.key, key), gt(s.webauthnChallenges.expiresAt, new Date())))
      .returning({ challenge: s.webauthnChallenges.challenge });
    if (!row) return null;
    const parsed = JSON.parse(row.challenge) as StoredChallenge;
    return parsed && typeof parsed.challenge === 'string' ? parsed : null;
  } catch (err) {
    console.error('Passkey challenge consume failed:', err instanceof Error ? err.message : err);
    return null;
  }
}

async function dropChallenge(key: string): Promise<void> {
  try {
    await db.delete(s.webauthnChallenges).where(eq(s.webauthnChallenges.key, key));
  } catch (err) {
    console.error('Passkey challenge store delete failed:', err instanceof Error ? err.message : err);
  }
}



function base64urlToBytes(value: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(value, 'base64url'));
}

function bytesToBase64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

async function findUserByEmail(email: string) {
  // Deterministic across duplicate rows: oldest account first, never an arbitrary first match.
  const rows = await db.select().from(s.users).where(eq(s.users.email, email.toLowerCase())).orderBy(asc(s.users.createdAt)).limit(1);
  return rows[0] ?? null;
}

async function membershipRole(userId: string, orgId: string): Promise<{ roleKey: string; status: string } | null> {
  const rows = await db
    .select({ roleKey: s.organizationMembers.roleKey, status: s.organizationMembers.status })
    .from(s.organizationMembers)
    .where(and(eq(s.organizationMembers.userId, userId), eq(s.organizationMembers.organizationId, orgId)))
    .limit(1);
  return rows[0] ? { roleKey: (rows[0].roleKey as string) || 'member', status: rows[0].status } : null;
}

export function createPasskeysRouter(): Router {
  const router = createSafeRouter();

  // ── Registration (authenticated, tenant-scoped to the actor's organization) ──
  const registerAuth = (req: AuthedRequest, res: Response, next: NextFunction): void => {
    requireAuth(req, res, () => {
      applyTenant(req, res, next);
    });
  };

  router.get('/me/passkeys', rateLimit({ name: 'passkeys.list', capacity: 20, refillPerSecond: 0.5 }), registerAuth, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const rows = await db
        .select({ id: s.webauthnCredentials.id, deviceLabel: s.webauthnCredentials.deviceLabel, deviceType: s.webauthnCredentials.deviceType, backedUp: s.webauthnCredentials.backedUp, createdAt: s.webauthnCredentials.createdAt, lastUsedAt: s.webauthnCredentials.lastUsedAt })
        .from(s.webauthnCredentials)
        .where(eq(s.webauthnCredentials.userId, actor.userId))
        .orderBy(s.webauthnCredentials.createdAt);
      res.json({ passkeys: rows });
    } catch {
      res.status(500).json({ error: 'Unable to list passkeys.' });
    }
  });

  router.delete('/me/passkeys/:id', rateLimit({ name: 'passkeys.delete', capacity: 10, refillPerSecond: 0.2 }), registerAuth, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const paramsParsed = z.object({ id: z.string().min(1).max(256).regex(/^[^\x00-\x1F\x7F]+$/) }).safeParse(req.params);
      if (!paramsParsed.success) {
        res.status(400).json({ error: firstFieldMessage(paramsParsed.error, 'Invalid passkey reference.') });
        return;
      }
      const [row] = await db.select({ id: s.webauthnCredentials.id }).from(s.webauthnCredentials).where(and(eq(s.webauthnCredentials.id, paramsParsed.data.id), eq(s.webauthnCredentials.userId, actor.userId))).limit(1);
      if (!row) {
        res.status(404).json({ error: 'Passkey not found.' });
        return;
      }
      await db.delete(s.webauthnCredentials).where(eq(s.webauthnCredentials.id, row.id));
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'auth.passkey_revoked',
        resourceType: 'passkey',
        resourceId: row.id,
        outcome: 'allowed',
        summary: 'Passkey credential revoked from Settings.',
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      }).catch((e) => console.error('Passkey revoke audit failed:', e instanceof Error ? e.message : e));
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to revoke passkey.' });
    }
  });

  router.post('/me/passkeys/register/options', rateLimit({ name: 'passkeys.register_options', capacity: 20, refillPerSecond: 0.5 }), registerAuth, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      // B-02: enrollment requires password/TOTP step-up, not just a session JWT.
      const proofParsed = z.object({
        currentPassword: z.string().max(200).optional(),
        code: z.string().max(8).optional(),
      }).safeParse(req.body ?? {});
      if (!proofParsed.success) {
        res.status(400).json({ error: firstFieldMessage(proofParsed.error, 'Confirm your identity to add a passkey.') });
        return;
      }
      const [userRow] = await db
        .select({
          id: s.users.id,
          mfaEnabled: s.users.mfaEnabled,
          mfaSecret: s.users.mfaSecret,
          passwordHash: s.users.passwordHash,
          passwordSalt: s.users.passwordSalt,
        })
        .from(s.users)
        .where(eq(s.users.id, actor.userId))
        .limit(1);
      if (!userRow) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }
      const proof = await verifyPasskeyEnrollmentProof(userRow, proofParsed.data);
      if (!proof.ok) {
        res.status(401).json({ error: proof.reason || 'Confirm your identity to add a passkey.', stepUpRequired: true });
        return;
      }
      const existing = await db
        .select({ credentialId: s.webauthnCredentials.credentialId, transports: s.webauthnCredentials.transports })
        .from(s.webauthnCredentials)
        .where(eq(s.webauthnCredentials.userId, actor.userId));
      const options = await generateRegistrationOptions({
        rpName: RP_NAME,
        rpID: RP_ID,
        userName: actor.email,
        userID: Buffer.from(actor.userId, 'utf8'),
        userDisplayName: actor.displayName || actor.email,
        attestationType: 'none',
        excludeCredentials: existing.map((e) => ({ id: e.credentialId, transports: (e.transports as string[]) ?? [] })),
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
        timeout: 60000,
      });
      await storeChallenge(`reg:${actor.userId}`, {
        challenge: options.challenge,
        email: actor.email,
        userId: actor.userId,
        orgId: actor.organizationId,
        exp: Date.now() + CHALLENGE_TTL_MS,
      });
      res.json({ options });
    } catch (err) {
      console.error('passkeys register options failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to start passkey registration.' });
    }
  });

  router.post(
    '/me/passkeys/register/verify',
    rateLimit({ name: 'passkeys.register_verify', capacity: 20, refillPerSecond: 0.5 }),
    registerAuth,
    async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const ceremonySchema = z.object({
        attestationResponse: z.preprocess((v) => (v == null ? undefined : v), z
          .object({
            id: z.string().base64url(),
            rawId: z.string(),
            response: z.object({
              clientDataJSON: z.string(),
              attestationObject: z.string(),
              transports: z.array(z.string()).optional(),
            }),
            clientExtensionResults: z.record(z.string(), z.unknown()),
            type: z.literal('public-key'),
          })
          .optional(),
        ),
        deviceLabel: z.preprocess((v) => (v == null ? undefined : v), z.string().max(80).optional()),
      });
      const parsed = ceremonySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid passkey registration payload.') });
        return;
      }
      const hostHeaders = z.object({ host: z.preprocess((v) => (Array.isArray(v) ? v[0] : v), z.string().max(256).optional()) }).safeParse(req.headers);
      if (!hostHeaders.success) {
        res.status(400).json({ error: firstFieldMessage(hostHeaders.error, 'Invalid request headers.') });
        return;
      }
      const attestationResponse = parsed.data.attestationResponse;
      const deviceLabel = parsed.data.deviceLabel;
      if (!attestationResponse) {
        res.status(400).json({ error: 'Authenticator response is required.' });
        return;
      }
      const stored = await consumeChallenge(`reg:${actor.userId}`);
      if (!stored || stored.exp < Date.now()) {
        res.status(400).json({ error: 'Registration challenge expired or missing. Start again.' });
        return;
      }
      let verified;
      try {
        verified = await verifyRegistrationResponse({
          response: attestationResponse,
          expectedChallenge: stored.challenge,
          expectedOrigin: ceremonyOrigins(hostHeaders.data.host),
          expectedRPID: RP_ID,
        });
      } catch (err) {
        res.status(400).json({ verified: false, error: 'Registration verification failed.' });
        return;
      }
      if (!verified.verified || !verified.registrationInfo) {
        res.status(400).json({ verified: false, error: 'Authenticator response not verified.' });
        return;
      }
      const info = verified.registrationInfo;
      const credentialId = info.credential.id;
      const [dupe] = await db
        .select({ id: s.webauthnCredentials.id })
        .from(s.webauthnCredentials)
        .where(eq(s.webauthnCredentials.credentialId, credentialId))
        .limit(1);
      if (dupe) {
        res.status(409).json({ error: 'This passkey is already registered.' });
        return;
      }
      const id = `wec_${crypto.randomBytes(10).toString('hex')}`;
      await db.insert(s.webauthnCredentials).values({
        id,
        organizationId: actor.organizationId,
        userId: actor.userId,
        credentialId,
        publicKey: bytesToBase64url(info.credential.publicKey),
        counter: info.credential.counter ?? 0,
        transports: (info.credential.transports as string[]) ?? [],
        deviceType: info.credentialDeviceType,
        backedUp: info.credentialBackedUp,
        aaguid: info.aaguid || '',
        deviceLabel: (deviceLabel || 'Passkey').slice(0, 80),
        isDemo: actor.isSandbox,
      });
      await dropChallenge(`reg:${actor.userId}`);
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'passkey.registered',
        resourceType: 'webauthn_credential',
        resourceId: id,
        summary: `Passkey registered (device type ${info.credentialDeviceType}).`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ verified: true, credentialId, deviceType: info.credentialDeviceType, id });
    } catch (err) {
      console.error('passkeys register verify failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to complete passkey registration.' });
    }
  });

  // ── Login (public, before requireAuth; tenant-scoped credential lookup per resolved org) ──
  router.post(
    '/auth/passkeys/options',
    rateLimit({ name: 'passkeys.login_options', capacity: 30, refillPerSecond: 0.5 }),
    async (req: AuthedRequest, res) => {
    try {
      const emailParsed = z.object({ email: z.preprocess((v) => (v == null ? undefined : v), z.string().optional()) }).safeParse(req.body);
      if (!emailParsed.success) {
        res.status(400).json({ error: firstFieldMessage(emailParsed.error, 'Invalid sign-in request.') });
        return;
      }
      const email = (emailParsed.data.email ?? '').trim().toLowerCase();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        res.status(400).json({ error: 'A valid email is required.' });
        return;
      }
      const user = await findUserByEmail(email);
      const orgId: string | null = user ? (user.activeOrganizationId ?? null) : null;
      const userId: string | null = user ? user.id : null;
      // B-06: never reveal whether this email has a passkey. Returning per-user
      // allowCredentials before authentication is an account-enumeration oracle;
      // authenticators discover resident credentials by RP ID instead.
      const options = await generateAuthenticationOptions({
        rpID: RP_ID,
        userVerification: 'preferred',
        timeout: 60000,
      });
      await storeChallenge(`login:${email}`, {
        challenge: options.challenge,
        email,
        userId,
        orgId,
        exp: Date.now() + CHALLENGE_TTL_MS,
      });
      // hasPasskeys deliberately omitted: it disclosed pre-auth whether an email
      // has registered passkeys (account enumeration).
      res.json({ options, email });
    } catch (err) {
      console.error('passkeys login options failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to start passkey sign-in.' });
    }
  });

  router.post(
    '/auth/passkeys/verify',
    rateLimit({ name: 'passkeys.login_verify', capacity: 30, refillPerSecond: 0.5 }),
    async (req: AuthedRequest, res) => {
    try {
      const assertionSchema = z.object({
        id: z.string().base64url(),
        rawId: z.string(),
        response: z.object({
          clientDataJSON: z.string(),
          authenticatorData: z.string(),
          signature: z.string(),
          userHandle: z.string().optional(),
        }),
        clientExtensionResults: z.record(z.string(), z.unknown()),
        type: z.literal('public-key'),
      });
      const verifyBodySchema = z.object({
        email: z.preprocess((v) => (v == null ? undefined : v), z.string().optional()),
        assertion: z.preprocess((v) => (v == null ? undefined : v), assertionSchema.optional()),
        code: z.preprocess((v) => (v == null ? undefined : v), z.string().optional()),
      });
      const parsedVerify = verifyBodySchema.safeParse(req.body);
      if (!parsedVerify.success) {
        res.status(400).json({ error: firstFieldMessage(parsedVerify.error, 'Invalid passkey sign-in payload.') });
        return;
      }
      const hostHeaders = z.object({ host: z.preprocess((v) => (Array.isArray(v) ? v[0] : v), z.string().max(256).optional()) }).safeParse(req.headers);
      if (!hostHeaders.success) {
        res.status(400).json({ error: firstFieldMessage(hostHeaders.error, 'Invalid request headers.') });
        return;
      }
      const body = { email: parsedVerify.data.email, assertion: parsedVerify.data.assertion, code: parsedVerify.data.code };
      const email = String(body.email || '').trim().toLowerCase();
      if (!email || !body.assertion) {
        res.status(400).json({ error: 'Provide your email and passkey response to sign in.' });
        return;
      }
      const stored = await consumeChallenge(`login:${email}`);
      if (!stored || stored.exp < Date.now()) {
        res.status(400).json({ error: 'Sign-in challenge expired or missing. Start again.' });
        return;
      }
      const user = await findUserByEmail(email);
      if (!user || !stored.userId || stored.userId !== user.id) {
        res.status(401).json({ error: 'Unknown account for this passkey sign-in.' });
        return;
      }
      // Account status gates the session exactly like first-party sign-in:
      // deactivated / pending_deletion accounts get no session JWT.
      if (user.status !== 'active') {
        res.status(401).json({ error: 'Sign-in is disabled for this account.' });
        return;
      }
      if (!user.emailVerified) {
        res.status(403).json({ error: 'Verify your email before signing in. Check your inbox for the verification link.', code: 'EMAIL_NOT_VERIFIED' });
        return;
      }
      const orgId = stored.orgId || user.activeOrganizationId;
      if (!orgId) {
        res.status(401).json({ error: 'Account has no workspace to sign in to.' });
        return;
      }
      await scopeRequestTenant(orgId);
      const creds = await db
        .select()
        .from(s.webauthnCredentials)
        .where(and(eq(s.webauthnCredentials.userId, user.id), eq(s.webauthnCredentials.organizationId, orgId)));
      const assertionId = body.assertion.id;
      const row = creds.find((c) => c.credentialId === assertionId);
      if (!row) {
        res.status(401).json({ error: 'Passkey not recognized for this account.' });
        return;
      }
      const credential = {
        id: row.credentialId,
        publicKey: base64urlToBytes(row.publicKey),
        counter: row.counter,
        transports: (row.transports as string[]) ?? [],
      };
      let verified;
      try {
        verified = await verifyAuthenticationResponse({
          response: body.assertion,
          expectedChallenge: stored.challenge,
          expectedOrigin: ceremonyOrigins(hostHeaders.data.host),
          expectedRPID: RP_ID,
          credential,
        });
      } catch (err) {
        res.status(401).json({ verified: false, error: 'Assertion verification failed.' });
        return;
      }
      if (!verified.verified || !verified.authenticationInfo) {
        res.status(401).json({ verified: false, error: 'Assertion not verified.' });
        return;
      }
      const info = verified.authenticationInfo;
      if (info.credentialID !== row.credentialId) {
        res.status(401).json({ error: 'Credential mismatch.' });
        return;
      }
      if (info.newCounter !== 0 && info.newCounter <= row.counter) {
        res.status(401).json({ error: 'Replayed authenticator counter; sign-in rejected.' });
        return;
      }
      // Atomic counter bump: the UPDATE only wins when the stored counter is still
      // the one read before verification, so two concurrent replays of the same
      // assertion cannot both pass; the loser updates zero rows and is rejected.
      const bumped = await db
        .update(s.webauthnCredentials)
        .set({ counter: info.newCounter, lastUsedAt: new Date() })
        .where(and(eq(s.webauthnCredentials.id, row.id), eq(s.webauthnCredentials.counter, row.counter)))
        .returning({ id: s.webauthnCredentials.id });
      if (bumped.length === 0) {
        res.status(401).json({ error: 'Replayed authenticator counter; sign-in rejected.' });
        return;
      }
      const membership = await membershipRole(user.id, orgId);
      const isPlatformAdmin = user.platformRole === 'platform_admin';
      if (!isPlatformAdmin && (!membership || membership.status !== 'active')) {
        res.status(401).json({ error: 'Your workspace membership is not active. Sign-in is disabled.' });
        return;
      }
      const roleKey = isPlatformAdmin ? 'platform_admin' : (membership?.roleKey ?? 'member');
      if (user.mfaEnabled) {
        const outcome = await verifyMfaStepUpCode(user.id, user.mfaSecret, body.code);
        if (!outcome.ok) {
          res.status(401).json({ error: friendlyReason(outcome.reason) || 'Authenticator code required.', mfaRequired: true });
          return;
        }
      }
      let token: string;
      try {
        const bound = await mintBoundSessionJwt(
          {
            sub: user.id,
            org: orgId,
            role: roleKey,
            name: user.displayName,
            email: user.email,
          },
          'passkey',
        );
        token = bound.token;
      } catch (err) {
        res.status(503).json({ configured: false, error: 'Session signing is unavailable right now.' });
        return;
      }
      await appendAuditEvent({
        organizationId: orgId,
        actorUserId: user.id,
        actorLabel: user.displayName,
        action: 'auth.passkey_login',
        resourceType: 'user',
        resourceId: user.id,
        summary: 'Signed in with a passkey; session JWT minted.',
        correlationId: req.correlationId,
        isDemo: Boolean(user.isDemo),
      });
      res.append('Set-Cookie', buildSessionCookie(token));
      res.append('Set-Cookie', buildCsrfCookie(issueCsrfToken(req)));
      res.json({
        token,
        user: { id: user.id, email: user.email, displayName: user.displayName, organizationId: orgId, role: roleKey },
      });
    } catch (err) {
      console.error('passkeys login verify failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to complete passkey sign-in.' });
    }
  });

  return router;
}
