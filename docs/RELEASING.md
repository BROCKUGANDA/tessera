# Releasing Tessera

Releases are automatic on green `main`. There is no develop branch and no manual
version bump.

## How it works

1. A push to `main` runs `CI` (`.github/workflows/ci.yml`): secret scan, type
   check, tests and build, audit/SBOM, and the full DB-gated commercial suite
   on the self-hosted UpCloud runner. `main` runs queue instead of cancelling
   so a release is never interrupted; pull request runs still cancel in flight.
2. When `lint-and-test`, `security-scan` and `commercial-db` all pass on a
   `main` push, the `release` job runs:
   - `node scripts/release-version.mjs --apply` computes the next version from
     the conventional commits since the last reachable `v*` tag, or detects
     that this commit was already tagged by an earlier run of the job.
   - **Gate:** for a new release it verifies `main` still points at the
     CI-verified commit; if `main` advanced it skips publication and the next
     green `main` run releases. For an already-tagged resume it checks out the
     release tag commit (so the built tree carries the bumped `package.json`
     and matches the tag) and requires the tag to be reachable from
     `origin/main`. The version commit is never rebased onto newer commits, so
     the tag and the container image always describe the same tested tree.
   - It commits `chore(release): vX.Y.Z [skip ci] [skip render]` (or just tags
     the baseline commit) and pushes the commit and tag atomically. If `main`
     moved in the meantime the push is rejected before any image or release is
     published.
   - Only after the push succeeds does it log in to GHCR, build the production
     `Dockerfile` from that tree and push `ghcr.io/brockuganda/tessera:vX.Y.Z`
     and `:latest` (with build provenance and SBOM attestations). It then
     generates the release SBOM and checksums (restoring the tracked SBOM file
     so the version commit only contains `package.json` and `package-lock.json`)
     and publishes the GitHub Release with generated notes and the SBOM and
     checksums attached.
   - If nothing is releasable, the job exits without touching tags, releases or
     packages. Re-running a failed job whose tag was already pushed checks out
     the tag commit and resumes image push and release/asset publication instead
     of computing a new version.

## Version rules (conventional commits)

| Commit | Bump |
| --- | --- |
| `type!:` or a `BREAKING CHANGE:` footer | major |
| `feat(scope): …` | minor |
| `fix(scope): …`, `perf(scope): …` | patch |
| `docs`, `test`, `chore`, `ci`, `refactor`, `style`, `build` | none |

- With no tags yet, the first green `main` run tags the declared
  `package.json` version as the baseline `v1.0.0` (no version commit).
- After the baseline, a version bump is committed as
  `chore(release): vX.Y.Z [skip ci] [skip render]` and tagged `vX.Y.Z`. The
  skip markers keep the version-only commit out of CI and Render deploys; the
  commit is pushed with the workflow token, so it does not re-trigger workflows.
- If `main` advanced after the release job's CI run started, the job skips
  publication (no tag is pushed); the newer run publishes the release.
- If a push fails because `main` moved between the check and the push, no tag
  is pushed (atomic push) and the next green `main` run releases.

## Container image

```bash
docker pull ghcr.io/brockuganda/tessera:v1.0.0
docker run --rm -p 10000:10000 --env-file .env ghcr.io/brockuganda/tessera:v1.0.0
```

The image mirrors the Render build: `npm ci --legacy-peer-deps`, `npm run build`,
and `npm start` (`tsx server.ts`) as the non-root `node` user on port `10000`.
Runtime configuration is supplied through environment variables exactly as on
Render; nothing is baked into the image.

## Prerequisites on the self-hosted runner

The release job needs Docker with the `buildx` plugin on the UpCloud runner
(`tessera-upcloud-1`). Verify with:

```bash
docker --version && docker buildx version
```

If absent, install Docker Engine and the buildx plugin on that host as root;
the workflow fails before pushing any tag if the tools are missing, so a failed
release never leaves a half-published tag.

## Manual checks and recovery

- Tags: `git fetch --tags && git tag --list 'v*' --sort=-v:refname | head`
- Releases: `gh release list` or `gh release view vX.Y.Z`
- Image: `docker pull ghcr.io/brockuganda/tessera:vX.Y.Z`
- If a release job fails, re-run the failed run. When the tag was already
  pushed, the job detects it for the same commit and resumes image push and
  Release/asset publication; when no tag exists yet, it recomputes the version.
- Published versions and tags are immutable. Do not delete or move a tag to
  "fix" a release; ship the fix as the next version.
- Render continues to auto-deploy `main`; the version-only commit carries
  `[skip render]` so it does not produce an extra deploy.
