-- Release 2 commercial modules: add-ons, enterprise contracts, partners,
-- marketplace and lifecycle commerce. Forward-only and idempotent.

CREATE TABLE IF NOT EXISTS public.add_on_purchases (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  addon_key text NOT NULL,
  subscription_id text REFERENCES public.subscriptions(id) ON DELETE SET NULL,
  quantity integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active',
  provider_reference text,
  starts_at timestamp NOT NULL DEFAULT now(),
  ends_at timestamp,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.enterprise_contracts (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  contract_number text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'draft',
  start_at timestamp NOT NULL,
  end_at timestamp NOT NULL,
  billing_cycle text NOT NULL DEFAULT 'annual',
  currency text NOT NULL DEFAULT 'USD',
  custom_price_minor bigint NOT NULL DEFAULT 0,
  payment_terms_days integer NOT NULL DEFAULT 30,
  purchase_order_ref text NOT NULL DEFAULT '',
  document_url text NOT NULL DEFAULT '',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.purchase_orders (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  contract_id text REFERENCES public.enterprise_contracts(id) ON DELETE SET NULL,
  po_number text NOT NULL,
  amount_minor bigint NOT NULL,
  currency text NOT NULL DEFAULT 'USD',
  status text NOT NULL DEFAULT 'received',
  received_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.cost_centers (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  budget_minor bigint NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'USD',
  active boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS public.spending_approvals (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  cost_center_id text REFERENCES public.cost_centers(id) ON DELETE SET NULL,
  requested_by_user_id text REFERENCES public.users(id) ON DELETE SET NULL,
  amount_minor bigint NOT NULL,
  currency text NOT NULL DEFAULT 'USD',
  status text NOT NULL DEFAULT 'pending',
  approved_by_user_id text REFERENCES public.users(id) ON DELETE SET NULL,
  reason text NOT NULL DEFAULT '',
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.workspace_licenses (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  parent_organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  seats integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active',
  price_minor bigint NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'USD',
  starts_at timestamp NOT NULL DEFAULT now(),
  ends_at timestamp
);

CREATE TABLE IF NOT EXISTS public.white_label_licenses (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  brand_name text NOT NULL,
  custom_domain text NOT NULL DEFAULT '',
  logo_url text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending',
  annual_fee_minor bigint NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'USD',
  contract_id text REFERENCES public.enterprise_contracts(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS public.partner_accounts (
  id text PRIMARY KEY,
  organization_id text REFERENCES public.organizations(id) ON DELETE SET NULL,
  name text NOT NULL,
  type text NOT NULL DEFAULT 'referral',
  status text NOT NULL DEFAULT 'active',
  commission_percent integer NOT NULL DEFAULT 0,
  payout_terms text NOT NULL DEFAULT '',
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.referral_events (
  id text PRIMARY KEY,
  organization_id text REFERENCES public.organizations(id) ON DELETE SET NULL,
  partner_id text REFERENCES public.partner_accounts(id) ON DELETE SET NULL,
  referred_organization_id text REFERENCES public.organizations(id) ON DELETE SET NULL,
  event_type text NOT NULL,
  occurred_at timestamp NOT NULL DEFAULT now(),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS public.partner_commissions (
  id text PRIMARY KEY,
  partner_id text NOT NULL REFERENCES public.partner_accounts(id) ON DELETE CASCADE,
  organization_id text REFERENCES public.organizations(id) ON DELETE SET NULL,
  invoice_id text REFERENCES public.invoices(id) ON DELETE SET NULL,
  amount_minor bigint NOT NULL,
  currency text NOT NULL DEFAULT 'USD',
  status text NOT NULL DEFAULT 'accrued',
  accrued_at timestamp NOT NULL DEFAULT now(),
  approved_at timestamp,
  paid_at timestamp
);

CREATE TABLE IF NOT EXISTS public.partner_payouts (
  id text PRIMARY KEY,
  partner_id text NOT NULL REFERENCES public.partner_accounts(id) ON DELETE CASCADE,
  organization_id text REFERENCES public.organizations(id) ON DELETE SET NULL,
  amount_minor bigint NOT NULL,
  currency text NOT NULL DEFAULT 'USD',
  status text NOT NULL DEFAULT 'pending',
  reference text NOT NULL DEFAULT '',
  paid_at timestamp,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.marketplace_listings (
  id text PRIMARY KEY,
  provider_key text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  pricing_model text NOT NULL DEFAULT 'one_time',
  price_minor bigint NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'USD',
  status text NOT NULL DEFAULT 'pending',
  approved_by text,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.marketplace_purchases (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  listing_id text NOT NULL REFERENCES public.marketplace_listings(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'pending',
  provider_reference text,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.cancellation_events (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  reason_code text NOT NULL DEFAULT 'unspecified',
  reason_text text NOT NULL DEFAULT '',
  offered_alternative text NOT NULL DEFAULT '',
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.lifecycle_campaigns (
  id text PRIMARY KEY,
  name text NOT NULL,
  trigger text NOT NULL,
  active boolean NOT NULL DEFAULT false,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp NOT NULL DEFAULT now()
);
