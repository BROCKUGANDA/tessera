# Self-Hosted GitHub Actions Runner (UpCloud)

Tessera's CI runs on a self-hosted GitHub Actions runner hosted on UpCloud.
Production deployment remains on Render (auto-deploy from `main`); the runner is
only for CI and heavy verification jobs.

## Current runner

| Item | Value |
| --- | --- |
| UpCloud zone | `de-fra1` |
| Host | `ubuntu-4cpu-8gb-de-fra1` (`94.237.102.243`) |
| Size | 4 vCPU / 8 GB RAM / 100 GB disk |
| OS | Ubuntu 26.04 LTS |
| Runner name | `tessera-upcloud-1` |
| Labels | `self-hosted`, `linux`, `upcloud`, `tessera` |
| Runner user | `runner` (non-root) |
| Runner directory | `/opt/actions-runner` |
| Service | `actions.runner.BROCKUGANDA-tessera.tessera-upcloud-1.service` |
| Preinstalled | Node 22, npm, git, PostgreSQL 18, Redis, Caddy |

The host also serves other applications, so CI must not stop or reconfigure
those services and must not use their databases. The fast `lint-and-test` job
runs without a database (`TESSERA_DB_TESTS` unset, so DB-gated tests skip);
the `commercial-db` job runs the **full** DB-gated suite against a throwaway
PostgreSQL cluster created inside `RUNNER_TEMP` (`initdb --auth=trust` on port
55433, database `tessera_ci_test`), migrated and RLS-applied from scratch,
with canonical roles/flags ensured by `scripts/ensure-roles.ts`. It never
touches the host's PostgreSQL service or any application database. The job's
env block was proven by a clean-environment local simulation on 2026-12-31
(fresh database, no `.env` file: all 44 migrations applied, 290/290 tests
passed). The only remaining hosted-CI blocker is the GitHub account billing
lock, which is external to this repository.

## Install or reinstall the runner

1. On a machine with repository admin access, create a short-lived registration
   token (never commit it or store it in the repo):

   ```bash
   gh api -X POST repos/BROCKUGANDA/tessera/actions/runners/registration-token \
     --jq .token
   ```

   You can also use GitHub → Settings → Actions → Runners → New self-hosted runner.

2. SSH to the UpCloud host as `root` and run the setup script with the token:

   ```bash
   RUNNER_TOKEN='<registration-token>' \
   REPO_URL='https://github.com/BROCKUGANDA/tessera' \
   bash scripts/setup-self-hosted-runner.sh
   ```

   The script installs missing runner dependencies (`curl`, `tar`, `git`,
   `libicu-dev`), creates the non-root `runner` user, downloads runner
   `v2.339.1`, configures it with labels `upcloud,tessera`, and installs/starts
   the systemd service.

3. Verify the runner is online and idle:

   ```bash
   gh api repos/BROCKUGANDA/tessera/actions/runners \
     --jq '.runners[] | {name, status, busy, labels: [.labels[].name]}'
   ```

   The `actions-runner` registration token expires quickly; it is only needed
   for `config.sh` and is not the same as a GitHub PAT.

### Adding more runners (scale-out)

Jobs queue on a single runner (observed queue waits of 10+ minutes behind
`commercial-db`). To add instances `tessera-upcloud-2` … `-5` on this host:

```bash
sudo bash scripts/add-runners.sh          # defaults to 4 extra runners
sudo COUNT=2 bash scripts/add-runners.sh  # start with two, then add more
```

The script loops the parameterized `setup-self-hosted-runner.sh` with a fresh
registration token per runner (minted via `gh` when available, else
`RUNNER_TOKEN`), each in its own `/opt/actions-runner-<n>` directory with the
same `upcloud,tessera` labels and its own systemd service. **Capacity
warning:** the host has 4 vCPU / 8 GB shared with the staging services;
five concurrent `commercial-db` jobs (each an `initdb` cluster + full suite)
will contend heavily and can OOM. Add runners incrementally and watch
`free -h`, load, and per-runner busy states before scaling to five.

## CI workflow

`.github/workflows/ci.yml` targets:

```yaml
runs-on: [self-hosted, linux, upcloud, tessera]
```

`lint-and-test` runs secret scan, typecheck, tests and build; `security-scan`
runs `npm audit` and the SBOM step; `commercial-db` runs the DB-gated suite on a
throwaway PostgreSQL cluster. `release` runs only for pushes to `main`
after all three jobs pass: it computes the next version from conventional commits,
builds and pushes `ghcr.io/brockuganda/tessera:vX.Y.Z` and `:latest`, commits
the version bump (`[skip ci] [skip render]`), pushes the tag and publishes the
GitHub Release (see `docs/RELEASING.md`). The release job requires Docker with
the `buildx` plugin on the runner host (`docker --version && docker buildx
version`); it uses job-scoped `contents: write` / `packages: write` permissions
and never runs for pull requests or forks. Main-branch runs queue instead of
cancelling so a release cannot be interrupted (PR runs still cancel in flight).
Deployment stays with Render; do not add a runner-based deploy unless the
deployment model changes.

## Operations

```bash
systemctl status 'actions.runner.BROCKUGANDA-tessera.tessera-upcloud-1.service'
journalctl -u 'actions.runner.BROCKUGANDA-tessera.tessera-upcloud-1.service' -f
sudo -u runner /opt/actions-runner/run.sh --once   # foreground diagnostics after stopping the service
```

- To rotate the registration token, generate a new one and rerun the setup
  script; it removes the old configuration and re-registers with `--replace`.
- The host firewall allows inbound SSH, HTTP and HTTPS only; the runner needs
  outbound HTTPS to GitHub and npm/PyPI-style registries. Do not open runner
  ports inbound.
- Keep the runner user unprivileged. Avoid checking secrets into the workspace;
  use repository/organization secrets and environment protection for any
  sensitive jobs.
- GitHub Actions must be enabled for the repository (`Settings → Actions →
  General`). Hosted-runner jobs can be blocked by a GitHub billing lock, while
  jobs targeting this self-hosted runner still execute on UpCloud.
- Before registering a runner, cancel stale queued runs from removed workflows
  (for example old Deploy runs); they can start as soon as a runner with matching
  labels comes online.
