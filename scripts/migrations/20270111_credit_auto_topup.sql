-- Explicit-consent credit auto top-up: one mandate per organisation, with
-- configurable package, saved payment method, trigger threshold and monthly
-- attempt/spend limits. Attempts snapshot what was purchased. At most one
-- pending/unknown attempt may exist per organisation; a failed attempt consumes
-- the attempt allowance and is not retried automatically in the same period.
CREATE TABLE IF NOT EXISTS public.credit_auto_topup_mandates (
  organization_id text PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  package_id text NOT NULL REFERENCES public.credit_packages(id) ON DELETE RESTRICT,
  payment_method_id text NOT NULL REFERENCES public.payment_methods(id) ON DELETE RESTRICT,
  threshold_credits integer NOT NULL DEFAULT 0 CHECK (threshold_credits >= 0),
  monthly_max_charges integer NOT NULL DEFAULT 2 CHECK (monthly_max_charges BETWEEN 1 AND 20),
  monthly_max_spend_minor bigint NOT NULL CHECK (monthly_max_spend_minor > 0),
  currency text NOT NULL DEFAULT 'USD',
  contact_email text NOT NULL,
  consent_version text NOT NULL DEFAULT 'auto-topup-v1',
  consent_at timestamp,
  consent_by_user_id text REFERENCES public.users(id) ON DELETE SET NULL,
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.credit_auto_topup_attempts (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  reference text NOT NULL UNIQUE,
  package_id text NOT NULL,
  payment_method_id text,
  credits integer NOT NULL CHECK (credits > 0),
  expires_in_days integer,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed', 'unknown')),
  provider_response text NOT NULL DEFAULT '',
  period_label text NOT NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  completed_at timestamp
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_credit_auto_topup_open_attempt
  ON public.credit_auto_topup_attempts (organization_id)
  WHERE status IN ('pending', 'unknown');
CREATE INDEX IF NOT EXISTS idx_credit_auto_topup_attempts_org_created
  ON public.credit_auto_topup_attempts (organization_id, created_at);
