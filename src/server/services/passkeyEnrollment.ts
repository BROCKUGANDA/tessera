import { verifyPassword } from './localAuth.ts';
import { verifyMfaStepUpCode } from './mfaStepUp.ts';

export interface PasskeyEnrollmentUser {
  id: string;
  mfaEnabled: boolean | null;
  mfaSecret: string | null;
  passwordHash: string | null;
  passwordSalt: string | null;
}

export interface PasskeyEnrollmentProof {
  code?: string;
  currentPassword?: string;
}

/**
 * B-02: adding a passkey is an account-security change, never a session-only
 * action. MFA accounts must present a valid TOTP step-up code; password-only
 * accounts must re-enter the current password. A stolen session JWT alone can
 * no longer enroll an attacker-controlled authenticator.
 */
export async function verifyPasskeyEnrollmentProof(
  user: PasskeyEnrollmentUser,
  proof: PasskeyEnrollmentProof,
): Promise<{ ok: boolean; reason?: string }> {
  if (user.mfaEnabled) {
    if (!user.mfaSecret) {
      return { ok: false, reason: 'MFA is enabled but not configured for this account.' };
    }
    const outcome = await verifyMfaStepUpCode(user.id, user.mfaSecret, proof.code);
    return outcome.ok
      ? { ok: true }
      : { ok: false, reason: outcome.reason || 'Authenticator code required.' };
  }
  if (!user.passwordHash || !user.passwordSalt) {
    return { ok: false, reason: 'Confirm your current password to add a passkey.' };
  }
  return (await verifyPassword(String(proof.currentPassword ?? ''), user.passwordHash, user.passwordSalt))
    ? { ok: true }
    : { ok: false, reason: 'Current password confirmation failed.' };
}
