-- Corrections must be traceable to the authoritative provider event without
-- erasing the local idempotency key used by refund request reservations.
ALTER TABLE public.billing_adjustments
  ADD COLUMN IF NOT EXISTS provider_event_id text;

CREATE UNIQUE INDEX IF NOT EXISTS uq_billing_adjustments_org_provider_event
  ON public.billing_adjustments (organization_id, provider_event_id)
  WHERE provider_event_id IS NOT NULL;

-- A provider refund/dispute correction may be delivered more than once with
-- different transport attempts. Tie the issued credit note to its authoritative
-- source so retries cannot issue a second correction. The service also caps the
-- cumulative issued credit notes at the invoice's paid total.
ALTER TABLE public.credit_notes
  ADD COLUMN IF NOT EXISTS source_ref text;

CREATE UNIQUE INDEX IF NOT EXISTS uq_credit_notes_org_source_ref
  ON public.credit_notes (organization_id, source_ref)
  WHERE source_ref IS NOT NULL;
