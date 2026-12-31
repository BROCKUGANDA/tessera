-- Verified provider fee evidence for automatic credit top-up charges. NULL
-- means unknown, never zero. The fee is posted as a separate payment_fee journal.
ALTER TABLE public.credit_auto_topup_attempts
  ADD COLUMN IF NOT EXISTS provider_fee_minor bigint;
