import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { bypassScope, pool } from '../../../db/index.ts';
import { consumeCredits, getUsableCreditBalance, grantCredits } from './credits.ts';
import { UsageLimitError, recordUsage, releaseUsage, reserveUsage } from './usageLedger.ts';
import { consumeUsage, usageGate, type JsonRes } from '../entitlements.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

const CREDIT_METRIC = 'discovery_runs' as const;
const SECOND_CREDIT_METRIC = 'mutual_intros' as const;

function uniqueSuffix(): string {
  return `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

interface MeterPatch {
  featureKey: string;
  allowOverage?: boolean;
  creditCost?: number;
}

async function withMeter<T>(patch: MeterPatch, fn: () => Promise<T>): Promise<T> {
  const { rows } = await pool.query<{ allow_overage: boolean; credit_cost: number }>(
    'SELECT allow_overage, credit_cost FROM usage_meters WHERE feature_key = $1 LIMIT 1',
    [patch.featureKey],
  );
  const before = rows[0];
  if (!before) throw new Error(`Test setup: usage meter ${patch.featureKey} is missing.`);
  try {
    await pool.query('UPDATE usage_meters SET allow_overage = $2, credit_cost = $3 WHERE feature_key = $1', [
      patch.featureKey,
      patch.allowOverage ?? before.allow_overage,
      patch.creditCost ?? before.credit_cost,
    ]);
    return await fn();
  } finally {
    await pool.query('UPDATE usage_meters SET allow_overage = $2, credit_cost = $3 WHERE feature_key = $1', [
      patch.featureKey,
      before.allow_overage,
      before.credit_cost,
    ]);
  }
}

async function withMeters<T>(patches: MeterPatch[], fn: () => Promise<T>): Promise<T> {
  const [first, ...rest] = patches;
  if (!first) return fn();
  return withMeter(first, () => withMeters(rest, fn));
}

interface OrgFixture {
  orgId: string;
  subscriptionId: string;
}

/**
 * Immutable ledger tables reject DELETE via triggers. Test cleanup temporarily
 * disables those two guards inside the cleanup transaction, deletes only the
 * fixture organizations (cascading to their rows), and re-enables them. The
 * transaction rollback restores the trigger state if anything fails.
 */
async function cleanupFixtures(orgIds: string[]): Promise<void> {
  if (orgIds.length === 0) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('ALTER TABLE credit_transactions DISABLE TRIGGER trg_credit_transactions_immutable');
    await client.query('ALTER TABLE usage_events DISABLE TRIGGER trg_usage_events_immutable');
    await client.query('DELETE FROM organizations WHERE id = ANY($1::text[])', [orgIds]);
    await client.query('ALTER TABLE credit_transactions ENABLE TRIGGER trg_credit_transactions_immutable');
    await client.query('ALTER TABLE usage_events ENABLE TRIGGER trg_usage_events_immutable');
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

async function createOrgFixture(limits: Record<string, number>): Promise<OrgFixture> {
  const suffix = uniqueSuffix();
  const orgId = `org_test_credit_${suffix}`;
  const subscriptionId = `sub_test_credit_${suffix}`;
  await pool.query('INSERT INTO organizations (id, slug, name) VALUES ($1, $1, $2)', [orgId, `Credit consumption test ${suffix}`]);
  try {
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, status)
       VALUES ($1, $2, 'professional', 'Professional', 'active')`,
      [subscriptionId, orgId],
    );
    for (const [featureKey, limitValue] of Object.entries(limits)) {
      await pool.query(
        `INSERT INTO entitlements (id, organization_id, feature_key, enabled, limit_value, source, effective_from, reason)
         VALUES ($1, $2, $3, true, $4, 'admin', now() - interval '1 day', 'credit consumption test')`,
        [`ent_test_credit_${suffix}_${featureKey}`, orgId, featureKey, limitValue],
      );
    }
  } catch (err) {
    await cleanupFixtures([orgId]).catch(() => undefined);
    throw err;
  }
  return { orgId, subscriptionId };
}

async function grantTestCredits(orgId: string, amount: number, expiresAt: Date | null = null): Promise<void> {
  await grantCredits({
    organizationId: orgId,
    category: 'purchased',
    amount,
    expiresAt,
    reason: 'credit consumption test grant',
    idempotencyKey: `grant_${orgId}_${crypto.randomBytes(4).toString('hex')}`,
  });
}

