-- Marketplace listings must say how a paid order is delivered. Manual is the
-- default; an entitlement listing grants one known plan-level feature. The
-- purchase records whether delivery happened and which entitlement was granted.
ALTER TABLE public.marketplace_listings
  ADD COLUMN IF NOT EXISTS fulfilment_mode text NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS fulfilment_feature_key text;

ALTER TABLE public.marketplace_purchases
  ADD COLUMN IF NOT EXISTS fulfilment_status text NOT NULL DEFAULT 'unfulfilled',
  ADD COLUMN IF NOT EXISTS fulfilled_at timestamp,
  ADD COLUMN IF NOT EXISTS entitlement_id text REFERENCES public.entitlements(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS fulfilment_reference text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'marketplace_listing_fulfilment_mode_check') THEN
    ALTER TABLE public.marketplace_listings ADD CONSTRAINT marketplace_listing_fulfilment_mode_check
      CHECK (fulfilment_mode IN ('manual', 'entitlement'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'marketplace_listing_fulfilment_key_check') THEN
    ALTER TABLE public.marketplace_listings ADD CONSTRAINT marketplace_listing_fulfilment_key_check
      CHECK (fulfilment_mode <> 'entitlement' OR (fulfilment_feature_key IS NOT NULL AND length(trim(fulfilment_feature_key)) > 0));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'marketplace_purchase_fulfilment_status_check') THEN
    ALTER TABLE public.marketplace_purchases ADD CONSTRAINT marketplace_purchase_fulfilment_status_check
      CHECK (fulfilment_status IN ('unfulfilled', 'fulfilled'));
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_marketplace_purchases_fulfilment
  ON public.marketplace_purchases (fulfilment_status, created_at);
