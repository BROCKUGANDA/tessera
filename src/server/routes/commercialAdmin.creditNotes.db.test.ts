import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import test from 'node:test';
import express from 'express';
import { pool } from '../../db/index.ts';
import { tenantScope } from '../../db/tenant.ts';
import { generateTotpSecret, totpAt } from '../../domain/mfaTotp.ts';
import { encryptMfaSecret } from '../services/mfaSecrets.ts';
import { createCommercialAdminRouter } from './commercialAdmin.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

async function cleanup(orgId: string, userId: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('ALTER TABLE financial_ledger_entries DISABLE TRIGGER trg_financial_ledger_immutable');
    await client.query('ALTER TABLE credit_notes DISABLE TRIGGER trg_credit_notes_immutable');
    await client.query('ALTER TABLE invoices DISABLE TRIGGER trg_invoices_immutable');
    await client.query('DELETE FROM revenue_recognition_schedules WHERE organization_id = $1', [orgId]);
    await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
    await client.query('DELETE FROM users WHERE id = $1', [userId]);
    await client.query('ALTER TABLE invoices ENABLE TRIGGER trg_invoices_immutable');
    await client.query('ALTER TABLE credit_notes ENABLE TRIGGER trg_credit_notes_immutable');
    await client.query('ALTER TABLE financial_ledger_entries ENABLE TRIGGER trg_financial_ledger_immutable');
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

test('platform credit-note endpoint requires MFA step-up and persists the allocation policy idempotently', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_admincn_${suffix}`;
  const subId = `sub_test_admincn_${suffix}`;
  const invoiceId = `inv_test_admincn_${suffix}`;
  const adminUserId = `usr_test_admincn_${suffix}`;
  const secret = generateTotpSecret();
  const previousKey = process.env['MFA_SECRET_ENCRYPTION_KEY'];
  if (!previousKey) process.env['MFA_SECRET_ENCRYPTION_KEY'] = crypto.randomBytes(32).toString('hex');
  let server: Server | null = null;
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, 'Admin credit-note test', 'pro')`, [orgId]);
    await pool.query(
      `INSERT INTO users (id, uid, email, display_name, platform_role, mfa_enabled, mfa_secret)
       VALUES ($1, $1, $2, 'Platform Admin', 'platform_admin', true, $3)`,
      [adminUserId, `admincn-${suffix}@example.test`, encryptMfaSecret(secret.base32)],
    );
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, billing_cycle, status, monthly_price_usd, currency, seat_limit, seats_used)
       VALUES ($1, $2, 'pro', 'Pro', 'monthly', 'active', 100, 'USD', 5, 1)`,
      [subId, orgId],
    );
    await pool.query(
      `INSERT INTO invoices (id, organization_id, invoice_number, amount_usd, currency, amount_minor, plan_name, billing_cycle, status, period_label, subtotal_minor, tax_minor, amount_paid_minor, amount_due_minor, paystack_reference, is_demo)
       VALUES ($1, $2, $3, 115, 'USD', 11500, 'Pro', 'monthly', 'paid', 'test', 10000, 1500, 11500, 0, $4, false)`,
      [invoiceId, orgId, `INV-TEST-ADMINCN-${suffix}`, `TSR-PAY-ADMINCN-${suffix}`],
    );
    const now = new Date();
    await pool.query(
      `INSERT INTO revenue_recognition_schedules
         (id, organization_id, invoice_id, subscription_id, currency, total_deferred_minor, recognized_minor, period_start, period_end, status)
       VALUES ($1, $2, $3, $4, 'USD', 10000, 5000, $5, $6, 'active')`,
      [`revsched_admincn_${suffix}`, orgId, invoiceId, subId, new Date(now.getTime() - 15 * 86_400_000), new Date(now.getTime() + 15 * 86_400_000)],
    );

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as unknown as { actor: unknown }).actor = {
        organizationId: orgId,
        userId: adminUserId,
        displayName: 'Platform Admin',
        email: `admincn-${suffix}@example.test`,
        role: 'platform_admin',
        platformRole: 'platform_admin',
        isSandbox: false,
      };
      next();
    });
    app.use(tenantScope());
    app.use('/api/v1', createCommercialAdminRouter());
    server = await new Promise<Server>((resolve) => {
      const httpServer = app.listen(0, '127.0.0.1');
      httpServer.once('listening', () => resolve(httpServer));
    });
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/api/v1/platform/commercial/invoices/${invoiceId}/credit-notes`;
    const idempotencyKey = `admincn-key-${suffix}`;
    const body = { amountMinor: 2300, reason: 'Goodwill credit; service continues unchanged', allocationPolicy: 'goodwill' };

    const noStepUp = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey }, body: JSON.stringify(body) });
    assert.equal(noStepUp.status, 403, 'financial credit-note issuance requires MFA step-up');

    const first = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey, 'x-mfa-step-up': totpAt(secret.bytes, Date.now()) },
      body: JSON.stringify(body),
    });
    const firstBody = await first.json() as { creditNote?: { id: string; allocationPolicy?: string; deferredReversedMinor?: number | string } };
    assert.equal(first.status, 201, `goodwill credit note should issue: ${JSON.stringify(firstBody)}`);
    assert.equal(firstBody.creditNote?.allocationPolicy, 'goodwill');
    assert.equal(Number(firstBody.creditNote?.deferredReversedMinor), 0, 'goodwill does not clear deferred revenue');

    const schedule = await pool.query(`SELECT total_deferred_minor::text AS total, recognized_minor::text AS recognized FROM revenue_recognition_schedules WHERE invoice_id = $1`, [invoiceId]);
    assert.deepEqual(schedule.rows[0], { total: '10000', recognized: '5000' }, 'schedule untouched by goodwill note');

    // Replay with the same idempotency key and a fresh TOTP step returns the same note.
    // Anchor the "next step" to the step boundary +1s: Date.now() + 31_000 can jump
    // two steps when the test starts in the last second of a 30s TOTP step.
    const nextTotpStepMs = (Math.floor(Date.now() / 30_000) + 1) * 30_000 + 1_000;
    const replay = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey, 'x-mfa-step-up': totpAt(secret.bytes, nextTotpStepMs) },
      body: JSON.stringify(body),
    });
    const replayBody = await replay.json() as { creditNote?: { id: string } };
    assert.equal(replay.status, 201);
    assert.equal(replayBody.creditNote?.id, firstBody.creditNote?.id, 'idempotent replay returns the original credit note');

    const notes = await pool.query(`SELECT count(*)::text AS count FROM credit_notes WHERE invoice_id = $1`, [invoiceId]);
    assert.equal(notes.rows[0]?.count, '1');
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    if (previousKey === undefined) delete process.env['MFA_SECRET_ENCRYPTION_KEY'];
    else process.env['MFA_SECRET_ENCRYPTION_KEY'] = previousKey;
    await cleanup(orgId, adminUserId).catch(() => undefined);
  }
});
