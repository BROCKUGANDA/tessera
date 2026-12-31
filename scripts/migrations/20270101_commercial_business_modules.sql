-- Commercial business modules: add-on catalog, partner referral codes, and
-- structured checkout settlement metadata. Forward-only and idempotent.

CREATE TABLE IF NOT EXISTS public.add_ons (
  key text PRIMARY KEY,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  monthly_price_usd integer NOT NULL CHECK (monthly_price_usd >= 0),
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamp NOT NULL DEFAULT now()
);

INSERT INTO public.add_ons (key, name, description, monthly_price_usd, active, sort_order) VALUES
  ('a2a_relay', 'Dedicated A2A Relay Pack', 'Higher federated overlap query quotas and priority remote-agent verification.', 180, true, 1),
  ('audit_archive_7y', '7-Year Extended Audit Archive', 'Long-term immutable SHA-256 ledger retention and scheduled CSV/JSON exports.', 240, true, 2),
  ('concierge_onboarding', 'Priority Concierge Onboarding', 'Assisted CSV/CRM migration, SSO metadata pairing, and governance review.', 350, true, 3)
ON CONFLICT (key) DO NOTHING;

ALTER TABLE public.partner_accounts ADD COLUMN IF NOT EXISTS referral_code text;
UPDATE public.partner_accounts
SET referral_code = 'PARTNER-' || upper(substr(md5(id), 1, 8))
WHERE referral_code IS NULL;
ALTER TABLE public.partner_accounts ALTER COLUMN referral_code SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_partner_accounts_referral_code
  ON public.partner_accounts (referral_code);

ALTER TABLE public.paystack_transactions
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