async function walletTotal(orgId: string): Promise<number> {
  const { rows } = await pool.query<{ total: string | number | null }>(
    `SELECT (purchased_balance + promotional_balance + granted_balance) AS total
       FROM credit_wallets WHERE organization_id = $1`,
    [orgId],
  );
  return Number(rows[0]?.total ?? 0);
}

async function aggregateQuantity(orgId: string, metricKey: string): Promise<number> {
  const { rows } = await pool.query<{ quantity: number }>(
    'SELECT quantity FROM usage_records WHERE organization_id = $1 AND metric_key = $2 LIMIT 1',
    [orgId, metricKey],
  );
  return Number(rows[0]?.quantity ?? 0);
}

interface UsageEventRow {
  id: string;
  feature_key: string;
  idempotency_key: string;
  quantity: string;
  allowance_consumed: string;
  credit_consumed: number;
  status: string;
}

async function usageEventRows(orgId: string, idempotencyKey?: string): Promise<UsageEventRow[]> {
  const params: string[] = [orgId];
  let sqlText = `SELECT id, feature_key, idempotency_key, quantity, allowance_consumed, credit_consumed, status
                   FROM usage_events WHERE organization_id = $1`;
  if (idempotencyKey) {
    params.push(idempotencyKey);
    sqlText += ' AND idempotency_key = $2';
  }
  sqlText += ' ORDER BY occurred_at, id';
  const { rows } = await pool.query<UsageEventRow>(sqlText, params);
  return rows;
}

interface CreditTransactionRow {
  id: string;
  kind: string;
  category: string;
  amount: number;
  idempotency_key: string;
  reference_type: string;
  reference_id: string;
}

async function creditTransactionRows(orgId: string): Promise<CreditTransactionRow[]> {
  const { rows } = await pool.query<CreditTransactionRow>(
    `SELECT id, kind, category, amount, idempotency_key, reference_type, reference_id
       FROM credit_transactions WHERE organization_id = $1 ORDER BY created_at, id`,
    [orgId],
  );
  return rows;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  assert.fail('Expected the operation to be rejected.');
}

function fakeRes(): { res: JsonRes; result: { status: number; body: Record<string, unknown> | null } } {
  const result: { status: number; body: Record<string, unknown> | null } = { status: 0, body: null };
  const res = {
    status(code: number) {
      result.status = code;
      return res;
    },
    json(body: unknown) {
      result.body = body as Record<string, unknown>;
      return res;
    },
  } as unknown as JsonRes;
  return { res, result };
}

test('credit-funded overage: usage within the plan allowance records with no credit debit', { skip: !dbTestsEnabled }, async () => {
  const fixture = await createOrgFixture({ [CREDIT_METRIC]: 5 });
  try {
    await withMeter({ featureKey: CREDIT_METRIC, allowOverage: true, creditCost: 1 }, async () => {
      await grantTestCredits(fixture.orgId, 10);
      const reservation = await bypassScope(() =>
        recordUsage({
          organizationId: fixture.orgId,
          featureKey: CREDIT_METRIC,
          quantity: 3,
          idempotencyKey: `within_${fixture.orgId}`,
        }),
      );
      assert.equal(reservation.status, 'committed');

      assert.equal(await walletTotal(fixture.orgId), 10);
      assert.equal(await aggregateQuantity(fixture.orgId, CREDIT_METRIC), 3);
      const events = await usageEventRows(fixture.orgId);
      assert.equal(events.length, 1);
      assert.equal(Number(events[0]?.quantity), 3);
      assert.equal(Number(events[0]?.allowance_consumed), 3);
      assert.equal(events[0]?.credit_consumed, 0);
      const transactions = await creditTransactionRows(fixture.orgId);
      assert.equal(transactions.length, 1);
      assert.equal(transactions[0]?.kind, 'grant');
    });
  } finally {
    await cleanupFixtures([fixture.orgId]);
  }
});

