import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { pool } from '../../db/index.ts';
import { createPostgresRateLimitStore } from './rateLimit.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

test(
  'two Postgres-backed limiter stores share one bucket across instances (CR-012)',
  { skip: !dbTestsEnabled },
  async () => {
    const storeA = createPostgresRateLimitStore();
    const storeB = createPostgresRateLimitStore();
    const key = `test:cr012:${Date.now()}:${Math.random().toString(16).slice(2)}`;
    const keyHash = crypto.createHash('sha256').update(key).digest('hex');
    try {
      const first = await storeA.consume(key, { capacity: 1, refillPerSecond: 0.0001 });
      const second = await storeB.consume(key, { capacity: 1, refillPerSecond: 0.0001 });
      assert.equal(first.allowed, true);
      assert.equal(second.allowed, false);
      assert.ok(second.retryAfterSeconds >= 1);
    } finally {
      await pool.query('DELETE FROM rate_limit_buckets WHERE bucket_key = $1', [keyHash]);
    }
  },
);
