import { pool } from '../../db/index.ts';

/**
 * Deletes expired CR-012 shared security-state rows. Callers run this from the
 * lifecycle maintenance job; it never touches live buckets/locks/watermarks.
 */
export async function cleanupSharedSecurityState(): Promise<void> {
  await pool.query('DELETE FROM rate_limit_buckets WHERE expires_at < now()');
  await pool.query("DELETE FROM auth_lockout_records WHERE updated_at < now() - interval '1 day'");
  await pool.query('DELETE FROM mfa_challenge_consumed WHERE expires_at < now()');
  await pool.query('DELETE FROM totp_step_watermarks WHERE expires_at < now()');
}
