# Agent Permission Matrix

| Scope type | Example scope | Default | Human approval | Notes |
|---|---|---|---|---|
| knowledge | `profile.approved_network` | allowed for own agent | optional | Restricted to approved visibility fields |
| mcp_tool | `internal_graph_search` | allowed for internal read/search | per policy | MCP tool catalog execution gated by policy/budget |
| mcp_tool / action | external write/message/calendar | denied by default | required | Policy gate denies unless explicitly allowed + human approval |
| external_agent | federation/A2A discovery | disabled by default | depends | SSRF/signature/nonce/timeout checks; remote output untrusted |
| action | `release_identity` | denied | **human-only** | Model response never constitutes approval |
| autonomy level | 0–3 | 1 new agent | org policy; Enterprise configurable | Strictly capped; never unrestricted |
| monthly task budget | e.g. 500 | enforced | n/a | Over-budget task refused |
| revocation | disable/pause agent, revoke authorization | immediate | owner/admin | Agent inherits expiry/revocation of human/org permission |
