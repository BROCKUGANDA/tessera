
import { Router, type Response } from 'express';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { firstFieldMessage } from '../zodFriendly.ts';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import type { AuthedRequest } from '../middleware/auth.ts';
import { rateLimit } from '../middleware/rateLimit.ts';
import { appendAuditEvent } from '../services/audit.ts';
import { generateTotpSecret, otpauthUri, verifyTotp } from '../../domain/mfaTotp.ts';
import { encryptMfaSecret, decryptMfaSecret, mfaEncryptionConfigured } from '../services/mfaSecrets.ts';
import { consumeTotpStep } from '../services/mfaChallenge.ts';
import { isLocked, recordFailure, resetFailures } from '../services/lockout.ts';

const ISSUER = (process.env['APP_NAME'] || 'Tessera').trim() || 'Tessera';
const MFA_WINDOW_STEPS = 1;

function mfaUnconfigured(res: Response): void {
  res.status(503).json({
    configured: false,
    error: 'MFA is unavailable because its secret encryption key is not configured.',
  });
}

export function createMfaRouter(): Router {
  const router = createSafeRouter();

  // GET /api/v1/me/mfa/status — enrollment state for the signed-in actor (no secret material)
  router.get('/me/mfa/status', async (req: AuthedRequest, res) => {
    try {
      const [userRow] = await db.select().from(s.users).where(eq(s.users.id, req.actor!.userId));
      res.json({
        mfaEnabled: Boolean(userRow?.mfaEnabled),
        pendingEnrollment: Boolean(userRow?.mfaPendingSecret),
        issuer: ISSUER,
      });
    } catch {
      res.status(500).json({ error: 'Unable to read MFA status.' });
    }
  });

  // POST /api/v1/me/mfa/enroll — create a pending TOTP enrollment; secret + otpauth URI returned exactly once
  router.post('/me/mfa/enroll', rateLimit({ name: 'mfa.enroll', capacity: 10, refillPerSecond: 0.2 }), async (req: AuthedRequest, res) => {
    try {
      if (!mfaEncryptionConfigured()) {
        mfaUnconfigured(res);
        return;
      }
      const [userRow] = await db.select().from(s.users).where(eq(s.users.id, req.actor!.userId));
      if (userRow?.mfaEnabled) {
        res.status(409).json({ error: 'MFA is already enabled. Disable it first to re-enroll.' });
        return;
      }
      if (userRow?.mfaPendingSecret) {
        res.status(409).json({ error: 'Complete or cancel the pending enrollment before starting a new one.' });
        return;
      }
      const secret = generateTotpSecret(20);
      const accountName = req.actor!.email || req.actor!.userId;
      const uri = otpauthUri({ secretBase32: secret.base32, accountName, issuer: ISSUER });
      await db
        .update(s.users)
        .set({ mfaPendingSecret: encryptMfaSecret(secret.base32), updatedAt: new Date() })
        .where(eq(s.users.id, req.actor!.userId));
      res.json({
        secret: secret.base32,
        otpauthUri: uri,
        mfaEnabled: false,
        note: 'Store this secret now; it is returned once and never again.',
      });
    } catch (err) {
      console.error('POST /me/mfa/enroll failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to start MFA enrollment.' });
    }
  });

  // POST /api/v1/me/mfa/verify — confirm the pending code (enables MFA) or re-check the active code
  router.post('/me/mfa/verify', rateLimit({ name: 'mfa.verify', capacity: 15, refillPerSecond: 0.25 }), async (req: AuthedRequest, res) => {
    try {
      if (!mfaEncryptionConfigured()) {
        mfaUnconfigured(res);
        return;
      }
      const parsed = z.object({ code: z.string().min(6).max(8).regex(/^\d+$/) }).safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'A numeric authenticator code is required.') });
        return;
      }
      const code = parsed.data.code;
      const actor = req.actor!;
      const [userRow] = await db.select().from(s.users).where(eq(s.users.id, actor.userId));
      if (!userRow) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }
      if (userRow.mfaPendingSecret) {
        let pendingSecret: string;
        try {
          pendingSecret = decryptMfaSecret(userRow.mfaPendingSecret);
        } catch {
          res.status(503).json({ configured: false, error: 'Unable to decrypt the pending enrollment secret.' });
          return;
        }
        const lockKey = `mfa:${actor.userId}`;
        if (await isLocked(lockKey)) {
          res.status(429).json({ error: 'Too many invalid authenticator codes. Try again later.' });
          return;
        }
        const result = verifyTotp(pendingSecret, code, MFA_WINDOW_STEPS);
        if (!result.valid) {
          await recordFailure(lockKey);
          await appendAuditEvent({
            organizationId: actor.organizationId,
            actorUserId: actor.userId,
            actorLabel: actor.displayName,
            action: 'mfa.verify_denied',
            resourceType: 'user',
            resourceId: actor.userId,
            outcome: 'denied',
            summary: 'Pending TOTP enrollment code rejected.',
            correlationId: req.correlationId,
            isDemo: actor.isSandbox,
          });
          res.status(400).json({ error: 'Invalid authenticator code. Check your device clock and try again.' });
          return;
        }
        if (typeof result.matchedStep === 'number' && !(await consumeTotpStep(actor.userId, result.matchedStep))) {
          res.status(400).json({ error: 'This authenticator code was already used. Wait for the next code.' });
          return;
        }
        await resetFailures(lockKey);
        await db
          .update(s.users)
          .set({
            mfaEnabled: true,
            mfaSecret: encryptMfaSecret(pendingSecret),
            mfaPendingSecret: null,
            updatedAt: new Date(),
          })
          .where(eq(s.users.id, actor.userId));
        await appendAuditEvent({
          organizationId: actor.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'mfa.enabled',
          resourceType: 'user',
          resourceId: actor.userId,
          summary: 'TOTP MFA enabled after a valid pending-enrollment code.',
          correlationId: req.correlationId,
          isDemo: actor.isSandbox,
        });
        res.json({ mfaEnabled: true, enabled: true });
        return;
      }
      if (userRow.mfaEnabled && userRow.mfaSecret) {
        let storedSecret: string;
        try {
          storedSecret = decryptMfaSecret(userRow.mfaSecret);
        } catch {
          res.status(503).json({ configured: false, error: 'Unable to decrypt the MFA secret.' });
          return;
        }
        const lockKey = `mfa:${actor.userId}`;
        if (await isLocked(lockKey)) {
          res.status(429).json({ error: 'Too many invalid authenticator codes. Try again later.' });
          return;
        }
        const result = verifyTotp(storedSecret, code, MFA_WINDOW_STEPS);
        if (!result.valid) {
          await recordFailure(lockKey);
          await appendAuditEvent({
            organizationId: actor.organizationId,
            actorUserId: actor.userId,
            actorLabel: actor.displayName,
            action: 'mfa.verify_denied',
            resourceType: 'user',
            resourceId: actor.userId,
            outcome: 'denied',
            summary: 'Active TOTP code rejected.',
            correlationId: req.correlationId,
            isDemo: actor.isSandbox,
          });
          res.status(400).json({ error: 'Invalid authenticator code.' });
          return;
        }
        if (typeof result.matchedStep === 'number' && !(await consumeTotpStep(actor.userId, result.matchedStep))) {
          await recordFailure(lockKey);
          res.status(400).json({ error: 'This authenticator code was already used. Wait for the next code.' });
          return;
        }
        await resetFailures(lockKey);
        res.json({ mfaEnabled: true, valid: true });
        return;
      }
      res.status(400).json({ error: 'No pending enrollment. Start a new enrollment to continue.' });
    } catch (err) {
      console.error('POST /me/mfa/verify failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to verify authenticator code.' });
    }
  });

  // POST /api/v1/me/mfa/disable — turn MFA off; requires the active code so a stolen session cannot silently drop the second factor
  router.post('/me/mfa/disable', rateLimit({ name: 'mfa.disable', capacity: 10, refillPerSecond: 0.2 }), async (req: AuthedRequest, res) => {
    try {
      if (!mfaEncryptionConfigured()) {
        mfaUnconfigured(res);
        return;
      }
      const parsed = z.object({ code: z.string().min(6).max(8).regex(/^\d+$/) }).safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'A numeric authenticator code is required to disable MFA.') });
        return;
      }
      const actor = req.actor!;
      const [userRow] = await db.select().from(s.users).where(eq(s.users.id, actor.userId));
      if (!userRow?.mfaEnabled || !userRow.mfaSecret) {
        res.status(409).json({ error: 'MFA is not enabled.' });
        return;
      }
      let storedSecret: string;
      try {
        storedSecret = decryptMfaSecret(userRow.mfaSecret);
      } catch {
        res.status(503).json({ configured: false, error: 'Unable to decrypt the MFA secret.' });
        return;
      }
      const lockKey = `mfa:${actor.userId}`;
      if (await isLocked(lockKey)) {
        res.status(429).json({ error: 'Too many invalid authenticator codes. Try again later.' });
        return;
      }
      const result = verifyTotp(storedSecret, parsed.data.code, MFA_WINDOW_STEPS);
      if (!result.valid) {
        await recordFailure(lockKey);
        await appendAuditEvent({
          organizationId: actor.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'mfa.disable_denied',
          resourceType: 'user',
          resourceId: actor.userId,
          outcome: 'denied',
          summary: 'MFA disable rejected: active code invalid.',
          correlationId: req.correlationId,
          isDemo: actor.isSandbox,
        });
        res.status(400).json({ error: 'Invalid authenticator code.' });
        return;
      }
      if (typeof result.matchedStep === 'number' && !(await consumeTotpStep(actor.userId, result.matchedStep))) {
        res.status(400).json({ error: 'This authenticator code was already used. Wait for the next code.' });
        return;
      }
      await resetFailures(lockKey);
      await db
        .update(s.users)
        .set({ mfaEnabled: false, mfaSecret: null, mfaPendingSecret: null, updatedAt: new Date() })
        .where(eq(s.users.id, actor.userId));
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'mfa.disabled',
        resourceType: 'user',
        resourceId: actor.userId,
        summary: 'TOTP MFA disabled after a valid active code.',
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ mfaEnabled: false, disabled: true });
    } catch (err) {
      console.error('POST /me/mfa/disable failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to disable MFA.' });
    }
  });

  // DELETE pending enrollment without enabling (abandon a half-finished enroll)
  router.post('/me/mfa/enroll/cancel', rateLimit({ name: 'mfa.enroll_cancel', capacity: 10, refillPerSecond: 0.2 }), async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      await db
        .update(s.users)
        .set({ mfaPendingSecret: null, updatedAt: new Date() })
        .where(eq(s.users.id, actor.userId));
      res.json({ cancelled: true });
    } catch {
      res.status(500).json({ error: 'Unable to cancel enrollment.' });
    }
  });

  return router;
}
