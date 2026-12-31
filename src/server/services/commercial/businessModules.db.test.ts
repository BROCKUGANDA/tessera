import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { bypassScope, pool } from '../../../db/index.ts';
import { getAddonCatalog } from './catalog.ts';
import { recordPartnerReferral, resolvePartnerByCode } from './partners.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

test('add-on catalog reads active rows from the database', { skip: !dbTestsEnabled }, async () => {
  const addons = await bypassScope(() => getAddonCatalog());
  assert.ok(addons.length >= 1);
  assert.ok(addons.some((addon) => addon.key === 'a2a_relay'));
});

test('partner referral codes resolve and record one signup event per partner/organization', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgId = `org_test_bm_${suffix}`;
  const partnerId = `ptn_test_bm_${suffix}`;
  const referralCode = `TEST-${suffix.slice(0, 8).toUpperCase()}`;
  try {
    await pool.query(`INSERT INTO organizations (id, slug, name) VALUES ($1, $1, $2)`, [orgId, `Business module test ${suffix}`]);
    await pool.query(
      `INSERT INTO partner_accounts (id, name, type, status, referral_code, commission_percent, payout_terms)
       VALUES ($1, $2, 'referral', 'active', $3, 10, 'net30')`,
      [partnerId, `Test Partner ${suffix}`, referralCode],
    );

    const partner = await resolvePartnerByCode(referralCode.toLowerCase());
    assert.ok(partner);
    assert.equal(partner.id, partnerId);

    const first = await recordPartnerReferral({ partner, referredOrganizationId: orgId, code: referralCode });
    const second = await recordPartnerReferral({ partner, referredOrganizationId: orgId, code: referralCode });
    assert.ok(first);
    assert.equal(second?.id, first.id);

    const { rows } = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM referral_events WHERE partner_id = $1 AND referred_organization_id = $2 AND event_type = 'signup'`,
      [partnerId, orgId],
    );
    assert.equal(rows[0]?.count, '1');
  } finally {
    await pool.query(`DELETE FROM referral_events WHERE partner_id = $1 OR referred_organization_id = $2`, [partnerId, orgId]);
    await pool.query(`DELETE FROM partner_accounts WHERE id = $1`, [partnerId]);
    await pool.query(`DELETE FROM organizations WHERE id = $1`, [orgId]);
  }
});
