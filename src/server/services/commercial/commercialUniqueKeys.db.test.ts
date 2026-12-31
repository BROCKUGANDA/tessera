import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { pool } from '../../../db/index.ts';

const dbTestsEnabled = process.env['TESSERA_DB_TESTS'] === '1';

function isUniqueViolation(err: unknown, constraint: string): boolean {
  const e = err as { code?: string; constraint?: string };
  return e?.code === '23505' && e.constraint === constraint;
}

test('commercial business keys are unique at the database boundary', { skip: !dbTestsEnabled }, async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const orgA = `org_test_uniq_a_${suffix}`;
  const orgB = `org_test_uniq_b_${suffix}`;
  const partnerIds = [`ptn_test_uniq_a_${suffix}`, `ptn_test_uniq_b_${suffix}`];
  const poNumber = `PO-UNIQ-${suffix}`;
  const domain = `unique-${suffix}.example.test`;
  try {
    await pool.query(
      `INSERT INTO organizations (id, slug, name) VALUES ($1, $1, 'Unique key test A'), ($2, $2, 'Unique key test B')`,
      [orgA, orgB],
    );

    await pool.query(
      `INSERT INTO purchase_orders (id, organization_id, po_number, amount_minor, currency) VALUES ($1, $2, $3, 1000, 'USD')`,
      [`po_test_uniq_a_${suffix}`, orgA, poNumber],
    );
    await assert.rejects(
      () => pool.query(
        `INSERT INTO purchase_orders (id, organization_id, po_number, amount_minor, currency) VALUES ($1, $2, $3, 1000, 'USD')`,
        [`po_test_uniq_dup_${suffix}`, orgA, `  ${poNumber.toLowerCase()}  `],
      ),
      (err: unknown) => isUniqueViolation(err, 'uq_purchase_orders_org_po_number_norm'),
      'the same PO number cannot be stored twice for one organisation, regardless of case or whitespace',
    );
    await pool.query(
      `INSERT INTO purchase_orders (id, organization_id, po_number, amount_minor, currency) VALUES ($1, $2, $3, 1000, 'USD')`,
      [`po_test_uniq_b_${suffix}`, orgB, poNumber],
    );

    await pool.query(
      `INSERT INTO white_label_licenses (id, organization_id, brand_name, custom_domain) VALUES
       ($1, $2, 'Brand A', $3), ($4, $2, 'Brand A blank 1', ''), ($5, $2, 'Brand A blank 2', '   ')`,
      [`wl_test_uniq_a_${suffix}`, orgA, domain, `wl_test_uniq_blank1_${suffix}`, `wl_test_uniq_blank2_${suffix}`],
    );
    await assert.rejects(
      () => pool.query(
        `INSERT INTO white_label_licenses (id, organization_id, brand_name, custom_domain) VALUES ($1, $2, 'Brand B', $3)`,
        [`wl_test_uniq_dup_${suffix}`, orgB, ` ${domain.toUpperCase()} `],
      ),
      (err: unknown) => isUniqueViolation(err, 'uq_white_label_custom_domain_norm'),
      'a custom domain cannot be claimed by two white-label licences',
    );

    await pool.query(
      `INSERT INTO partner_accounts (id, name, type, status, referral_code, commission_percent) VALUES
       ($1, 'Partner A', 'referral', 'active', $3, 5), ($2, 'Partner B', 'referral', 'active', $4, 5)`,
      [partnerIds[0], partnerIds[1], `UNIQ-CODE-${suffix}`, `OTHER-CODE-${suffix}`],
    );
    await assert.rejects(
      () => pool.query(
        `INSERT INTO partner_accounts (id, name, type, status, referral_code, commission_percent) VALUES ($1, 'Partner duplicate', 'referral', 'active', $2, 5)`,
        [`ptn_test_uniq_dup_${suffix}`, `  uniq-code-${suffix}  `],
      ),
      (err: unknown) => isUniqueViolation(err, 'uq_partner_referral_code_norm'),
      'referral codes cannot collide case-insensitively',
    );
  } finally {
    await pool.query(`DELETE FROM purchase_orders WHERE organization_id = ANY($1::text[])`, [[orgA, orgB]]).catch(() => undefined);
    await pool.query(`DELETE FROM white_label_licenses WHERE organization_id = ANY($1::text[])`, [[orgA, orgB]]).catch(() => undefined);
    await pool.query(`DELETE FROM partner_accounts WHERE id = ANY($1::text[])`, [partnerIds]).catch(() => undefined);
    await pool.query(`DELETE FROM organizations WHERE id = ANY($1::text[])`, [[orgA, orgB]]).catch(() => undefined);
  }
});