test('credit-funded overage: exceeding the allowance debits ceil(overage * cost) credits and records credits actually debited', { skip: !dbTestsEnabled }, async () => {
  const fixture = await createOrgFixture({ [CREDIT_METRIC]: 2 });
  try {
    await withMeter({ featureKey: CREDIT_METRIC, allowOverage: true, creditCost: 2 }, async () => {
      await grantTestCredits(fixture.orgId, 10);
      const first = await bypassScope(() =>
        recordUsage({
          organizationId: fixture.orgId,
          featureKey: CREDIT_METRIC,
          quantity: 3,
          idempotencyKey: `overage_a_${fixture.orgId}`,
        }),
      );
      assert.equal(first.status, 'committed');
      // 2 units covered by the allowance, 1 overage unit * 2 credits = 2 credits.
      assert.equal(await walletTotal(fixture.orgId), 8);
      assert.equal(await aggregateQuantity(fixture.orgId, CREDIT_METRIC), 3);
      const firstEvent = (await usageEventRows(fixture.orgId, `overage_a_${fixture.orgId}`))[0];
      assert.equal(Number(firstEvent?.allowance_consumed), 2);
      assert.equal(firstEvent?.credit_consumed, 2);
      const firstTransactions = await creditTransactionRows(fixture.orgId);
      const firstConsumes = firstTransactions.filter((row) => row.kind === 'consume');
      assert.equal(firstConsumes.length, 1);
      assert.equal(firstConsumes[0]?.amount, -2);

      // Once the allowance is used up, every unit is overage: 2 units * 2 = 4 credits.
      const second = await bypassScope(() =>
        recordUsage({
          organizationId: fixture.orgId,
          featureKey: CREDIT_METRIC,
          quantity: 2,
          idempotencyKey: `overage_b_${fixture.orgId}`,
        }),
      );
      assert.equal(second.status, 'committed');
      assert.equal(await walletTotal(fixture.orgId), 4);
      assert.equal(await aggregateQuantity(fixture.orgId, CREDIT_METRIC), 5);
      const secondEvent = (await usageEventRows(fixture.orgId, `overage_b_${fixture.orgId}`))[0];
      assert.equal(Number(secondEvent?.allowance_consumed), 0);
      assert.equal(secondEvent?.credit_consumed, 4);
      const consumes = (await creditTransactionRows(fixture.orgId)).filter((row) => row.kind === 'consume');
      assert.equal(consumes.length, 2);
      assert.equal(consumes.reduce((sum, row) => sum + row.amount, 0), -6);
    });
  } finally {
    await cleanupFixtures([fixture.orgId]);
  }
});

test('credit-funded overage: insufficient credits roll back the event, aggregate and wallet with a 402 INSUFFICIENT_CREDITS error', { skip: !dbTestsEnabled }, async () => {
  const fixture = await createOrgFixture({ [CREDIT_METRIC]: 2 });
  try {
    await withMeter({ featureKey: CREDIT_METRIC, allowOverage: true, creditCost: 1 }, async () => {
      await grantTestCredits(fixture.orgId, 1);
      await bypassScope(() =>
        recordUsage({
          organizationId: fixture.orgId,
          featureKey: CREDIT_METRIC,
          quantity: 2,
          idempotencyKey: `insufficient_base_${fixture.orgId}`,
        }),
      );
      assert.equal(await walletTotal(fixture.orgId), 1);
      assert.equal(await aggregateQuantity(fixture.orgId, CREDIT_METRIC), 2);

      const failedKey = `insufficient_${fixture.orgId}`;
      const error = await rejection(
        bypassScope(() =>
          recordUsage({
            organizationId: fixture.orgId,
            featureKey: CREDIT_METRIC,
            quantity: 2,
            idempotencyKey: failedKey,
          }),
        ),
      );
      assert.ok(error instanceof UsageLimitError);
      assert.equal(error.status, 402);
      assert.equal(error.code, 'INSUFFICIENT_CREDITS');
      assert.equal(error.metricKey, CREDIT_METRIC);
      assert.match(error.message, /not enough credits/i);

      // The 2 unit overage costs 2 credits; the wallet only had 1, so nothing may persist.
      assert.equal(await walletTotal(fixture.orgId), 1);
      assert.equal(await aggregateQuantity(fixture.orgId, CREDIT_METRIC), 2);
      assert.equal((await usageEventRows(fixture.orgId)).length, 1);
      assert.equal((await usageEventRows(fixture.orgId, failedKey)).length, 0);
      const transactions = await creditTransactionRows(fixture.orgId);
      assert.equal(transactions.length, 1);
      assert.equal(transactions[0]?.kind, 'grant');
    });
  } finally {
    await cleanupFixtures([fixture.orgId]);
  }
});

