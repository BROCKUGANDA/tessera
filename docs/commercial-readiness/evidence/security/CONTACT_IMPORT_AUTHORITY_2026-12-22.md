# Contact import authority attestation

**Date:** 2026-12-22
**Status:** Implemented locally; non-member privacy operations and legal review remain open
**Scope:** Require explicit, versioned data-processing authority acknowledgment for CSV/vCard contact-import previews and commits.

## Finding and impact

Contact uploads can contain professional data about people who are not platform members. Before this change, the API parsed uploaded contacts and queried existing workspace records for a preview or import without requiring an explicit authority attestation. A preview is processing and must not bypass the same authorization checkpoint as a write.

## Changes

- The shared `contactImportRequestSchema` validates a literal `accepted: true` and exact attestation version (`2026-12-22-v1`) before the endpoint's feature gate, contact parsing, or persistence queries. Missing, declined, coerced, or stale attestations fail with HTTP 400.
- The Integrations page explains that previews also process data, presents the same versioned acknowledgment, and submits it for both dry-run and commit requests. The acknowledgment is cleared when content, format, visibility scope, or the dialog changes; preview results are invalidated on data/format/scope changes.
- The import audit summary records the attestation version used for a completed import. Existing parsers, visibility choices, organization scoping, deduplication, and transaction behavior remain unchanged.
- The acknowledgment states the customer's asserted processing authority and data minimization; it expressly does not establish a contact's consent or constitute legal approval.

## Verification

- Focused contact-import tests — **6/6 passed**.
- `npm test` — **129/129 passed**.
- `npm run lint` — passed (`tsc --noEmit`).
- `npm run build` — passed; Vite transformed 2,418 modules.
- `npm run security:scan` — passed; 307 file contents scanned from 338 tracked/non-ignored untracked paths.
- IDE project rebuild — tool call timed out without a result; not counted as a pass. TypeScript checking passed independently.
- No production deployment, external provider operation, real customer/contact data, or legal review was performed.

## Remaining limitations

- This control is an assertion by the importing customer, not proof of lawful basis or notice/consent from each contact.
- Suppression of unwanted contacts, retention/deletion propagation, lawful-basis review, customer contract terms, and jurisdiction-specific legal review remain open.
- Production API behavior, audit persistence, and privacy operations have not been independently or staging-verified; CR-010 remains P1 and partial.