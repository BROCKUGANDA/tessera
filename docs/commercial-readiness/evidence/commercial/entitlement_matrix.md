# Entitlement Matrix (Server Enforced)

| Entitlement | Professional | Team | Network | Enterprise | Enforcement |
|---|---|---|---|---|---|
| Included seats | 1 | 15 | 50 | 250 | Seat usage counts active seat roles + pending invites; invite/accept/member reactivation/SCIM gated 402 |
| Max extra seats | 4 | 35 | 150 | 750 | Quote validation + plan changes preserve extras capped |
| Active standing intents | 5 | 40 | 150 | Unlimited | POST/PATCH intents gated |
| Audit retention days | 90 | 365 | 730 | up to 3650 | Policy writes clamped; UI displays plan cap |
| CSV/vCard import | — | ✓ | ✓ | ✓ | `csvVcardImport` feature gate |
| API keys & signed webhooks | — | ✓ | ✓ | ✓ | `apiKeysWebhooks` gate |
| Allowlisted A2A remote agents | — | ✓ | ✓ | ✓ | `a2aGatewayAllowlist` gate |
| OIDC SSO | — | — | ✓ | ✓ | `oidcSso` gate |
| SAML + SCIM 2.0 | — | — | — | ✓ | `samlScim` gate + SCIM endpoints |
| Compliance workbench | — | — | ✓ | ✓ | `complianceWorkbench` gate |
| Curated salons/referrals | — | — | ✓ | ✓ | `curatedSalonsReferrals` gate |
| Dedicated A2A trust review | — | — | — | ✓ | Contractual/operations |
| AI Analyst/agents | Included within autonomy/budget | — | — | — | Agent policy/autonomy clamp/task budget; plan usage rows |
| Metered usage rows | per plan | per plan | per plan | per plan | `usageGate` at cap; increment writers mostly seed/static (gap) |
