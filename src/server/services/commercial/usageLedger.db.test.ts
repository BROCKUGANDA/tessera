import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { bypassScope, pool } from '../../../db/index.ts';
import { resolveEntitlements, resolvedUsageLimit } from './entitlements.ts';
import { UsageLimitError, recordUsage } from './usageLedger.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

test(
  'concurrent usage reservations cannot exceed the monthly allowance when overage is disabled (R3-C-07)',
  { skip: !dbTestsEnabled },
  async () => {
    const { rows } = await pool.query<{ organization_id: string }>(
      `SELECT s.organization_id
         FROM subscriptions s
         JOIN organizations o ON o.id = s.organization_id
        WHERE s.status IN ('active', 'trial')
        ORDER BY o.created_at ASC
        LIMIT 1`,
    );
    const organizationId = rows[0]?.organization_id;
    if (!organizationId) return;

    const ent = await resolveEntitlements(organizationId);
    if (!ent) return;
    const limitValue = resolvedUsageLimit(ent, 'ai_tasks');
    if (!Number.isFinite(limitValue) || limitValue < 2) return;

    const periodLabel = `${new Date().getUTCFullYear()}-${String(new Date().getUTCMonth() + 1).padStart(2, '0')}`;
    const beforeResult = await pool.query<{ id: string; quantity: number; limit_value: number; recorded_at: string }>(
      `SELECT id, quantity, limit_value, recorded_at
         FROM usage_records
        WHERE organization_id = $1 AND metric_key = 'ai_tasks' AND period_label = $2
        LIMIT 1`,
      [organizationId, periodLabel],
    );
    const before = beforeResult.rows[0];
    const testRowId = before?.id ?? `use_test_${organizationId}_${Date.now()}`;
    const meterResult = await pool.query<{ allow_overage: boolean }>(
      `SELECT allow_overage FROM usage_meters WHERE feature_key = 'ai_tasks' LIMIT 1`,
    );
    const meterBefore = meterResult.rows[0]?.allow_overage;
    try {
      // This case covers the hard-limit path; force it even when the meter has
      // credit-funded overage enabled, then restore the previous flag below.
      await pool.query(`UPDATE usage_meters SET allow_overage = false WHERE feature_key = 'ai_tasks'`);
      await pool.query(
        `INSERT INTO usage_records (id, organization_id, metric_key, quantity, limit_value, period_label, is_demo, recorded_at)
         VALUES ($1, $2, 'ai_tasks', $3, $4, $5, false, now())
         ON CONFLICT (organization_id, metric_key, period_label)
         DO UPDATE SET quantity = EXCLUDED.quantity, limit_value = EXCLUDED.limit_value, recorded_at = now()`,
        [testRowId, organizationId, limitValue - 1, limitValue, periodLabel],
      );

      const results = await bypassScope(() =>
        Promise.allSettled([
          recordUsage({ organizationId, featureKey: 'ai_tasks', quantity: 1, idempotencyKey: `c07_${organizationId}_a_${Date.now()}` }),
          recordUsage({ organizationId, featureKey: 'ai_tasks', quantity: 1, idempotencyKey: `c07_${organizationId}_b_${Date.now()}` }),
        ]),
      );
      const fulfilled = results.filter((result) => result.status === 'fulfilled');
      const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.ok(rejected[0].reason instanceof UsageLimitError);
      assert.equal((rejected[0].reason as UsageLimitError).code, 'USAGE_LIMIT_REACHED');

      const afterResult = await pool.query<{ quantity: number }>(
        `SELECT quantity FROM usage_records WHERE organization_id = $1 AND metric_key = 'ai_tasks' AND period_label = $2 LIMIT 1`,
        [organizationId, periodLabel],
      );
      assert.equal(afterResult.rows[0]?.quantity, limitValue);
    } finally {
      try {
        if (before) {
          await pool.query(
            `UPDATE usage_records SET quantity = $1, limit_value = $2, recorded_at = $3 WHERE id = $4`,
            [before.quantity, before.limit_value, before.recorded_at, before.id],
          );
        } else {
          await pool.query(`DELETE FROM usage_records WHERE organization_id = $1 AND metric_key = 'ai_tasks' AND period_label = $2`, [organizationId, periodLabel]);
        }
      } finally {
        if (meterBefore !== undefined) {
          await pool.query(`UPDATE usage_meters SET allow_overage = $1 WHERE feature_key = 'ai_tasks'`, [meterBefore]);
        }
      }
    }
  },
);
