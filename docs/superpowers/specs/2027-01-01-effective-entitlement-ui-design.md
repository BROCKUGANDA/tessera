# Effective Entitlement UI Design

## Context

Tessera resolves effective plan access on the server, including active and expired trial behavior, versioned plan features, and per-workspace entitlement overrides. The `/api/v1/me` response currently returns the organization row and billing status but not those effective feature decisions. The client `PlanGate` and workspace navigation derive feature availability from `organization.planTier`, which can be stale until lifecycle work runs and does not represent overrides. The trial-ended banner also says an upgrade is required to keep access even though an expired trial remains on Free limits.

## Goals

- Make client feature visibility reflect the same effective entitlement decisions used by server-side feature checks.
- Keep server authorization and entitlement enforcement authoritative; client flags are presentation hints only.
- Explain trial expiry accurately: workspace access continues on Free limits, and an upgrade restores paid features and higher allowances.
- Preserve existing behavior for platform and sandbox views where a normal tenant entitlement is not applicable.

## API Contract and Data Flow

- Extend the authenticated `/api/v1/me` response's `billingAccess` object with an effective plan key and a boolean availability map for the known plan-gated UI features.
- Populate the values from the existing server entitlement resolver, not from `organizations.planTier` or a duplicated client-side computation.
- Keep the returned feature map limited to known UI feature keys; do not return internal pricing, contract, or billing records.
- Treat the fields as optional at the TypeScript boundary for compatibility with older fixtures/clients. When present, the map is authoritative for display. If absent, retain the current static plan check as a compatibility fallback; server routes continue to enforce access regardless.
- Do not change subscription state transitions, checkout settlement, trial duration, or server-side feature-gate policy.

## Client Behavior

- Update `PlanGate` to display the effective plan label and use the server-provided feature decision when available.
- Update feature-marked workspace navigation items to use the same decision, avoiding a disagreement between the navigation lock and the page-level gate.
- Change the expired-trial banner to say the workspace is on Free limits and that upgrading restores paid features; do not imply that all access is lost.
- Keep the generic lockout screen for genuinely locked subscription states. Its expired-trial-specific wording must not contradict the Free fallback behavior.

## Verification

- Add focused tests for the feature-map contract: an active trial resolves to Pro-equivalent access, an expired trial resolves to Free access, and explicit feature grants/revocations are reflected in the map.
- Verify client fallback behavior when older `MeResponse` fixtures omit the new optional fields.
- Run the focused tests, `npm run lint`, and `npm run build`; preserve and account for the existing worktree changes.
- Do not use production credentials or modify live customer data as part of this change.

## Out of Scope

- Reworking authentication, tenant isolation, billing settlement, entitlement override precedence, lifecycle scheduling, or pricing.
- Treating client-side feature visibility as an authorization control.
- Broad refactors of the workspace shell or billing UI unrelated to entitlement consistency.