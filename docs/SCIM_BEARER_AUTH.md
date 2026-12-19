# SCIM Bearer Token Authentication

Tessera's SCIM 2.0 endpoint (`/api/scim/v2/*`) accepts two bearer token forms.

## 1. Tessera-issued opaque tokens
Created in the workspace console (hashed at rest in `scim_tokens`).
```
Authorization: Bearer scim_<token>
```

## 2. Signed JWT bearer tokens (FortiOS gen-token style)
For enterprise IdPs that mint their own tokens (FortiGate, WorkOS, Okta, Azure AD).

Configure in `.env`:
```
# HS256/384/512 (pre-shared key)
SCIM_JWT_SECRET=<preshared-key>
# or RS256/384/512 (certificate public key, PEM)
SCIM_JWT_PUBLIC_KEY="-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----"
# Tenant the JWT is trusted for
SCIM_JWT_TENANT_ID=org_...
```

Verification performed server-side:
1. Three-segment JWT structure.
2. `exp` claim not expired.
3. Signature:
   - `HS*` → HMAC with `SCIM_JWT_SECRET` (timing-safe compare).
   - `RS*` → `crypto.verify` against `SCIM_JWT_PUBLIC_KEY`.
4. Tenant binding: the token is only honored for `SCIM_JWT_TENANT_ID`,
   and only while an active (non-revoked) `scim_tokens` row exists for it.

## FortiGate example
```
execute gen-token cert FGT401E-II-SAN-all RS256 0
```
Copy the generated token to the SCIM client:
```
config user scim
    edit "Tessera-SCIM"
        set auth-method token
        set token-certificate "FGT401E-II-SAN-all"
    next
end
```

## WorkOS Directory Sync (alternative)
Set `WORKOS_API_KEY` + `WORKOS_CLIENT_ID`; the service in
`src/server/services/workos.ts` proxies directory users and verifies
`WorkOS-Signature` webhooks (HMAC-SHA256, 5-minute replay window).
