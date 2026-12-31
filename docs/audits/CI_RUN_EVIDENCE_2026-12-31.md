# Hosted CI run evidence — 2026-12-31

**Scope:** first real GitHub Actions runs on the self-hosted UpCloud runner after the `commercial-db` job and WP2 release pipeline landed.

## Runs

| Run | Commit | Trigger | Result |
|---|---|---|---|
| `53038044357` | `b00f09a` (main push) | push | **success** 18m10s — security-scan ✓, lint-and-test ✓, commercial-db ✓ (first green full DB-gated run) |
| `53041273141` | `ac565aa` (main push) | push | failure 29m17s — commercial-db ✗: 300/301 tests passed; sole failure was the credit-notes MFA step-up test returning 403 in CI (passes locally at the same commit — runner/PG18/timing-specific; deterministic-next-step TOTP fix followed in `60e0d8e`) |
| `53043651846` | `6a02a47` (PR #5 merge push) | push | **success** 28m30s — all four jobs ✓ including `release`; publication correctly gated off because `main` had advanced past the triggering SHA during the run (no release published) |
| `53044789918`, `53044933838`, `53045414063`, `53047217496` | `1c58c7a`, `7b57f61`, `60e0d8e`, `57ea76c` | push | **startup_failure** (0s) — every push made while run `53043651846` occupied the concurrency group failed to start; the workflow file is byte-identical to the version that ran green, and `gh run rerun` refuses startup-failure runs. Superseded by the next ordinary push once the queue drains. |

## Interpretation

- The self-hosted runner executes the full three-job gate reliably when it can start; the `release` job's needs + ancestry/tip gates behaved as designed (no publication from a stale tree).
- Two operational notes: (1) a single runner serializes everything, so multi-push bursts spawn startup failures instead of queueing — the new scale-out runners (`scripts/add-runners.sh`) relieve exactly this; (2) the one commercial-db test failure (`ac565aa`) does not reproduce locally on PostgreSQL 17 at the same commit (301/301 clean-env), pointing at runner PG18/clock-step timing rather than application logic; the deterministic-step fix in `60e0d8e` awaits its first successful hosted run to confirm.

## Addendum (later same evening): all starts failing repo-wide

From 21:57Z onward, **every** Actions run on this repository fails at startup
in 0s — pushes and manual `workflow_dispatch` alike, including a minimal
temporary probe workflow pushed solely to bisect (since removed). The
`ci.yml` blob is byte-identical (sha256 `3742ce0e213d…`) to the version whose
push run succeeded at 21:48Z, the runner reports online/idle, and Actions
permissions show `enabled: true, allowed_actions: all`. Conclusion: a
GitHub account/repo-level Actions block (consistent with the historical
billing lock, CR-018), not a workflow defect. Owner action: check account
billing/Actions status under the BROCKUGANDA GitHub account; no code change
can clear it from inside the repo. Local verification remains green
(301/301 at `ac565aa` in a clean-environment simulation).
