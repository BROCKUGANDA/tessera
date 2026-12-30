import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { pool } from '../../db/index.ts';
import { seatUsage } from './entitlements.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

test(
  'expired pending invitations do not reserve a seat (R3-C-05)',
  { skip: !dbTestsEnabled },
  async () => {
    const { rows } = await pool.query<{ id: string }>('SELECT id FROM organizations LIMIT 1');
    if (!rows[0]) return;
    const orgId = rows[0].id;
    const before = await seatUsage(orgId);
    const expiredId = `inv_test_${crypto.randomBytes(4).toString('hex')}`;
    const futureId = `inv_test_${crypto.randomBytes(4).toString('hex')}`;
    try {
      await pool.query(
        `INSERT INTO workspace_invitations (id, organization_id, email, role_key, token_hash, status, expires_at)
         VALUES ($1, $2, 'expired@example.com', 'member', $3, 'pending', now() - interval '1 day')`,
        [expiredId, orgId, `expired_${expiredId}`],
      );
      const afterExpired = await seatUsage(orgId);
      assert.equal(afterExpired.pendingSeats, before.pendingSeats);

      await pool.query(
        `INSERT INTO workspace_invitations (id, organization_id, email, role_key, token_hash, status, expires_at)
         VALUES ($1, $2, 'future@example.com', 'member', $3, 'pending', now() + interval '1 day')`,
        [futureId, orgId, `future_${futureId}`],
      );
      const afterFuture = await seatUsage(orgId);
      assert.equal(afterFuture.pendingSeats, before.pendingSeats + 1);
    } finally {
      await pool.query('DELETE FROM workspace_invitations WHERE id = ANY($1::text[])', [[expiredId, futureId]]);
    }
  },
);
