-- A provider object (refund or dispute) can produce several events. Keep the
-- event and object identities separate so recovery totals count one partial
-- dispute once while still summing distinct disputes on the same payment.
ALTER TABLE public.billing_adjustments
  ADD COLUMN IF NOT EXISTS provider_object_id text;

CREATE INDEX IF NOT EXISTS idx_billing_adjustments_org_provider_object
  ON public.billing_adjustments (organization_id, provider_object_id);
