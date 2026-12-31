# Releasing Tessera

Releases are automatic on green `main`. There is no develop branch and no manual
version bump.

## How it works

1. A push to `main` runs `CI` (`.github/workflows/ci.yml`): secret scan, type
   check, tests, build, audit and SBOM on the self-hosted UpCloud runner. `main`
   runs queue instead of cancelling so a release is never interrupted; pull
   request runs still cancel in flight.
2. When both `lint-and-test` and `security-scan` pass on a `main` push, the
   `release` job runs:
   - `node scripts/release-version.mjs --apply` computes the next version from
     the conventional commits since the last reachable `v*` tag.
   - If something is releasable, it logs in to GHCR, builds the production
     `Dockerfile` and pushes `ghcr.io/brockuganda/tessera:vX.Y.Z` and `:latest`
     (with build provenance and SBOM attestations), generates the SBOM and
     checksums, commits the version bump, pushes the annotated tag, and
     publishes the GitHub Release with generated notes and the SBOM/checksums
     attached.
   - If nothing is releasable, the job exits without touching tags, releases or
     packages.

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
- A bump commit is rebased onto the latest `origin/main` before the commit and
  tag are pushed atomically.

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
- If a release job fails before the tag push, re-run the failed CI run or push a
  follow-up commit; the tag does not exist yet so the version is recomputed.
- Published versions and tags are immutable. Do not delete or move a tag to
  "fix" a release; ship the fix as the next version.
- Render continues to auto-deploy `main`; the version-only commit carries
  `[skip render]` so it does not produce an extra deploy.
