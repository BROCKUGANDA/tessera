-- Operator resolution of an ambiguous automatic top-up charge. Confirming a
-- successful provider charge grants the purchased credits atomically; confirming
-- a failure makes the attempt terminal without granting credits. Resolution
-- metadata is preserved separately from the provider response.
ALTER TABLE public.credit_auto_topup_attempts
  ADD COLUMN IF NOT EXISTS resolved_by_user_id text REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS resolved_by_label text,
  ADD COLUMN IF NOT EXISTS resolved_at timestamp,
  ADD COLUMN IF NOT EXISTS evidence_ref text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS resolution_note text NOT NULL DEFAULT '';
