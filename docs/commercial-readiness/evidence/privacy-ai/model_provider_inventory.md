# Model Provider Inventory

| Provider | Model/config | Data sent | Current controls | Verification gap |
|---|---|---|---|---|
| Google Gemini | `GEMINI_API_KEY`, model from env, store=false per public status | Task-scoped prompt/context for explicit AI actions (intent extraction, summaries, drafts, briefs) | Server-side key only; no model authority; output schema validation; untrusted text sanitization; fallback to manual when unavailable | Provider DPA/retention/training terms not attached; token/cost budget telemetry limited; formal model change approval not evidenced |
| Deterministic matching engine | Local TypeScript | Structured profile/intent/graph fields | No external model; explainable signals; tests | Evaluation dataset/bias review pending |
| Embedding/vector store | None in current deployment | n/a | pgvector absent | Add only when approved; deletion propagation required |
