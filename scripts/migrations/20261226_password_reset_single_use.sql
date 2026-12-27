-- Password-reset tokens become single-use: every mint rotates the user's reset
-- token version, so only the newest outstanding link verifies, and every successful
-- reset rotates it again so the used link (and every older link) is burned.
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_reset_token_version integer NOT NULL DEFAULT 0;
