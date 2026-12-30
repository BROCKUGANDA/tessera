import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { pool } from '../../db/index.ts';
import { cleanupSharedSecurityState } from './securityStateMaintenance.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

test(
  'shared security-state cleanup removes only expired rows (CR-012)',
  { skip: !dbTestsEnabled },
  async () => {
    const marker = `test:cleanup:${Date.now()}`;
    const { rows } = await pool.query<{ id: string }>('SELECT id FROM users LIMIT 1');
    if (!rows[0]) return;
    try {
      await pool.query(
        `INSERT INTO rate_limit_buckets (bucket_key, capacity, refill_per_second, tokens, expires_at)
         VALUES ($1, 1, 1, 0, now() - interval '1 hour')`,
        [marker],
      );
      await pool.query(
        `INSERT INTO auth_lockout_records (key_hash, failures, window_started_at, updated_at)
         VALUES ($1, 1, now() - interval '2 days', now() - interval '2 days')`,
        [marker],
      );
      await pool.query(
        `INSERT INTO mfa_challenge_consumed (jti, expires_at) VALUES ($1, now() - interval '1 hour')`,
        [marker],
      );
      await cleanupSharedSecurityState();
      const counts = await Promise.all([
        pool.query('SELECT 1 FROM rate_limit_buckets WHERE bucket_key = $1', [marker]),
        pool.query('SELECT 1 FROM auth_lockout_records WHERE key_hash = $1', [marker]),
        pool.query('SELECT 1 FROM mfa_challenge_consumed WHERE jti = $1', [marker]),
      ]);
      assert.equal(counts[0].rowCount, 0);
      assert.equal(counts[1].rowCount, 0);
      assert.equal(counts[2].rowCount, 0);
    } finally {
      await pool.query('DELETE FROM rate_limit_buckets WHERE bucket_key = $1', [marker]);
      await pool.query('DELETE FROM auth_lockout_records WHERE key_hash = $1', [marker]);
      await pool.query('DELETE FROM mfa_challenge_consumed WHERE jti = $1', [marker]);
    }
  },
);
