# AI Evaluation Results

**Status:** Domain/security behavior tests pass; full model-quality evaluation dataset not yet executed.

## Verified automated behavior (2026-12-21)
- 74/74 unit/service tests pass, including policy decisions, human-only action refusal, monthly task budget refusal, agent retry policy, consent version/replay/expiry, blocked entity suppression, A2A OAuth encryption/cache/SSRF, MFA TOTP replay, support SLA, Paystack plan naming, health alert transitions and finance reconciliation, plus 17 adversarial/privacy attack simulations (`src/domain/adversarialPrivacy.test.ts`) and 3 secret-rotation tests (`src/domain/secretRotation.test.ts`).
- Adversarial test suite coverage: identity non-leak across all non-revealed states, separate contact-share consent, stale-version/terminal/replay approvals, non-participant approval refusal, pre/post-reveal withdrawal, revoked/expired/agent-revoked consent, no direct jump to revealed states, cross-tenant denial for all roles/actions, blocks/suppression/never_match overrides, private agent memory isolation, human-only scopes/budgets/autonomy caps, MCP tool allowlist, prompt-injection neutralization, forged/replayed/stale/unsigned A2A messages, SSRF/non-HTTPS endpoints, blocked counterparty re-proposal, never_match/exclusion matching.
- Local signed webhook integration verified billing flows (not model quality).
- Live `/api/public/status` reports Gemini configured (`store=false`).

## Not yet measured
- Match precision/recall/false-positive/false-negative rates on a labelled evaluation set.
- Bias/discrimination and sensitive-attribute inference tests.
- Recommendation relevance/staleness and duplicate recommendation rate.
- Agent task success rate, tool misuse/refusal rate under adversarial prompts.
- Independent A2A remote agent adversarial tests.
- Cost/token budgets and latency distributions per model/task.

## Required before enterprise AI claims
Create labelled evaluation dataset from synthetic/consented data; record precision/recall/calibration, harmful inference review, adversarial prompt suite, human review workflow and thresholds; rerun on every model/prompt version change and store results here.
