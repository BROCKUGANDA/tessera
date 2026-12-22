# Historical implementation audits

These reports were consolidated from the repository root to keep the top level navigable. They are historical snapshots, not fresh assessments; their claims and verification counts have not been independently repeated merely by moving them. Use `docs/commercial-readiness/` for the maintained readiness register and current evidence.

| Report | Scope |
|---|---|
| [A2A OAuth](./AUDIT_A2AOAUTH.md) | Remote-agent OAuth and token handling |
| [Commercial readiness](./AUDIT_COMMERCIAL_READINESS.md) | Broad application hardening and residual prerequisites |
| [Database layer](./AUDIT_DBLAYER.md) | Database access and query behavior |
| [End-to-end](./AUDIT_E2E.md) | User-flow and API validation |
| [Edge cases](./AUDIT_EDGE.md) | Domain and boundary-condition hardening |
| [Email flows](./AUDIT_EMAILFLOWS.md) | Transactional email behavior |
| [Entitlements](./AUDIT_ENTITLEMENTS.md) | Plans and entitlement enforcement |
| [Frontend](./AUDIT_FRONTEND.md) | Frontend behavior and usability |
| [Infrastructure](./AUDIT_INFRA.md) | Deployment and runtime configuration |
| [MFA](./AUDIT_MFA.md) | Multi-factor authentication |
| [Monitoring](./AUDIT_MONITORING.md) | Health and operational monitoring |
| [Performance](./AUDIT_PERF.md) | Performance observations |
| [Retry handling](./AUDIT_RETRY.md) | Agent task retries and dead-letter behavior |
| [Row-level security](./AUDIT_RLS.md) | Tenant RLS controls |
| [RLS least privilege](./AUDIT_RLS_LEASTPRIV.md) | Runtime database role and policy checks |
| [Accessibility](./AUDIT_WCAG.md) | WCAG review |
| [Accessibility fixes](./AUDIT_WCAGFIX.md) | Follow-up remediation |
