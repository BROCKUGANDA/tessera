-- Webhook signing-secret rotation grace: after rotate-secret swaps the endpoint's
-- signing secret, the previous secret stays honoured (dispatches sign with it)
-- for WEBHOOK_SECRET_ROTATION_GRACE_MS so receivers still verifying the old
-- secret are not broken while their configuration is in flight.
ALTER TABLE webhook_endpoints ADD COLUMN IF NOT EXISTS previous_signing_secret text;
ALTER TABLE webhook_endpoints ADD COLUMN IF NOT EXISTS secret_rotated_at timestamp;
