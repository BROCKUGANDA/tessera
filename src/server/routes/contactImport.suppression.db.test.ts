import 'dotenv/config';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import test from 'node:test';
import express from 'express';
import { pool } from '../../db/index.ts';
import { tenantScope } from '../../db/tenant.ts';
import { CONTACT_IMPORT_AUTHORITY_ATTESTATION_VERSION } from '../services/contactImport.ts';
import { createEnterpriseRouter } from './enterprise.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

async function cleanup(orgId: string, userId: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
    await client.query('DELETE FROM users WHERE id = $1', [userId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

test('contact import suppresses blocked emails/companies and suppression-rule counterparties (CR-010)', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_impsupp_${suffix}`;
  const userId = `usr_test_impsupp_${suffix}`;
  const rulePersonId = `per_test_impsupp_rule_${suffix}`;
  const expiredPersonId = `per_test_impsupp_expired_${suffix}`;
  let server: Server | null = null;
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name, plan_tier) VALUES ($1, $1, 'Import suppression test', 'pro')`, [orgId]);
    await pool.query(`INSERT INTO users (id, uid, email, display_name) VALUES ($1, $1, $2, 'Import Admin')`, [userId, `impsupp-${suffix}@example.test`]);
    await pool.query(
      `INSERT INTO organization_members (id, organization_id, user_id, role_key, status) VALUES ($1, $2, $3, 'org_admin', 'active')`,
      [`mem_test_impsupp_${suffix}`, orgId, userId],
    );
    await pool.query(
      `INSERT INTO entitlements (id, organization_id, feature_key, enabled) VALUES ($1, $2, 'csvVcardImport', true)`,
      [`ent_test_impsupp_${suffix}`, orgId],
    );
    // Team plan carries csvVcardImport in the seeded catalog; the entitlement
    // row above additionally covers orgs whose resolver reads overrides.
    await pool.query(
      `INSERT INTO subscriptions (id, organization_id, plan_key, plan_name, billing_cycle, status, monthly_price_usd, currency, seat_limit, seats_used, is_demo)
       VALUES ($1, $2, 'team', 'Team', 'monthly', 'active', 490, 'USD', 15, 1, false)`,
      [`sub_test_impsupp_${suffix}`, orgId],
    );
    await pool.query(
      `INSERT INTO people (id, organization_id, full_name, anonymized_descriptor, title, industry, region, email, owner_user_id)
       VALUES ($1, $2, 'Rule Person', 'Partner (test fixture)', 'Partner', 'Tech', 'Global', 'ruleperson@x.test', $3)`,
      [rulePersonId, orgId, userId],
    );
    await pool.query(
      `INSERT INTO suppression_rules (id, organization_id, subject_key, counterparty_key, rule_reason, active, expires_at)
       VALUES ($1, $2, $3, $4, 'user_block', true, NULL),
              ($5, $2, $3, $6, 'user_block', true, now() - interval '1 day')`,
      [`sup_test_impsupp_${suffix}`, orgId, userId, rulePersonId, `sup_test_impsupp_exp_${suffix}`, expiredPersonId],
    );
    await pool.query(
      `INSERT INTO blocks (id, organization_id, user_id, target_type, target_value)
       VALUES ($1, $2, $3, 'email', 'blocked@x.test'), ($4, $2, $3, 'company', 'BlockedCo')`,
      [`blk_test_impsupp_email_${suffix}`, orgId, userId, `blk_test_impsupp_co_${suffix}`],
    );

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as unknown as { actor: unknown }).actor = {
        organizationId: orgId,
        userId,
        displayName: 'Import Admin',
        email: `impsupp-${suffix}@example.test`,
        role: 'org_admin',
        platformRole: 'user',
        isSandbox: false,
      };
      next();
    });
    app.use(tenantScope());
    app.use('/api/v1', createEnterpriseRouter());
    server = await new Promise<Server>((resolve) => {
      const httpServer = app.listen(0, '127.0.0.1');
      httpServer.once('listening', () => resolve(httpServer));
    });
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/api/v1/imports/contacts`;
    const content = [
      'Full Name,Email,Title,Company,Industry,Region',
      'New Person,new@x.test,PM,GoodCo,Tech,Global',
      'Rule Person,ruleperson@x.test,PM,GoodCo,Tech,Global',
      'Blocked Email,blocked@x.test,PM,GoodCo,Tech,Global',
      'Company Person,company@x.test,PM,blockedco,Tech,Global',
      'Expired Rule,expired@x.test,PM,GoodCo,Tech,Global',
    ].join('\n');
    const attestation = { accepted: true, version: CONTACT_IMPORT_AUTHORITY_ATTESTATION_VERSION };

    const dryRun = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ format: 'csv', content, dryRun: true, authorityAttestation: attestation }),
    });
    const dryBody = await dryRun.json() as { suppressed?: number; readyToImport?: number; duplicates?: number };
    assert.equal(dryRun.status, 200);
    assert.equal(dryBody.suppressed, 3, 'rule counterparty + blocked email + blocked company are suppressed in dry-run too');
    assert.equal(dryBody.readyToImport, 2, 'new contact and expired-rule contact remain importable');
    assert.equal(dryBody.duplicates, 0);

    const created = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ format: 'csv', content, dryRun: false, authorityAttestation: attestation }),
    });
    const createdBody = await created.json() as { imported?: number; suppressed?: number };
    assert.equal(created.status, 201);
    assert.equal(createdBody.imported, 2);
    assert.equal(createdBody.suppressed, 3);
    const persisted = await pool.query(`SELECT email FROM people WHERE organization_id = $1 AND email IS NOT NULL ORDER BY email`, [orgId]);
    assert.deepEqual(persisted.rows.map((r) => r.email), ['expired@x.test', 'new@x.test', 'ruleperson@x.test'], 'only the pre-existing rule person plus the two allowed imports exist');
    const audit = await pool.query(`SELECT summary FROM audit_events WHERE organization_id = $1 AND action = 'contacts.imported' ORDER BY created_at DESC LIMIT 1`, [orgId]);
    assert.match(String(audit.rows[0]?.summary ?? ''), /suppressed 3/);
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await cleanup(orgId, userId);
  }
});