test('allow_overage=false keeps the hard USAGE_LIMIT_REACHED limit even with credits available', { skip: !dbTestsEnabled }, async () => {
  const fixture = await createOrgFixture({ [CREDIT_METRIC]: 2 });
  try {
    await withMeter({ featureKey: CREDIT_METRIC, allowOverage: false, creditCost: 1 }, async () => {
      await grantTestCredits(fixture.orgId, 10);
      await bypassScope(() =>
        recordUsage({
          organizationId: fixture.orgId,
          featureKey: CREDIT_METRIC,
          quantity: 2,
          idempotencyKey: `hard_base_${fixture.orgId}`,
        }),
      );
      const error = await rejection(
        bypassScope(() =>
          recordUsage({
            organizationId: fixture.orgId,
            featureKey: CREDIT_METRIC,
            quantity: 1,
            idempotencyKey: `hard_over_${fixture.orgId}`,
          }),
        ),
      );
      assert.ok(error instanceof UsageLimitError);
      assert.equal(error.status, 402);
      assert.equal(error.code, 'USAGE_LIMIT_REACHED');
      assert.equal(await walletTotal(fixture.orgId), 10);
      assert.equal(await aggregateQuantity(fixture.orgId, CREDIT_METRIC), 2);
      assert.equal((await usageEventRows(fixture.orgId)).length, 1);
      assert.equal((await creditTransactionRows(fixture.orgId)).filter((row) => row.kind === 'consume').length, 0);
    });
  } finally {
    await cleanupFixtures([fixture.orgId]);
  }
});

test('limitValue <= 0 keeps PLAN_USAGE_NOT_INCLUDED even when overage is enabled and credits are available', { skip: !dbTestsEnabled }, async () => {
  const fixture = await createOrgFixture({ [SECOND_CREDIT_METRIC]: 0 });
  try {
    await withMeter({ featureKey: SECOND_CREDIT_METRIC, allowOverage: true, creditCost: 1 }, async () => {
      await grantTestCredits(fixture.orgId, 10);
      const error = await rejection(
        bypassScope(() =>
          recordUsage({
            organizationId: fixture.orgId,
            featureKey: SECOND_CREDIT_METRIC,
            quantity: 1,
            idempotencyKey: `excluded_${fixture.orgId}`,
          }),
        ),
      );
      assert.ok(error instanceof UsageLimitError);
      assert.equal(error.status, 402);
      assert.equal(error.code, 'PLAN_USAGE_NOT_INCLUDED');
      assert.equal(await walletTotal(fixture.orgId), 10);
      assert.equal(await aggregateQuantity(fixture.orgId, SECOND_CREDIT_METRIC), 0);
      assert.equal((await usageEventRows(fixture.orgId)).length, 0);
      assert.equal((await creditTransactionRows(fixture.orgId)).filter((row) => row.kind === 'consume').length, 0);
    });
  } finally {
    await cleanupFixtures([fixture.orgId]);
  }
});

test('idempotent replay of a credit-funded usage reservation neither double-debits nor double-counts', { skip: !dbTestsEnabled }, async () => {
  const fixture = await createOrgFixture({ [CREDIT_METRIC]: 2 });
  try {
    await withMeter({ featureKey: CREDIT_METRIC, allowOverage: true, creditCost: 1 }, async () => {
      await grantTestCredits(fixture.orgId, 10);
      const key = `replay_${fixture.orgId}`;
      const input = {
        organizationId: fixture.orgId,
        featureKey: CREDIT_METRIC,
        quantity: 3,
        idempotencyKey: key,
      };
      const first = await bypassScope(() => recordUsage(input));
      assert.equal(first.alreadyRecorded, false);
      assert.equal(first.status, 'committed');
      assert.equal(await walletTotal(fixture.orgId), 9);
      assert.equal(await aggregateQuantity(fixture.orgId, CREDIT_METRIC), 3);

      const replay = await bypassScope(() => recordUsage(input));
      assert.equal(replay.id, first.id);
      assert.equal(replay.alreadyRecorded, true);
      assert.equal(replay.quantity, 3);
      assert.equal(replay.status, 'committed');
      assert.equal(await walletTotal(fixture.orgId), 9);
      assert.equal(await aggregateQuantity(fixture.orgId, CREDIT_METRIC), 3);
      assert.equal((await usageEventRows(fixture.orgId)).length, 1);
      const consumes = (await creditTransactionRows(fixture.orgId)).filter((row) => row.kind === 'consume');
      assert.equal(consumes.length, 1);
      assert.equal(consumes[0]?.amount, -1);

      // reserveUsage must return the same existing reservation consistently too.
      const reservedReplay = await bypassScope(() => reserveUsage(input));
      assert.equal(reservedReplay.id, first.id);
      assert.equal(reservedReplay.alreadyRecorded, true);
      assert.equal(reservedReplay.status, 'committed');
      assert.equal(await walletTotal(fixture.orgId), 9);
      assert.equal(await aggregateQuantity(fixture.orgId, CREDIT_METRIC), 3);
    });
  } finally {
    await cleanupFixtures([fixture.orgId]);
  }
});

