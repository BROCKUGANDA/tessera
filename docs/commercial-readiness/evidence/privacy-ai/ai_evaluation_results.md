# AI Evaluation Results

**Status:** Domain/security behavior tests pass; full model-quality evaluation dataset not yet executed.

## Verified automated behavior (2026-12-21)
- 53/53 unit/service tests pass, including policy decisions, human-only action refusal, monthly task budget refusal, agent retry policy, consent version/replay/expiry, blocked entity suppression, A2A OAuth encryption/cache/SSRF, MFA TOTP replay, support SLA, Paystack plan naming, health alert transitions and finance reconciliation.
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
