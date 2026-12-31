-- Database-level uniqueness for commercial business keys that were previously
-- protected only by application-side checks. Duplicate live records are not
-- silently renamed: the migration aborts with a precise diagnostic so finance
-- or operations can resolve them deliberately.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.purchase_orders
    GROUP BY organization_id, lower(btrim(po_number))
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate purchase order numbers exist within an organisation (case/whitespace-insensitive). Resolve them before applying this migration.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.white_label_licenses
    WHERE btrim(custom_domain) <> ''
    GROUP BY lower(btrim(custom_domain))
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate white-label custom domains exist (case/whitespace-insensitive). Resolve them before applying this migration.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.partner_accounts
    GROUP BY lower(btrim(referral_code))
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate partner referral codes exist (case/whitespace-insensitive). Resolve them before applying this migration.';
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_purchase_orders_org_po_number_norm
  ON public.purchase_orders (organization_id, lower(btrim(po_number)));

CREATE UNIQUE INDEX IF NOT EXISTS uq_white_label_custom_domain_norm
  ON public.white_label_licenses (lower(btrim(custom_domain)))
  WHERE btrim(custom_domain) <> '';

CREATE UNIQUE INDEX IF NOT EXISTS uq_partner_referral_code_norm
  ON public.partner_accounts (lower(btrim(referral_code)));