test('consumeCredits stays idempotent, reads the wallet inside its transaction and reports typed insufficient-credit errors', { skip: !dbTestsEnabled }, async () => {
  const fixture = await createOrgFixture({});
  try {
    await grantTestCredits(fixture.orgId, 5);
    const key = `direct_consume_${fixture.orgId}`;
    const first = await consumeCredits({
      organizationId: fixture.orgId,
      amount: 2,
      idempotencyKey: key,
      reason: 'direct credit consumption test',
    });
    assert.equal(first.consumed, 2);
    assert.equal(first.remaining, 3);
    assert.equal(first.transactions.length, 1);
    assert.equal(first.transactions[0]?.amount, -2);
    assert.equal(await walletTotal(fixture.orgId), 3);

    // Replay uses the idempotent branch; it must not debit again or re-validate a new amount.
    const replay = await consumeCredits({
      organizationId: fixture.orgId,
      amount: 4,
      idempotencyKey: key,
      reason: 'direct credit consumption test',
    });
    assert.equal(replay.consumed, 2);
    assert.equal(replay.remaining, 3);
    assert.deepEqual(
      replay.transactions.map((row) => row.id),
      first.transactions.map((row) => row.id),
    );
    assert.equal(await walletTotal(fixture.orgId), 3);
    assert.equal((await creditTransactionRows(fixture.orgId)).filter((row) => row.kind === 'consume').length, 1);

    const error = await rejection(
      consumeCredits({
        organizationId: fixture.orgId,
        amount: 4,
        idempotencyKey: `direct_insufficient_${fixture.orgId}`,
      }),
    );
    assert.equal((error as { status?: number }).status, 402);
    assert.equal((error as { code?: string }).code, 'INSUFFICIENT_CREDITS');
    assert.equal(await walletTotal(fixture.orgId), 3);
    assert.equal((await creditTransactionRows(fixture.orgId)).filter((row) => row.kind === 'consume').length, 1);
  } finally {
    await cleanupFixtures([fixture.orgId]);
  }
});

test('concurrent overage reservations across metrics cannot overspend the credit wallet', { skip: !dbTestsEnabled }, async () => {
  const fixture = await createOrgFixture({ [CREDIT_METRIC]: 1, [SECOND_CREDIT_METRIC]: 1 });
  try {
    await withMeters(
      [
        { featureKey: CREDIT_METRIC, allowOverage: true, creditCost: 1 },
        { featureKey: SECOND_CREDIT_METRIC, allowOverage: true, creditCost: 1 },
      ],
      async () => {
        await grantTestCredits(fixture.orgId, 2);
        // Exhaust both plan allowances for free first.
        await bypassScope(() =>
          recordUsage({
            organizationId: fixture.orgId,
            featureKey: CREDIT_METRIC,
            quantity: 1,
            idempotencyKey: `seed_a_${fixture.orgId}`,
          }),
        );
        await bypassScope(() =>
          recordUsage({
            organizationId: fixture.orgId,
            featureKey: SECOND_CREDIT_METRIC,
            quantity: 1,
            idempotencyKey: `seed_b_${fixture.orgId}`,
          }),
        );

        const suffix = uniqueSuffix();
        const results = await bypassScope(() =>
          Promise.allSettled([
            recordUsage({ organizationId: fixture.orgId, featureKey: CREDIT_METRIC, quantity: 1, idempotencyKey: `conc_a1_${suffix}` }),
            recordUsage({ organizationId: fixture.orgId, featureKey: CREDIT_METRIC, quantity: 1, idempotencyKey: `conc_a2_${suffix}` }),
            recordUsage({ organizationId: fixture.orgId, featureKey: SECOND_CREDIT_METRIC, quantity: 1, idempotencyKey: `conc_b1_${suffix}` }),
            recordUsage({ organizationId: fixture.orgId, featureKey: SECOND_CREDIT_METRIC, quantity: 1, idempotencyKey: `conc_b2_${suffix}` }),
          ]),
        );
        const fulfilled = results.filter((result) => result.status === 'fulfilled');
        const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
        assert.equal(fulfilled.length, 2);
        assert.equal(rejected.length, 2);
        for (const result of rejected) {
          assert.ok(result.reason instanceof UsageLimitError);
          assert.equal(result.reason.status, 402);
          assert.equal(result.reason.code, 'INSUFFICIENT_CREDITS');
        }

        // 2 free seed units + 2 credit-funded units; wallet must be exactly empty.
        assert.equal(await walletTotal(fixture.orgId), 0);
        const totalQuantityResult = await pool.query<{ total: string }>(
          'SELECT COALESCE(SUM(quantity), 0)::text AS total FROM usage_records WHERE organization_id = $1',
          [fixture.orgId],
        );
        assert.equal(Number(totalQuantityResult.rows[0]?.total ?? 0), 4);
        assert.equal((await usageEventRows(fixture.orgId)).length, 4);
        const consumes = (await creditTransactionRows(fixture.orgId)).filter((row) => row.kind === 'consume');
        assert.equal(consumes.length, 2);
        assert.equal(consumes.reduce((sum, row) => sum + row.amount, 0), -2);
      },
    );
  } finally {
    await cleanupFixtures([fixture.orgId]);
  }
});

