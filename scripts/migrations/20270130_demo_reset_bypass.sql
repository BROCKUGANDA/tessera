-- 20270130_demo_reset_bypass.sql
-- Sandbox/demo reset hard-deletes the synthetic demo tenant. Its seeded
-- invoices, ledger, credit and usage rows are protected by the commercial
-- immutability triggers, which made POST /api/sandbox/reset fail with
-- "issued invoices cannot be deleted ...".
--
-- This adds a NARROW, double-gated bypass used only by the demo reset:
--   1. the reset transaction sets the local GUC app.demo_reset = 'on'; and
--   2. the executing role is a member of the dedicated NOLOGIN demo_reset role.
-- The migration/owner role that runs this file is granted membership; the
-- least-privilege production runtime role (tessera_app) is NOT, and the sandbox
-- is disabled in production anyway. Real financial records stay immutable.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'demo_reset') THEN
    CREATE ROLE demo_reset NOLOGIN;
  END IF;
END $$;

DO $$
BEGIN
  EXECUTE format('GRANT demo_reset TO %I', current_user);
END $$;

CREATE OR REPLACE FUNCTION public.demo_reset_allowed()
RETURNS boolean
LANGUAGE sql
STABLE
AS $function$
  SELECT current_setting('app.demo_reset', true) = 'on'
         AND pg_has_role(current_user::text, 'demo_reset'::text, 'MEMBER'::text);
$function$;

-- Shared guard for credit_transactions, financial_ledger_entries and credit_notes.
CREATE OR REPLACE FUNCTION public.prevent_commercial_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' AND public.demo_reset_allowed() THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'immutable commercial record: % on % is not permitted', TG_OP, TG_TABLE_NAME;
END;
$function$;

-- Invoices: preserve the full issued-field immutability for UPDATE; allow the
-- role-gated demo reset to DELETE seeded demo invoices.
CREATE OR REPLACE FUNCTION public.guard_issued_invoice_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' AND public.demo_reset_allowed() THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'issued invoices cannot be deleted; void or credit-note them';
  END IF;
  IF OLD.status <> 'draft' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
       OR NEW.invoice_number IS DISTINCT FROM OLD.invoice_number
       OR NEW.amount_usd IS DISTINCT FROM OLD.amount_usd
       OR NEW.currency IS DISTINCT FROM OLD.currency
       OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
       OR NEW.plan_name IS DISTINCT FROM OLD.plan_name
       OR NEW.billing_cycle IS DISTINCT FROM OLD.billing_cycle
       OR (OLD.paystack_reference IS NOT NULL AND NEW.paystack_reference IS DISTINCT FROM OLD.paystack_reference)
       OR NEW.period_label IS DISTINCT FROM OLD.period_label
       OR NEW.subtotal_minor IS DISTINCT FROM OLD.subtotal_minor
       OR NEW.discount_minor IS DISTINCT FROM OLD.discount_minor
       OR NEW.tax_minor IS DISTINCT FROM OLD.tax_minor
       OR NEW.issued_at IS DISTINCT FROM OLD.issued_at
       OR NEW.is_demo IS DISTINCT FROM OLD.is_demo THEN
      RAISE EXCEPTION 'issued invoice financial fields are immutable; issue a credit note or replacement';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

-- Usage events: preserve append-only / reserved-field immutability; allow the
-- role-gated demo reset to remove seeded demo usage events.
CREATE OR REPLACE FUNCTION public.guard_usage_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' AND public.demo_reset_allowed() THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'usage events are append-only';
  END IF;
  IF OLD.status <> 'reserved' THEN
    RAISE EXCEPTION 'committed or released usage events are immutable';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.subscription_id IS DISTINCT FROM OLD.subscription_id
     OR NEW.feature_key IS DISTINCT FROM OLD.feature_key
     OR NEW.quantity IS DISTINCT FROM OLD.quantity
     OR NEW.unit IS DISTINCT FROM OLD.unit
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.execution_id IS DISTINCT FROM OLD.execution_id
     OR NEW.billable IS DISTINCT FROM OLD.billable
     OR NEW.allowance_consumed IS DISTINCT FROM OLD.allowance_consumed
     OR NEW.credit_consumed IS DISTINCT FROM OLD.credit_consumed
     OR NEW.cost_usd IS DISTINCT FROM OLD.cost_usd
     OR NEW.occurred_at IS DISTINCT FROM OLD.occurred_at
     OR NEW.metadata IS DISTINCT FROM OLD.metadata THEN
    RAISE EXCEPTION 'reserved usage event fields are immutable; only status and committed_at may change';
  END IF;
  IF NEW.status NOT IN ('reserved', 'committed', 'released') THEN
    RAISE EXCEPTION 'invalid usage event status %', NEW.status;
  END IF;
  RETURN NEW;
END;
$function$;
