
import crypto from 'node:crypto';
import { Router, type Response, type NextFunction } from 'express';
import { and, eq, lt } from 'drizzle-orm';
import { db, scopeRequestTenant, bypassScope } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import type { AuthedRequest } from '../middleware/auth.ts';
import { requireAuth } from '../middleware/auth.ts';
import { applyTenant } from '../../db/tenant.ts';
import { rateLimit } from '../middleware/rateLimit.ts';
import { appendAuditEvent } from '../services/audit.ts';
import { mintSessionJwt } from '../services/sessionJwt.ts';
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
const RP_ORIGINS = (process.env['WEBAUTHN_ORIGIN'] || 'http://localhost:3000')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);
const EXPECTED_ORIGIN = RP_ORIGINS.length > 0 ? RP_ORIGINS : ['http://localhost:3000'];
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
  const rows = await db.select().from(s.users).where(eq(s.users.email, email.toLowerCase())).limit(1);
  return rows[0] ?? null;
}

async function membershipRole(userId: string, orgId: string): Promise<string> {
  const rows = await bypassScope(() =>
    db.select({ roleKey: s.organizationMembers.roleKey }).from(s.organizationMembers)
      .where(and(eq(s.organizationMembers.userId, userId), eq(s.organizationMembers.organizationId, orgId))).limit(1),
  );
  return (rows[0]?.roleKey as string) || 'member';
}

export function createPasskeysRouter(): Router {
  const router = Router();

  // ── Registration (authenticated, tenant-scoped to the actor's organization) ──
  const registerAuth = (req: AuthedRequest, res: Response, next: NextFunction): void => {
    requireAuth(req, res, () => {
      applyTenant(req, res, next);
    });
  };

  router.get('/me/passkeys', registerAuth, async (req: AuthedRequest, res) => {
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

  router.delete('/me/passkeys/:id', registerAuth, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [row] = await db.select({ id: s.webauthnCredentials.id }).from(s.webauthnCredentials).where(and(eq(s.webauthnCredentials.id, String(req.params.id)), eq(s.webauthnCredentials.userId, actor.userId))).limit(1);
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

  router.post('/me/passkeys/register/options', rateLimit({ capacity: 20, refillPerSecond: 0.5 }), registerAuth, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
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

  router.post('/me/passkeys/register/verify', rateLimit({ capacity: 20, refillPerSecond: 0.5 }), registerAuth, async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const body = req.body as { attestationResponse?: RegistrationResponseJSON; deviceLabel?: string };
      if (!body.attestationResponse) {
        res.status(400).json({ error: 'attestationResponse is required.' });
        return;
      }
      const stored = await readChallenge(`reg:${actor.userId}`);
      if (!stored || stored.exp < Date.now()) {
        res.status(400).json({ error: 'Registration challenge expired or missing. Start again.' });
        return;
      }
      let verified;
      try {
        verified = await verifyRegistrationResponse({
          response: body.attestationResponse,
          expectedChallenge: stored.challenge,
          expectedOrigin: EXPECTED_ORIGIN,
          expectedRPID: RP_ID,
        });
      } catch (err) {
        res.status(400).json({ verified: false, error: err instanceof Error ? err.message : 'Registration verification failed.' });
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
        deviceLabel: (body.deviceLabel || 'Passkey').slice(0, 80),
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
  router.post('/auth/passkeys/options', rateLimit({ capacity: 30, refillPerSecond: 0.5 }), async (req: AuthedRequest, res) => {
    try {
      const email = String((req.body as { email?: string })?.email || '').trim().toLowerCase();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        res.status(400).json({ error: 'A valid email is required.' });
        return;
      }
      const user = await findUserByEmail(email);
      let allowCredentials: { id: string; transports?: string[] }[] = [];
      let orgId: string | null = null;
      let userId: string | null = null;
      if (user) {
        userId = user.id;
        orgId = user.activeOrganizationId ?? null;
        if (orgId) {
          await scopeRequestTenant(orgId);
          const rows = await db
            .select({ credentialId: s.webauthnCredentials.credentialId, transports: s.webauthnCredentials.transports })
            .from(s.webauthnCredentials)
            .where(and(eq(s.webauthnCredentials.userId, user.id), eq(s.webauthnCredentials.organizationId, orgId)));
          allowCredentials = rows.map((r) => ({ id: r.credentialId, transports: (r.transports as string[]) ?? [] }));
        }
      }
      const options = await generateAuthenticationOptions({
        rpID: RP_ID,
        allowCredentials: allowCredentials.length > 0 ? allowCredentials : undefined,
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
      res.json({ options, email, hasPasskeys: allowCredentials.length > 0 });
    } catch (err) {
      console.error('passkeys login options failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to start passkey sign-in.' });
    }
  });

  router.post('/auth/passkeys/verify', rateLimit({ capacity: 30, refillPerSecond: 0.5 }), async (req: AuthedRequest, res) => {
    try {
      const body = req.body as { email?: string; assertion?: AuthenticationResponseJSON };
      const email = String(body.email || '').trim().toLowerCase();
      if (!email || !body.assertion) {
        res.status(400).json({ error: 'email and assertion are required.' });
        return;
      }
      const stored = await readChallenge(`login:${email}`);
      if (!stored || stored.exp < Date.now()) {
        res.status(400).json({ error: 'Sign-in challenge expired or missing. Start again.' });
        return;
      }
      await dropChallenge(`login:${email}`);
      const user = await findUserByEmail(email);
      if (!user || !stored.userId || stored.userId !== user.id) {
        res.status(401).json({ error: 'Unknown account for this passkey sign-in.' });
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
          expectedOrigin: EXPECTED_ORIGIN,
          expectedRPID: RP_ID,
          credential,
        });
      } catch (err) {
        res.status(401).json({ verified: false, error: err instanceof Error ? err.message : 'Assertion verification failed.' });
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
      await db
        .update(s.webauthnCredentials)
        .set({ counter: info.newCounter, lastUsedAt: new Date() })
        .where(eq(s.webauthnCredentials.id, row.id));
      const roleKey = await membershipRole(user.id, orgId);
      let token: string;
      try {
        token = mintSessionJwt({
          sub: user.id,
          org: orgId,
          role: roleKey,
          name: user.displayName,
          email: user.email,
        });
      } catch (err) {
        res.status(503).json({ configured: false, error: err instanceof Error ? err.message : 'Session signing unavailable.' });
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
