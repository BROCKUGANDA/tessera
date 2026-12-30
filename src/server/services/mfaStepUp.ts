import { verifyTotp } from '../../domain/mfaTotp.ts';
import { decryptMfaSecret } from './mfaSecrets.ts';
import { consumeTotpStep } from './mfaChallenge.ts';
import { isLocked, lockoutRemainingMs, recordFailure, resetFailures } from './lockout.ts';

export interface MfaCodeOutcome {
  ok: boolean;
  locked: boolean;
  reason?: string;
}

/**
 * Step-up check for an account with TOTP MFA enabled. Verifies the supplied code
 * against the stored seed, enforces single-use steps and per-account lockout.
 * Callers must only call this after the first factor (password / passkey) succeeded.
 */
export async function verifyMfaStepUpCode(
  userId: string,
  mfaSecretEnvelope: string | null | undefined,
  code: string | undefined,
): Promise<MfaCodeOutcome> {
  const lockKey = `mfa:${userId}`;
  if (await isLocked(lockKey)) {
    return { ok: false, locked: true, reason: 'Too many invalid authenticator codes. Try again later.' };
  }
  if (!code) {
    return { ok: false, locked: false, reason: 'Authenticator code required.' };
  }
  if (!/^\d{6,8}$/.test(String(code).replace(/\s/g, ''))) {
    await recordFailure(lockKey);
    return { ok: false, locked: false, reason: 'Authenticator code required.' };
  }
  if (!mfaSecretEnvelope) {
    await recordFailure(lockKey);
    return { ok: false, locked: false, reason: 'MFA is not configured for this account.' };
  }
  let secret: string;
  try {
    secret = decryptMfaSecret(mfaSecretEnvelope);
  } catch {
    await recordFailure(lockKey);
    return { ok: false, locked: false, reason: 'Unable to verify the authenticator code.' };
  }
  const result = verifyTotp(secret, String(code).replace(/\s/g, ''), 1);
  if (!result.valid) {
    const failures = await recordFailure(lockKey);
    return {
      ok: false,
      locked: failures >= 5,
      reason: 'Invalid authenticator code.',
    };
  }
  if (typeof result.matchedStep === 'number' && !(await consumeTotpStep(userId, result.matchedStep))) {
    await recordFailure(lockKey);
    return { ok: false, locked: false, reason: 'This authenticator code was already used. Wait for the next code.' };
  }
  await resetFailures(lockKey);
  return { ok: true, locked: false };
}

export { lockoutRemainingMs };
