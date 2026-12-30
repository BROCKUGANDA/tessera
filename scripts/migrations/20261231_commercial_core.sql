-- Commercial operating system core: catalog, subscription lifecycle, usage,
-- credits, invoices, tax, dunning, entitlements and financial ledger.
-- Forward-only and idempotent.

CREATE TABLE IF NOT EXISTS public.plans (
  key text PRIMARY KEY,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  is_public boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.plan_versions (
  id text PRIMARY KEY,
  plan_key text NOT NULL REFERENCES public.plans(key) ON DELETE CASCADE,
  version integer NOT NULL,
  monthly_price_usd integer,
  annual_discount_percent integer NOT NULL DEFAULT 20,
  included_seats integer NOT NULL DEFAULT 1,
  extra_seat_monthly_usd integer NOT NULL DEFAULT 0,
  max_extra_seats integer NOT NULL DEFAULT 0,
  trial_days integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  effective_from timestamp NOT NULL DEFAULT now(),
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_plan_versions_plan_version ON public.plan_versions (plan_key, version);

CREATE TABLE IF NOT EXISTS public.plan_features (
  plan_version_id text NOT NULL REFERENCES public.plan_versions(id) ON DELETE CASCADE,
  feature_key text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  limit_value bigint,
  unit text NOT NULL DEFAULT '',
  PRIMARY KEY (plan_version_id, feature_key)
);

CREATE TABLE IF NOT EXISTS public.usage_meters (
  feature_key text PRIMARY KEY,
  unit text NOT NULL DEFAULT 'units',
  credit_cost integer NOT NULL DEFAULT 0,
  overage_price_minor bigint NOT NULL DEFAULT 0,
  allow_overage boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS public.credit_packages (
  id text PRIMARY KEY,
  name text NOT NULL,
  credits integer NOT NULL,
  price_minor bigint NOT NULL,
  currency text NOT NULL DEFAULT 'USD',
  active boolean NOT NULL DEFAULT true,
  expires_in_days integer,
  sort_order integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.tax_configurations (
  id text PRIMARY KEY,
  country_code text NOT NULL,
  region text NOT NULL DEFAULT '',
  tax_name text NOT NULL,
  rate_percent numeric(8,4) NOT NULL DEFAULT 0,
  inclusive boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  effective_from timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.currency_rates (
  currency text PRIMARY KEY,
  rate_from_usd numeric(18,8) NOT NULL,
  minor_factor integer NOT NULL DEFAULT 100,
  provider_supported boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.pricing_rules (
  id text PRIMARY KEY,
  scope text NOT NULL,
  rule_key text NOT NULL,
  value jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT true,
  effective_from timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);

ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS plan_version_id text REFERENCES public.plan_versions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'paystack',
  ADD COLUMN IF NOT EXISTS provider_subscription_id text,
  ADD COLUMN IF NOT EXISTS provider_customer_id text,
  ADD COLUMN IF NOT EXISTS current_period_start timestamp,
  ADD COLUMN IF NOT EXISTS cancel_at timestamp,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamp,
  ADD COLUMN IF NOT EXISTS paused_at timestamp,
  ADD COLUMN IF NOT EXISTS payment_method_id text,
  ADD COLUMN IF NOT EXISTS tax_config_id text,
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.subscriptions ALTER COLUMN renews_at DROP NOT NULL;
CREATE INDEX IF NOT EXISTS idx_subscriptions_plan_version ON public.subscriptions (plan_version_id);

ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS subtotal_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS discount_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tax_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS amount_paid_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS amount_due_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS due_at timestamp,
  ADD COLUMN IF NOT EXISTS paid_at timestamp,
  ADD COLUMN IF NOT EXISTS updated_at timestamp NOT NULL DEFAULT now();

ALTER TABLE public.paystack_transactions
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS provider_event_id text,
  ADD COLUMN IF NOT EXISTS refunded_minor bigint NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX IF NOT EXISTS uq_paystack_transactions_idempotency ON public.paystack_transactions (idempotency_key);

ALTER TABLE public.webhook_events
  ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'paystack',
  ADD COLUMN IF NOT EXISTS provider_event_id text,
  ADD COLUMN IF NOT EXISTS payload_hash text,
  ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS processed_at timestamp;
CREATE UNIQUE INDEX IF NOT EXISTS uq_webhook_events_provider_event ON public.webhook_events (provider, provider_event_id) WHERE provider_event_id IS NOT NULL;

ALTER TABLE public.promo_codes
  ADD COLUMN IF NOT EXISTS applies_to_plan_keys jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS duration_months integer,
  ADD COLUMN IF NOT EXISTS max_redemptions_per_org integer NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS public.subscription_items (
  id text PRIMARY KEY,
  subscription_id text NOT NULL REFERENCES public.subscriptions(id) ON DELETE CASCADE,
  kind text NOT NULL,
  ref_key text NOT NULL DEFAULT '',
  quantity integer NOT NULL DEFAULT 1,
  unit_amount_minor bigint NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'USD',
  proration boolean NOT NULL DEFAULT false,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_subscription_items_sub ON public.subscription_items (subscription_id);

CREATE TABLE IF NOT EXISTS public.usage_events (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  subscription_id text REFERENCES public.subscriptions(id) ON DELETE SET NULL,
  feature_key text NOT NULL,
  quantity numeric(18,4) NOT NULL,
  unit text NOT NULL DEFAULT 'units',
  status text NOT NULL DEFAULT 'reserved',
  idempotency_key text NOT NULL UNIQUE,
  execution_id text,
  billable boolean NOT NULL DEFAULT false,
  allowance_consumed numeric(18,4) NOT NULL DEFAULT 0,
  credit_consumed integer NOT NULL DEFAULT 0,
  cost_usd numeric(12,6) NOT NULL DEFAULT 0,
  occurred_at timestamp NOT NULL DEFAULT now(),
  committed_at timestamp,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_usage_events_org_feature ON public.usage_events (organization_id, feature_key, occurred_at);
CREATE INDEX IF NOT EXISTS idx_usage_events_status ON public.usage_events (status);

CREATE TABLE IF NOT EXISTS public.credit_wallets (
  organization_id text PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  purchased_balance integer NOT NULL DEFAULT 0,
  promotional_balance integer NOT NULL DEFAULT 0,
  granted_balance integer NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'USD',
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.credit_transactions (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  wallet_id text NOT NULL,
  kind text NOT NULL,
  category text NOT NULL,
  amount integer NOT NULL,
  balance_after integer NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  reference_type text NOT NULL DEFAULT '',
  reference_id text NOT NULL DEFAULT '',
  expires_at timestamp,
  reason text NOT NULL DEFAULT '',
  created_by text,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_credit_transactions_org_created ON public.credit_transactions (organization_id, created_at);

CREATE TABLE IF NOT EXISTS public.credit_allocations (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id text REFERENCES public.users(id) ON DELETE SET NULL,
  team_id text REFERENCES public.teams(id) ON DELETE SET NULL,
  amount integer NOT NULL,
  expires_at timestamp,
  created_by text,
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT credit_allocations_single_target CHECK ((user_id IS NOT NULL)::int + (team_id IS NOT NULL)::int = 1)
);

CREATE TABLE IF NOT EXISTS public.payment_methods (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'paystack',
  provider_method_ref text NOT NULL UNIQUE,
  brand text NOT NULL DEFAULT '',
  last4 text NOT NULL DEFAULT '',
  exp_month integer,
  exp_year integer,
  is_default boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active',
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payment_methods_org ON public.payment_methods (organization_id);

CREATE TABLE IF NOT EXISTS public.dunning_attempts (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  subscription_id text NOT NULL REFERENCES public.subscriptions(id) ON DELETE CASCADE,
  invoice_id text REFERENCES public.invoices(id) ON DELETE SET NULL,
  attempt_no integer NOT NULL,
  scheduled_at timestamp NOT NULL,
  executed_at timestamp,
  status text NOT NULL DEFAULT 'scheduled',
  provider_reference text,
  error text,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_dunning_attempts_due ON public.dunning_attempts (status, scheduled_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_dunning_attempt_invoice_no ON public.dunning_attempts (invoice_id, attempt_no);

CREATE TABLE IF NOT EXISTS public.credit_notes (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  invoice_id text NOT NULL REFERENCES public.invoices(id) ON DELETE RESTRICT,
  number text NOT NULL UNIQUE,
  amount_minor bigint NOT NULL,
  currency text NOT NULL DEFAULT 'USD',
  reason text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'issued',
  issued_at timestamp NOT NULL DEFAULT now(),
  created_by text
);

CREATE TABLE IF NOT EXISTS public.financial_ledger_entries (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  occurred_at timestamp NOT NULL DEFAULT now(),
  account text NOT NULL,
  debit_minor bigint NOT NULL DEFAULT 0,
  credit_minor bigint NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'USD',
  reference_type text NOT NULL,
  reference_id text NOT NULL,
  description text NOT NULL DEFAULT '',
  idempotency_key text NOT NULL UNIQUE,
  reversal_of text,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_financial_ledger_org_created ON public.financial_ledger_entries (organization_id, created_at);

CREATE TABLE IF NOT EXISTS public.entitlements (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  feature_key text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  limit_value bigint,
  source text NOT NULL DEFAULT 'admin',
  effective_from timestamp NOT NULL DEFAULT now(),
  effective_to timestamp,
  created_by text,
  reason text NOT NULL DEFAULT '',
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_entitlements_org_feature ON public.entitlements (organization_id, feature_key);

CREATE TABLE IF NOT EXISTS public.acquisition_costs (
  id text PRIMARY KEY,
  organization_id text REFERENCES public.organizations(id) ON DELETE SET NULL,
  channel text NOT NULL,
  campaign text NOT NULL DEFAULT '',
  amount_minor bigint NOT NULL,
  currency text NOT NULL DEFAULT 'USD',
  period_start timestamp NOT NULL,
  period_end timestamp NOT NULL,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.invoice_items (
  id text PRIMARY KEY,
  invoice_id text NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  description text NOT NULL,
  kind text NOT NULL DEFAULT 'plan',
  quantity numeric(12,4) NOT NULL DEFAULT 1,
  unit_amount_minor bigint NOT NULL DEFAULT 0,
  amount_minor bigint NOT NULL DEFAULT 0,
  tax_rate_percent numeric(8,4) NOT NULL DEFAULT 0,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON public.invoice_items (invoice_id);

CREATE TABLE IF NOT EXISTS public.promotion_redemptions (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  promo_code text NOT NULL,
  subscription_id text REFERENCES public.subscriptions(id) ON DELETE SET NULL,
  amount_minor bigint NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'USD',
  redeemed_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_promotion_redemptions_org ON public.promotion_redemptions (organization_id, promo_code);

CREATE TABLE IF NOT EXISTS public.customer_health_scores (
  organization_id text PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  score integer NOT NULL DEFAULT 0,
  band text NOT NULL DEFAULT 'unknown',
  factors jsonb NOT NULL DEFAULT '{}'::jsonb,
  computed_at timestamp NOT NULL DEFAULT now()
);

-- Existing trial rows become the canonical trialing state.
UPDATE public.subscriptions SET status = 'trialing' WHERE status = 'trial';
