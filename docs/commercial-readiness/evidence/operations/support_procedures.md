# Support Procedures

## Ownership (pilot, effective 2026-12-22)

- **Support owner / on-call:** Founder / Platform Admin (`otemaach@gmail.com`), configured via `SUPPORT_OPS_EMAIL=otemaach@gmail.com` on Render production.
- Escalation backup: security incidents follow the incident response plan and route to the same owner; no separate 24×7 staffed rota is committed yet.

## Channels
- In-product `POST /api/v1/org/support` case form (workspace members and admins) with category and priority; confirmation email to requester and notification email to `SUPPORT_OPS_EMAIL`.
- Public contact/demo and compliance intake forms route to `SUPPORT_OPS_EMAIL` (fallback `PLATFORM_ADMIN_EMAIL`).
- Enterprise pilot customers receive a named support contact/email in the pilot agreement (owner: founder/platform admin).

## SLA targets (internal)
| Priority | First response target | Escalation path |
|---|---|---|
| Urgent (security/outage/account lockout) | 4 hours | On-call founder/security; status update every 2h |
| High | 12 hours | Customer success lead; status update within 12h |
| Normal | 48 hours | Standard queue |
| Low | 120 hours (5 business days) | Standard queue |

Support list API returns `sla` with `targetHours`, `dueAt`, `remainingHours`, `breached`, `resolved`, `escalationPath`. Platform admins can update status/resolution with audit event. No attachments or threaded replies yet (backlog).

## Handling rules
- Verify requester membership before account actions; never share another tenant's data.
- Purpose-bound access: do not inspect private agent memories/relationship graphs unless necessary and approved; platform overview shows aggregates.
- Billing disputes use billing profile and Paystack reference; never mark paid manually without verified webhook/transaction.
- Security concern cases escalate immediately and follow incident response plan.
- Record all status changes and resolution notes; close only with customer-visible resolution note.
