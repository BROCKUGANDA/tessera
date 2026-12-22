# Authentication & RBAC

Tessera uses first-party email/password authentication. No external identity provider is required.

## Flows

- **Sign up:** `POST /api/public/auth/sign-up` with `{ fullName, email, password, accountType?, ref? }`
  - `accountType: 'organization'` (default) → provisions a team workspace and assigns `org_admin` (lands on `/org/overview`).
  - `accountType: 'individual'` → provisions a private personal workspace and assigns `member` (lands on `/app/home`).
  - Never allows self-selection of `relationship_manager`, existing-workspace `org_admin`, or `platform_admin`.
  - Hashes the password with per-user random salt + scrypt (`src/server/services/localAuth.ts`).
  - Creates the user, organization, profile, membership, trial Professional subscription and personal agent.
  - Returns a signed HS256 session JWT and a role-based `redirectTo`.
- **Sign in:** `POST /api/public/auth/sign-in` with `{ email, password, ref? }`
  - Verifies the scrypt password hash with a constant-time comparison.
  - Re-validates live account status and workspace membership.
  - Returns a signed session JWT and role-based `redirectTo`.
- **Forgot password:** `POST /api/public/auth/forgot-password` with `{ email }`
  - Always returns a generic response to prevent account enumeration.
  - Sends a branded email with an HMAC-signed, one-hour reset link when the account exists.
- **Reset password:** `POST /api/public/auth/reset-password` with `{ token, password }`
  - Verifies the signed reset token, updates the password hash and revokes existing session rows.

## Role-based access control

| Role | Landing dashboard | Access |
| --- | --- | --- |
| `member` | `/app/home` | Individual workbench, introductions, relationships, privacy center |
| `relationship_manager` | `/app/home` | Individual workbench plus relationship workflows |
| `org_admin` | `/org/overview` | Everything above plus organization administration, billing, members, audit, SSO/SCIM, compliance, developers |
| `platform_admin` | `/platform/tenants` | Platform operations, tenant oversight, request queues, security and flags |

- `RequireAuth` redirects unauthenticated visitors to `/auth/sign-in?next=…`.
- `RequireRole` blocks unauthorized dashboard access in the UI.
- Server middleware re-validates the signed JWT, live user status, active organization and live membership on every API request.
- `/org/*` API routes require `org_admin` or `platform_admin`; `/platform/*` routes require `platform_admin`.
- `/dashboard` routes authenticated users to their role-specific landing dashboard.

## How each role signs up

- **Member:** self sign-up choosing “Individual member”.
- **Organization Admin (new workspace):** self sign-up choosing “Organization workspace”.
- **Relationship Manager / Organization Admin (existing workspace):** an existing `org_admin` sends a workspace invitation with that role; the invitee signs in or creates an account from the invitation link and accepts it.
- **Platform Admin:** never self-selected. Bootstrap the first platform admin with `PLATFORM_ADMIN_EMAIL` (verified email match) or promote from an existing platform-admin session.

## Environment

Only `SESSION_SECRET` is required for auth token signing (32+ random characters). `APP_URL` is used in password-reset links.
