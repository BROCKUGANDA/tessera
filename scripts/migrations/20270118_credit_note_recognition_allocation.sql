-- Record how each credit note settles tax, deferred revenue, and earned
-- revenue. Legacy notes were posted wholly to refunds in the ledger, so their
-- full amount is represented as a revenue reversal for allocation-history purposes.
ALTER TABLE public.credit_notes
  ADD COLUMN IF NOT EXISTS tax_reversed_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS deferred_reversed_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS revenue_reversed_minor bigint NOT NULL DEFAULT 0;

ALTER TABLE public.credit_notes DISABLE TRIGGER trg_credit_notes_immutable;
UPDATE public.credit_notes
SET revenue_reversed_minor = amount_minor
WHERE tax_reversed_minor = 0
  AND deferred_reversed_minor = 0
  AND revenue_reversed_minor = 0;
ALTER TABLE public.credit_notes ENABLE TRIGGER trg_credit_notes_immutable;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'credit_notes_allocation_nonnegative_check') THEN
    ALTER TABLE public.credit_notes ADD CONSTRAINT credit_notes_allocation_nonnegative_check
      CHECK (tax_reversed_minor >= 0 AND deferred_reversed_minor >= 0 AND revenue_reversed_minor >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'credit_notes_allocation_sum_check') THEN
    ALTER TABLE public.credit_notes ADD CONSTRAINT credit_notes_allocation_sum_check
      CHECK (tax_reversed_minor + deferred_reversed_minor + revenue_reversed_minor = amount_minor);
  END IF;
END;
$$;
