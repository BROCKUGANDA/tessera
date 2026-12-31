-- Marketplace connector fulfilment (matrix U6): listings may deliver via a
-- registered connector adapter instead of manual delivery or a plan-feature
-- grant. Purchases track delivery attempts and the last adapter error so
-- failed deliveries stay visible and retryable.
ALTER TABLE public.marketplace_listings ADD COLUMN IF NOT EXISTS fulfilment_adapter_key text;
ALTER TABLE public.marketplace_purchases ADD COLUMN IF NOT EXISTS fulfilment_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE public.marketplace_purchases ADD COLUMN IF NOT EXISTS fulfilment_last_error text;
ALTER TABLE public.marketplace_purchases DROP CONSTRAINT IF EXISTS marketplace_purchases_attempts_nonnegative;
ALTER TABLE public.marketplace_purchases
  ADD CONSTRAINT marketplace_purchases_attempts_nonnegative CHECK (fulfilment_attempts >= 0);
-- Extend the fulfilment-mode check from 20270109 to allow connector listings.
ALTER TABLE public.marketplace_listings DROP CONSTRAINT IF EXISTS marketplace_listing_fulfilment_mode_check;
ALTER TABLE public.marketplace_listings
  ADD CONSTRAINT marketplace_listing_fulfilment_mode_check
  CHECK (fulfilment_mode IN ('manual', 'entitlement', 'connector'));
