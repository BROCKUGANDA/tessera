-- An issued invoice's commercial terms are immutable, but a payment may set its
-- provider reference once (from NULL). Later changes to that reference remain
-- forbidden: correct a misapplied payment with a credit note and reconciliation.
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
$$;
