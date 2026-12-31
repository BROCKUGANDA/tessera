-- Credit-note allocation policy (matrix F14).
-- 'standard' (default): service portion settles unearned deferred first,
-- then earned revenue, exactly as since 20270118.
-- 'goodwill': ex-gratia credit where service continues unchanged; the
-- service portion posts to the refunds contra account and the recognition
-- schedule is left untouched. Tax allocation is identical under both.
ALTER TABLE public.credit_notes
  ADD COLUMN IF NOT EXISTS allocation_policy text NOT NULL DEFAULT 'standard';
ALTER TABLE public.credit_notes DROP CONSTRAINT IF EXISTS credit_notes_allocation_policy_check;
ALTER TABLE public.credit_notes
  ADD CONSTRAINT credit_notes_allocation_policy_check
  CHECK (allocation_policy IN ('standard', 'goodwill'));
