# DRAFT Subprocessor List (Verify contracts and regions before customer distribution)

| Subprocessor | Purpose | Data categories | Region/notes |
|---|---|---|---|
| Render | Application hosting | Account, workspace, API data | Frankfurt service region |
| Managed PostgreSQL provider | Database | All application data | Provider/region to confirm in production |
| Cloudflare | DNS/proxy/edge | Request metadata | Global edge |
| WorkOS | Authentication/SSO | Identity/email/auth metadata | Provider terms to confirm |
| Google Firebase | Auth fallback | Identity/token data | Provider terms to confirm |
| Google Gemini | AI processing | Task-scoped prompt/context | `store=false` status; contract to confirm |
| Resend | Transactional email | Name, email, notification content | Provider terms to confirm |
| Paystack | Payments/billing | Billing email, legal name, payment metadata; card data handled by Paystack | Supported currencies/region |

This list is draft and incomplete until legal/procurement confirms all production dependencies, contractual DPAs and data locations.
