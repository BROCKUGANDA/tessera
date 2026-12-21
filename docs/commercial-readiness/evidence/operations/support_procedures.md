# Support Procedures

## Channels
- In-product `/api/v1/org/support` case form (workspace members and admins) with category and priority; confirmation email to requester and notification email to `SUPPORT_OPS_EMAIL` (default founder@aiazimara.com).
- Public contact/demo and compliance intake forms route to founder@aiazimara.com.
- Enterprise pilot customers receive named support contact/email in pilot agreement (owner to assign).

## SLA targets (internal)
| Priority | First response target | Escalation path |
|---|---|---|
| Urgent (security/outage/account lockout) | 4 hours | On-call founder/security; status update every 2h |
| High | 12 hours | Customer success lead; status update within 12h |
| Normal | 48 hours | Standard queue |
| Low | 5 business days | Standard queue |

Support list API returns `sla` with `targetHours`, `dueAt`, `remainingHours`, `breached`, `resolved`, `escalationPath`. Platform admins can update status/resolution with audit event. No attachments or threaded replies yet (backlog).

## Handling rules
- Verify requester membership before account actions; never share another tenant's data.
- Purpose-bound access: do not inspect private agent memories/relationship graphs unless necessary and approved; platform overview shows aggregates.
- Billing disputes use billing profile and Paystack reference; never mark paid manually without verified webhook/transaction.
- Security concern cases escalate immediately and follow incident response plan.
- Record all status changes and resolution notes; close only with customer-visible resolution note.