test('releasing a credit-funded reservation restores its aggregate and refunds credits exactly once', { skip: !dbTestsEnabled }, async () => {
  const fixture = await createOrgFixture({ [CREDIT_METRIC]: 2 });
  try {
    await withMeter({ featureKey: CREDIT_METRIC, allowOverage: true, creditCost: 2 }, async () => {
      await grantTestCredits(fixture.orgId, 10);
      await bypassScope(() =>
        recordUsage({
          organizationId: fixture.orgId,
          featureKey: CREDIT_METRIC,
          quantity: 2,
          idempotencyKey: `release_base_${fixture.orgId}`,
        }),
      );
      assert.equal(await walletTotal(fixture.orgId), 10);
      assert.equal(await aggregateQuantity(fixture.orgId, CREDIT_METRIC), 2);

      const reservation = await bypassScope(() =>
        reserveUsage({
          organizationId: fixture.orgId,
          featureKey: CREDIT_METRIC,
          quantity: 2,
          idempotencyKey: `release_reserved_${fixture.orgId}`,
        }),
      );
      assert.equal(reservation.status, 'reserved');
      assert.equal(await walletTotal(fixture.orgId), 6);
      assert.equal(await aggregateQuantity(fixture.orgId, CREDIT_METRIC), 4);
      const reservedEvent = (await usageEventRows(fixture.orgId, `release_reserved_${fixture.orgId}`))[0];
      assert.equal(reservedEvent?.credit_consumed, 4);

      await releaseUsage(reservation.id, 'test release');
      assert.equal(await walletTotal(fixture.orgId), 10);
      assert.equal(await aggregateQuantity(fixture.orgId, CREDIT_METRIC), 2);
      const released = (await usageEventRows(fixture.orgId, `release_reserved_${fixture.orgId}`))[0];
      assert.equal(released?.status, 'released');
      assert.equal(released?.credit_consumed, 4);
      let refunds = (await creditTransactionRows(fixture.orgId)).filter((row) => row.kind === 'refund');
      assert.equal(refunds.length, 1);
      assert.equal(refunds[0]?.amount, 4);

      // Replaying release must not refund or decrement the aggregate a second time.
      await releaseUsage(reservation.id);
      assert.equal(await walletTotal(fixture.orgId), 10);
      assert.equal(await aggregateQuantity(fixture.orgId, CREDIT_METRIC), 2);
      refunds = (await creditTransactionRows(fixture.orgId)).filter((row) => row.kind === 'refund');
      assert.equal(refunds.length, 1);

      // Committed usage is final: release is rejected and no credits are returned.
      const committed = await bypassScope(() =>
        recordUsage({
          organizationId: fixture.orgId,
          featureKey: CREDIT_METRIC,
          quantity: 1,
          idempotencyKey: `release_committed_${fixture.orgId}`,
        }),
      );
      assert.equal(await walletTotal(fixture.orgId), 8);
      const error = await rejection(releaseUsage(committed.id));
      assert.match((error as Error).message, /committed/);
      assert.equal(await walletTotal(fixture.orgId), 8);
      assert.equal(await aggregateQuantity(fixture.orgId, CREDIT_METRIC), 3);
      assert.equal((await creditTransactionRows(fixture.orgId)).filter((row) => row.kind === 'refund').length, 1);
    });
  } finally {
    await cleanupFixtures([fixture.orgId]);
  }
});

