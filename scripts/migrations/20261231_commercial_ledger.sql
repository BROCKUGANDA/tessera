-- Financial and usage immutability guards.
-- Corrections are made with credit notes, reversals and new usage events.

CREATE SEQUENCE IF NOT EXISTS public.invoice_number_seq;
CREATE SEQUENCE IF NOT EXISTS public.credit_note_number_seq;

CREATE OR REPLACE FUNCTION public.prevent_commercial_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'immutable commercial record: % on % is not permitted', TG_OP, TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS trg_credit_transactions_immutable ON public.credit_transactions;
CREATE TRIGGER trg_credit_transactions_immutable
BEFORE UPDATE OR DELETE ON public.credit_transactions
FOR EACH ROW EXECUTE FUNCTION public.prevent_commercial_mutation();

DROP TRIGGER IF EXISTS trg_financial_ledger_immutable ON public.financial_ledger_entries;
CREATE TRIGGER trg_financial_ledger_immutable
BEFORE UPDATE OR DELETE ON public.financial_ledger_entries
FOR EACH ROW EXECUTE FUNCTION public.prevent_commercial_mutation();

CREATE OR REPLACE FUNCTION public.guard_usage_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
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
$$;

DROP TRIGGER IF EXISTS trg_usage_events_immutable ON public.usage_events;
CREATE TRIGGER trg_usage_events_immutable
BEFORE UPDATE OR DELETE ON public.usage_events
FOR EACH ROW EXECUTE FUNCTION public.guard_usage_event_mutation();

CREATE OR REPLACE FUNCTION public.guard_issued_invoice_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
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
       OR NEW.paystack_reference IS DISTINCT FROM OLD.paystack_reference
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
$$;

DROP TRIGGER IF EXISTS trg_invoices_immutable ON public.invoices;
CREATE TRIGGER trg_invoices_immutable
BEFORE UPDATE OR DELETE ON public.invoices
FOR EACH ROW EXECUTE FUNCTION public.guard_issued_invoice_mutation();
