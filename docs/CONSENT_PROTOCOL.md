# Mutual-Consent & Introduction Protocol — Tessera

Implemented deterministically in `src/domain/introductionStateMachine.ts` and executed transactionally in `src/server/services/introductions.ts`.

## 1. Explicit 18-State Machine
`draft` -> `candidate_detected` -> `policy_check` -> `eligible` -> `proposal_created` -> `awaiting_connector_approval` (if intermediary required) | `awaiting_participant_approvals` -> `mutually_approved` -> `identity_release_pending` -> `introduction_active` -> `meeting_scheduled` -> `completed`.

Terminal / exit states: `declined`, `expired`, `withdrawn`, `blocked`, `cancelled`, `failed`.

All transitions are validated server-side. Clients can never pass a target state directly (e.g., jumping to `introduction_active` is rejected with HTTP `409 Conflict`).

## 2. Blind Mutual-Consent Protocol
1. Before every required party approves the **same `version`**, API responses run through `projectProposalForActor()`:
   - Counterparty names, emails, exact company names, and private profiles are stripped server-side.
   - Only the anonymized summary, high-level sector/region, and permitted non-identifying overlap reasons are returned.
2. **Independent Approvals:** Each required participant submits a separate `POST /api/v1/introductions/:id/approve` specifying `{ proposalVersion, authorizedCategories }`. One participant's approval never satisfies another's.
3. **Intermediary (Connector) Gate:** When `requiresConnector = true`, the intermediary must approve before participant identity release can occur (and before exposing context the intermediary hasn't authorized).
4. **Version Locking:** Any material edit to a proposal increments `version` and invalidates prior approvals for earlier versions.
5. **Replay Prevention:** Re-submitting an approval for an old version, an already-approved actor, an expired proposal, or a terminal/revealed proposal is rejected deterministically and logged.
6. **Atomic Coordinated Reveal:** Once all required approvals match `proposal.version` and `now < expiresAt`, the server transitions `mutually_approved` -> `identity_release_pending` -> `introduction_active` inside a single DB transaction and creates the private `introduction_rooms` record.
7. **Separate Contact-Sharing Consent:** Identity reveal exposes only agreed profile basics. Sharing direct email/calendar/phone inside the Introduction Room requires an explicit separate `contact_shared` consent toggle per participant.
8. **Non-Leaking Rejection & Revocation:** Declining or withdrawing before reveal transitions to `declined`/`withdrawn` without ever disclosing undisclosed identities.
