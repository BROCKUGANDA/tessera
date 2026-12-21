# AI Risk Assessment (NIST AI RMF-aligned draft)

## GOVERN
Owners: Product/Engineering/AI Governance (roles; no named individuals assigned yet). Policies: model outputs advisory only; human approval for identity release and sensitive tools; organization policies cap agent autonomy; provider keys server-side; secrets not in source. Gap: formal AI policy/committee and release approval records.

## MAP
Use cases: intent structuring, relationship summaries, match explanations, introduction briefs, agent discovery tasks. Affected parties: users, counterparties, non-member contacts, organizations. High-risk area: disclosure/inference/agent actions. Data sources: user-provided and customer-imported records; no restricted-network scraping.

## MEASURE
Domain tests cover policy decisions, human-only scopes, agent task budgets, retries, consent state/version, A2A request guard. AI evaluation dataset metrics are **not yet measured** for false positive/negative, bias, stale info, geography/intent mismatches, sensitive attribute inference. `ai_evaluation_results.md` records current state honestly.

## MANAGE
Mitigations: model cannot authorize; policy gate before tools; autonomy clamp 0–3; task budget; untrusted response sanitization; SSRF/nonce/signature guards; audit logs; explainable match evidence; human feedback loop; fail-closed availability. Open: provider retention contract, adversarial A2A testing, formal prompt/model version approval, evaluation dataset governance.
