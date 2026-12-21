# Data Retention Schedule

| Data class | Default/retention rule | Enforcement |
|---|---|---|
| Organization operational data (notifications, webhook events, terminal agent tasks) | Org `retentionDays` (Professional 90, Team 365, Network 730, Enterprise up to 3650; min 30) | `runLifecycleJobs` retention cleanup; audit events retained for chain integrity |
| Sessions | Expired or revoked sessions removed by lifecycle job | `sessions.expiresAt`, `revoked` |
| A2A nonces | 15 minutes | Lifecycle cleanup |
| Pending-deletion user | Grace period default 30 days (`PRIVACY_DELETION_GRACE_DAYS`), then purge | Lifecycle job; last-admin safeguard creates security event |
| Pending-deletion organization | Grace period default 30 days, then cascading delete | Lifecycle job |
| Support cases | Organization lifetime until org deletion (org retention) | Cascades with organization |
| Billing/invoices | Retained with organization; legal/statutory finance requirement to be confirmed by counsel | Org deletion cascades; finance retention policy pending legal |
| Audit ledger | Retained for integrity unless organization deletion; legal retention review pending | Hash-chained; immutable append |
| Backups | Provider policy — **unverified** | CR-007 restore/drill and backup retention confirmation |
| Email/provider logs | Per processor terms — **unverified** | Legal/procurement review |

# Data Deletion Procedure

1. User requests deletion from Privacy Center (`POST /privacy/account/deletion-request`) or admin requests org offboarding with exact organization name confirmation (`POST /org/deletion/request`).
2. API sets status `pending_deletion`, records timestamp in `updatedAt`, revokes sessions/consents (user) or revokes API keys/pauses webhooks/invitations (org), writes audit event, sends deletion-scheduled email, blocks writes immediately while allowing export/read and cancellation.
3. User can cancel (`POST /privacy/account/deletion-cancel`) or org can cancel (`POST /org/deletion/cancel`) before purge.
4. Lifecycle worker (`ENABLE_LIFECYCLE_JOBS=true` or `npm run lifecycle:run`) runs after grace period: for users checks last-admin safeguard (skips and creates security event if user is last active org_admin of a multi-member org); deletes sole-member orgs (non-demo) and user (cascades personal tables); for orgs deletes organization cascade.
5. Audit/security event records purge; backups expire per provider schedule (pending confirmation).
6. Limitation: information already lawfully disclosed to another introduction participant cannot be recalled from that participant; external processors must honor deletion per contracts.