test('usageGate preflights credit-funded overage and the atomic debit remains the final guard', { skip: !dbTestsEnabled }, async () => {
  const fixture = await createOrgFixture({ [CREDIT_METRIC]: 1 });
  try {
    await withMeter({ featureKey: CREDIT_METRIC, allowOverage: true, creditCost: 1 }, async () => {
      await grantTestCredits(fixture.orgId, 1);
      await bypassScope(() =>
        recordUsage({
          organizationId: fixture.orgId,
          featureKey: CREDIT_METRIC,
          quantity: 1,
          idempotencyKey: `gate_base_${fixture.orgId}`,
        }),
      );

      const openGate = fakeRes();
      assert.equal(await bypassScope(() => usageGate(openGate.res, fixture.orgId, CREDIT_METRIC)), true);
      assert.equal(openGate.result.status, 0);
      assert.equal(openGate.result.body, null);
      assert.equal(await getUsableCreditBalance(fixture.orgId), 1);

      const firstConsume = fakeRes();
      assert.equal(
        await bypassScope(() => consumeUsage(firstConsume.res, fixture.orgId, CREDIT_METRIC, 1)),
        true,
      );
      assert.equal(firstConsume.result.status, 0);
      assert.equal(await walletTotal(fixture.orgId), 0);
      assert.equal(await getUsableCreditBalance(fixture.orgId), 0);
      assert.equal(await aggregateQuantity(fixture.orgId, CREDIT_METRIC), 2);

      // With no usable credits left, the gate preflights and rejects before route work.
      const emptyWalletGate = fakeRes();
      assert.equal(await bypassScope(() => usageGate(emptyWalletGate.res, fixture.orgId, CREDIT_METRIC)), false);
      assert.equal(emptyWalletGate.result.status, 402);
      assert.equal(emptyWalletGate.result.body?.['code'], 'INSUFFICIENT_CREDITS');
      assert.match(String(emptyWalletGate.result.body?.['error'] ?? ''), /usable credits/i);
      assert.equal(await walletTotal(fixture.orgId), 0);
      assert.equal(await aggregateQuantity(fixture.orgId, CREDIT_METRIC), 2);

      // Even if a caller gets past a stale gate, the atomic debit still rejects
      // with the same 402 and leaves usage and wallet untouched.
      const blockedConsume = fakeRes();
      assert.equal(
        await bypassScope(() => consumeUsage(blockedConsume.res, fixture.orgId, CREDIT_METRIC, 1)),
        false,
      );
      assert.equal(blockedConsume.result.status, 402);
      assert.equal(blockedConsume.result.body?.['code'], 'INSUFFICIENT_CREDITS');
      assert.equal(await walletTotal(fixture.orgId), 0);
      assert.equal(await aggregateQuantity(fixture.orgId, CREDIT_METRIC), 2);
      assert.equal((await usageEventRows(fixture.orgId)).length, 2);
    });
  } finally {
    await cleanupFixtures([fixture.orgId]);
  }
});

