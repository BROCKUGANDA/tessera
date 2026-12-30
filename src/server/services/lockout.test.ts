import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { pool } from '../../db/index.ts';
import { isLocked, lockoutRemainingMs, recordFailure, resetFailures } from './lockout.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';
const key = `test:lockout:${Date.now()}`;
const keyHash = crypto.createHash('sha256').update(key).digest('hex');

test(
  'lockout failures persist in the shared store and lock the account after five attempts (CR-012)',
  { skip: !dbTestsEnabled },
  async () => {
    await resetFailures(key);
    try {
      for (let attempt = 1; attempt <= 4; attempt += 1) {
        assert.equal(await recordFailure(key), attempt);
        assert.equal(await isLocked(key), false);
      }
      assert.equal(await recordFailure(key), 5);
      assert.equal(await isLocked(key), true);
      assert.ok((await lockoutRemainingMs(key)) > 0);
      const { rows } = await pool.query(
        'SELECT failures FROM auth_lockout_records WHERE key_hash = $1',
        [keyHash],
      );
      assert.equal(rows.length, 1);
      assert.equal(Number(rows[0].failures), 5);
    } finally {
      await resetFailures(key);
    }
  },
);
