import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { pool } from '../../db/index.ts';
import { consumeMfaChallenge, consumeTotpStep } from './mfaChallenge.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

test(
  'TOTP step consumption is shared across calls and rejects older steps (CR-012)',
  { skip: !dbTestsEnabled },
  async () => {
    const { rows } = await pool.query<{ id: string }>('SELECT id FROM users LIMIT 1');
    if (!rows[0]) return;
    const userId = rows[0].id;
    const step = Math.floor(Date.now() / 1000 / 30) + 100_000 + Math.floor(Math.random() * 10_000);
    try {
      assert.equal(await consumeTotpStep(userId, step), true);
      assert.equal(await consumeTotpStep(userId, step), false);
      assert.equal(await consumeTotpStep(userId, step - 1), false);
      assert.equal(await consumeTotpStep(userId, step + 1), true);
    } finally {
      await pool.query('DELETE FROM totp_step_watermarks WHERE user_id = $1', [userId]);
    }
  },
);

test(
  'MFA challenge consumption is persisted in the shared store (CR-012)',
  { skip: !dbTestsEnabled },
  async () => {
    const jti = `test-jti-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    try {
      const claims = { sub: 'usr_test', exp: Date.now() + 60_000, jti };
      assert.equal(await consumeMfaChallenge(claims), true);
      assert.equal(await consumeMfaChallenge(claims), false);
      const { rows } = await pool.query('SELECT jti FROM mfa_challenge_consumed WHERE jti = $1', [jti]);
      assert.equal(rows.length, 1);
    } finally {
      await pool.query('DELETE FROM mfa_challenge_consumed WHERE jti = $1', [jti]);
    }
  },
);
