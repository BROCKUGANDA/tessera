import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { bypassScope, db, pool } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { seatRoom, seatUsage } from './entitlements.ts';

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

test(
  'seatRoom serializes concurrent writes when the seat-consuming write is inside the lock (R3-C-06)',
  { skip: !dbTestsEnabled },
  async () => {
    const { rows } = await pool.query<{ organization_id: string; seat_limit: number | null }>(
      `SELECT organization_id, seat_limit FROM subscriptions WHERE status IN ('active', 'trial') LIMIT 1`,
    );
    const orgId = rows[0]?.organization_id;
    if (!orgId) return;
    const usage = await seatUsage(orgId);
    const occupied = usage.activeSeats + usage.pendingSeats;
    if (occupied >= usage.capacity) return;
    const originalSeatLimit = rows[0]?.seat_limit ?? null;
    const firstId = `inv_test_${crypto.randomBytes(4).toString('hex')}`;
    const secondId = `inv_test_${crypto.randomBytes(4).toString('hex')}`;
    const res = {
      status: () => res,
      json: () => res,
    } as unknown as Parameters<typeof seatRoom>[0];
    try {
      await pool.query('UPDATE subscriptions SET seat_limit = $1 WHERE organization_id = $2', [occupied + 1, orgId]);
      const insertInvite = (id: string) => async (tx: typeof db) => {
        await tx.insert(s.workspaceInvitations).values({
          id,
          organizationId: orgId,
          email: `${id}@example.com`,
          roleKey: 'member',
          tokenHash: `hash_${id}`,
          status: 'pending',
          expiresAt: new Date(Date.now() + 86_400_000),
          isDemo: false,
        });
      };
      const outcomes = await bypassScope(() =>
        Promise.all([
          seatRoom(res, orgId, 1, insertInvite(firstId)),
          seatRoom(res, orgId, 1, insertInvite(secondId)),
        ]),
      );
      assert.equal(outcomes.filter(Boolean).length, 1);
      const persisted = await pool.query<{ id: string }>(
        'SELECT id FROM workspace_invitations WHERE id = ANY($1::text[])',
        [[firstId, secondId]],
      );
      assert.equal(persisted.rows.length, 1);
    } finally {
      await pool.query('DELETE FROM workspace_invitations WHERE id = ANY($1::text[])', [[firstId, secondId]]);
      await pool.query('UPDATE subscriptions SET seat_limit = $1 WHERE organization_id = $2', [originalSeatLimit, orgId]);
    }
  },
);
