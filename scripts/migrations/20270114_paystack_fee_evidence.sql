-- Verified Paystack fee evidence for subscription checkout settlements. NULL
-- means unknown, not zero. The fee is posted as a separate journal so existing
-- gross cash/revenue postings remain intact and net cash reflects the fee.
ALTER TABLE public.paystack_transactions
  ADD COLUMN IF NOT EXISTS provider_fee_minor bigint;