test('usageGate counts only unexpired, unconsumed credits when preflighting credit-funded overage', { skip: !dbTestsEnabled }, async () => {
  const fixture = await createOrgFixture({ [CREDIT_METRIC]: 1 });
  try {
    await withMeter({ featureKey: CREDIT_METRIC, allowOverage: true, creditCost: 2 }, async () => {
      // An expired lot stays in the wallet balance until the lifecycle sweep, but
      // it cannot fund a debit and must not satisfy the gate preflight.
      await grantTestCredits(fixture.orgId, 5, new Date(Date.now() - 60 * 60 * 1000));
      await bypassScope(() =>
        recordUsage({
          organizationId: fixture.orgId,
          featureKey: CREDIT_METRIC,
          quantity: 1,
          idempotencyKey: `expired_base_${fixture.orgId}`,
        }),
      );
      assert.equal(await walletTotal(fixture.orgId), 5);
      assert.equal(await getUsableCreditBalance(fixture.orgId), 0);
      const expiredOnlyGate = fakeRes();
      assert.equal(
        await bypassScope(() => usageGate(expiredOnlyGate.res, fixture.orgId, CREDIT_METRIC)),
        false,
      );
      assert.equal(expiredOnlyGate.result.status, 402);
      assert.equal(expiredOnlyGate.result.body?.['code'], 'INSUFFICIENT_CREDITS');

      // One usable credit is still short of the 2 credits needed for one unit.
      await grantTestCredits(fixture.orgId, 1);
      assert.equal(await getUsableCreditBalance(fixture.orgId), 1);
      const shortGate = fakeRes();
      assert.equal(await bypassScope(() => usageGate(shortGate.res, fixture.orgId, CREDIT_METRIC)), false);
      assert.equal(shortGate.result.status, 402);
      assert.equal(shortGate.result.body?.['code'], 'INSUFFICIENT_CREDITS');

      // Two usable credits meet the per-unit cost, and the debit consumes them.
      await grantTestCredits(fixture.orgId, 1);
      assert.equal(await getUsableCreditBalance(fixture.orgId), 2);
      const fundedGate = fakeRes();
      assert.equal(await bypassScope(() => usageGate(fundedGate.res, fixture.orgId, CREDIT_METRIC)), true);
      assert.equal(fundedGate.result.status, 0);
      const consume = fakeRes();
      assert.equal(
        await bypassScope(() => consumeUsage(consume.res, fixture.orgId, CREDIT_METRIC, 1)),
        true,
      );
      assert.equal(await getUsableCreditBalance(fixture.orgId), 0);
      // Wallet totals still include the expired lot until expiry is swept.
      assert.equal(await walletTotal(fixture.orgId), 5);
      assert.equal(await aggregateQuantity(fixture.orgId, CREDIT_METRIC), 2);
      const consumeRows = (await creditTransactionRows(fixture.orgId)).filter((row) => row.kind === 'consume');
      // Two one-credit lots back the 2-credit unit, so each lot gets its own debit row.
      assert.equal(consumeRows.length, 2);
      assert.equal(consumeRows.reduce((sum, row) => sum + row.amount, 0), -2);
    });
  } finally {
    await cleanupFixtures([fixture.orgId]);
  }
});

test('usageGate keeps blocking allow_overage=false meters and plan-excluded metrics even with credits', { skip: !dbTestsEnabled }, async () => {
  const hardFixture = await createOrgFixture({ [CREDIT_METRIC]: 1 });
  const excludedFixture = await createOrgFixture({ [SECOND_CREDIT_METRIC]: 0 });
  try {
    await withMeter({ featureKey: CREDIT_METRIC, allowOverage: false, creditCost: 1 }, async () => {
      await grantTestCredits(hardFixture.orgId, 10);
      await bypassScope(() =>
        recordUsage({
          organizationId: hardFixture.orgId,
          featureKey: CREDIT_METRIC,
          quantity: 1,
          idempotencyKey: `gate_hard_${hardFixture.orgId}`,
        }),
      );
      const hardGate = fakeRes();
      assert.equal(
        await bypassScope(() => usageGate(hardGate.res, hardFixture.orgId, CREDIT_METRIC)),
        false,
      );
      assert.equal(hardGate.result.status, 402);
      assert.equal(hardGate.result.body?.['code'], 'USAGE_LIMIT_REACHED');
      assert.equal(await walletTotal(hardFixture.orgId), 10);

      await withMeter({ featureKey: SECOND_CREDIT_METRIC, allowOverage: true, creditCost: 1 }, async () => {
        await grantTestCredits(excludedFixture.orgId, 10);
        const excludedGate = fakeRes();
        assert.equal(
          await bypassScope(() => usageGate(excludedGate.res, excludedFixture.orgId, SECOND_CREDIT_METRIC)),
          false,
        );
        assert.equal(excludedGate.result.status, 402);
        assert.equal(excludedGate.result.body?.['code'], 'PLAN_USAGE_NOT_INCLUDED');
        assert.equal(await walletTotal(excludedFixture.orgId), 10);
      });
    });
  } finally {
    await cleanupFixtures([hardFixture.orgId, excludedFixture.orgId]);
  }
});
