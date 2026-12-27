-- users.email must be unique: SCIM re-provisioning and sign-up collisions must
-- never create duplicate rows that make findUserByEmail ambiguous (shadow
-- accounts / sign-in ambiguity). Existing deployments may carry duplicates from
-- before the constraint existed; the index fails closed on them instead of
-- silently allowing more.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique ON users (lower(email));
