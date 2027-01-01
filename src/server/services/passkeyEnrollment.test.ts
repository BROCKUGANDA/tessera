import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { pool } from '../../db/index.ts';
import { hashPassword } from './localAuth.ts';
import { encryptMfaSecret } from './mfaSecrets.ts';
import { verifyPasskeyEnrollmentProof } from './passkeyEnrollment.ts';
import { generateTotpSecret, totpAt, base32Decode } from '../../domain/mfaTotp.ts';

test('passkey enrollment requires the current password when MFA is off (B-02)', async () => {
  const { hash, salt } = await hashPassword('Str0ng!Passw0rd#2026', { params: { N: 1024, r: 8, p: 1 } });
  const user = { id: 'usr_test', mfaEnabled: false, mfaSecret: null, passwordHash: hash, passwordSalt: salt };
  assert.equal((await verifyPasskeyEnrollmentProof(user, { currentPassword: 'Str0ng!Passw0rd#2026' })).ok, true);
  assert.equal((await verifyPasskeyEnrollmentProof(user, { currentPassword: 'wrong' })).ok, false);
  assert.equal((await verifyPasskeyEnrollmentProof(user, {})).ok, false);
});

test(
  'passkey enrollment requires a TOTP code when MFA is enabled (B-02)',
  { skip: process.env['TESSERA_DB_TESTS'] !== '1' },
  async () => {
  const previousKey = process.env['MFA_SECRET_ENCRYPTION_KEY'];
  process.env['MFA_SECRET_ENCRYPTION_KEY'] = 'test-mfa-key-for-passkey-step-up-0123456789';
  const userId = `usr_test_passkey_${Date.now()}`;
  try {
    const secret = generateTotpSecret();
    const code = totpAt(base32Decode(secret.base32), Date.now());
    // The TOTP step watermark FKs to users; create a throwaway fixture user
    // instead of depending on seeded demo data (fresh CI databases have none).
    await pool.query(
      `INSERT INTO users (id, uid, email, display_name) VALUES ($1, $1, $2, 'Passkey Test')`,
      [userId, `passkey-${Date.now()}@example.test`],
    );
    const user = {
      id: userId,
      mfaEnabled: true,
      mfaSecret: encryptMfaSecret(secret.base32),
      passwordHash: null,
      passwordSalt: null,
    };
    const ok = await verifyPasskeyEnrollmentProof(user, { code });
    assert.equal(ok.ok, true);
    const bad = await verifyPasskeyEnrollmentProof(user, { code: '000000' });
    assert.equal(bad.ok, false);
  } finally {
    await pool.query(`DELETE FROM users WHERE id = $1`, [userId]).catch(() => undefined);
    if (previousKey === undefined) delete process.env['MFA_SECRET_ENCRYPTION_KEY'];
    else process.env['MFA_SECRET_ENCRYPTION_KEY'] = previousKey;
  }
});
