-- At-rest encryption columns for reusable Paystack credentials.
-- New rows store a SHA-256 lookup hash in payment_methods.provider_method_ref
-- and the AES-256-GCM envelope in provider_method_ref_enc; the existing unique
-- constraint on provider_method_ref remains the idempotent lookup key.
ALTER TABLE "payment_methods" ADD COLUMN IF NOT EXISTS "provider_method_ref_enc" text;

-- Recurring subscription email tokens move out of the plaintext packed
-- `subscription_code|email_token` value into an encrypted column plus a
-- non-reversible lookup hash. Existing rows are migrated by
-- scripts/backfill-at-rest-encryption.ts and remain dual-readable until then.
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "paystack_email_token_enc" text;
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "paystack_email_token_hash" text;
CREATE INDEX IF NOT EXISTS "idx_subscriptions_paystack_email_token_hash"
  ON "subscriptions" ("paystack_email_token_hash")
  WHERE "paystack_email_token_hash" IS NOT NULL;
