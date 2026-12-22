-- Add finance adjustment ledger and persisted SLO health sampling.
CREATE TABLE IF NOT EXISTS public.billing_adjustments (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  reference text NOT NULL,
  kind text NOT NULL,
  status text NOT NULL,
  amount_minor bigint NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'USD',
  paystack_event_id text,
  reason text NOT NULL DEFAULT '',
  gateway_response text NOT NULL DEFAULT '',
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_billing_adjustments_org ON public.billing_adjustments (organization_id);
CREATE INDEX IF NOT EXISTS idx_billing_adjustments_ref ON public.billing_adjustments (reference);
CREATE INDEX IF NOT EXISTS idx_billing_adjustments_event ON public.billing_adjustments (paystack_event_id);

CREATE TABLE IF NOT EXISTS public.service_health_samples (
  id text PRIMARY KEY,
  sampled_at timestamp NOT NULL DEFAULT now(),
  healthy boolean NOT NULL,
  latency_ms integer NOT NULL,
  detail text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_service_health_sampled_at ON public.service_health_samples (sampled_at);
