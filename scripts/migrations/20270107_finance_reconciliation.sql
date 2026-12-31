-- Two-person finance workflow for provider-outcome-unknown refund reservations.
-- One pending request per adjustment; approval can confirm a provider refund
-- (using its provider object id) or release a reservation when the provider
-- confirms no refund was made. A requester cannot approve their own request.
CREATE TABLE IF NOT EXISTS public.finance_resolution_requests (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  billing_adjustment_id text NOT NULL REFERENCES public.billing_adjustments(id) ON DELETE CASCADE,
  action text NOT NULL CHECK (action IN ('confirm_refund', 'release_reservation')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  amount_minor bigint NOT NULL,
  currency text NOT NULL DEFAULT 'USD',
  provider_object_id text,
  evidence_ref text NOT NULL,
  request_reason text NOT NULL,
  decision_note text,
  requested_by_user_id text REFERENCES public.users(id) ON DELETE SET NULL,
  requested_by_label text NOT NULL,
  requested_at timestamp NOT NULL DEFAULT now(),
  decided_by_user_id text REFERENCES public.users(id) ON DELETE SET NULL,
  decided_by_label text,
  decided_at timestamp,
  idempotency_key text NOT NULL,
  CONSTRAINT finance_resolution_confirm_requires_object CHECK (
    action <> 'confirm_refund' OR (provider_object_id IS NOT NULL AND length(trim(provider_object_id)) > 0)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_finance_resolution_org_idempotency
  ON public.finance_resolution_requests (organization_id, idempotency_key);
CREATE UNIQUE INDEX IF NOT EXISTS uq_finance_resolution_pending_adjustment
  ON public.finance_resolution_requests (billing_adjustment_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_finance_resolution_status
  ON public.finance_resolution_requests (status, requested_at);
