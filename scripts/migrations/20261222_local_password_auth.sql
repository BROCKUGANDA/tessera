-- First-party email/password authentication (replaces external identity providers).
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_salt text;

CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users (lower(email));
