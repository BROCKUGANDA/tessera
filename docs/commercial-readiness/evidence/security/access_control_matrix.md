# Access Control Matrix

Roles: `member`, `relationship_manager`, `org_admin`, `platform_admin`. External participants in introductions do not consume seats and cannot log into workspace admin.

| Resource / action | member | relationship_manager | org_admin | platform_admin | Notes |
|---|---|---|---|---|---|
| Own profile/intents/offers/privacy | RW own | RW own | RW own | RW platform | Tenant-scoped |
| Discovery/matches/network | R/run within plan | R/run | R/run | R platform aggregates only | Feature/usage gates |
| Introductions (own participant) | Approve/decline/withdraw/message after reveal | same | same | Not auto-participant | State machine + version lock |
| Workspace teams/members/overview | — | — | RW | RW | Last active admin guard |
| Org policies/SSO/SCIM/api keys/webhooks | — | — | RW (feature gates) | RW | SSO/SCIM plan gates |
| Org billing/checkout/plan | — | — | RW via Paystack | View/change via admin | Live plan changes require checkout/webhook |
| Org audit/export | — | — | R/verify/export | R | Audit chain retained |
| Support create | yes | yes | yes | yes | GET/POST `/org/support` exception |
| Org offboarding/export | — | — | Request/confirm/export | Request | Write lock + lifecycle purge |
| Platform overview/support/contact/compliance/flags/metrics | — | — | — | yes | Sandbox admin sees demo only |
| API key (X-API-Key) | read-only GET/HEAD pinned member role/key org | — | — | — | Revoked/expired rejected; writes 403 |
| SCIM bearer | per token | — | managed | — | Enterprise gate, hashed/JWT tokens |

# Privileged Access Policy (Draft)

- `platform_admin` requires verified email and explicit DB role; initial admin email requires verified address.
- Platform routes are prefix-gated + route-gated; sandbox platform_admin only sees `is_demo=true` rows.
- DB platform bypass is wrapper-only (`SET ROLE platform_admin` always followed by `RESET ROLE`); application runtime must use least-privilege `tessera_app` with membership granted solely for wrapper bypass.
- Support staff must not get unrestricted customer graph/private memory access; platform overview is aggregate + explicit inbound cases; purpose-bound support access approvals/logging remain to be implemented (SG-05).
- Access reviews: quarterly platform admin/API key/SCIM token review; rotate immediately on departure/incident. Logged evidence required.
- Break-glass: named platform admin action, audit event, post-incident review; no shared credentials.
