#!/usr/bin/env bash
# Standalone container + IaC security scan for Tessera (SG-08).
#
# This is intentionally NOT wired into .github/workflows/ci.yml yet: the release
# job runs on a self-hosted runner and adding tools there needs runner
# provisioning first. Run it locally or on the runner to produce evidence:
#
#   bash scripts/scan-container.sh
#   STRICT=1 bash scripts/scan-container.sh   # fail when trivy is missing
#
# It builds the same Dockerfile used for the GHCR release image, scans the
# image for HIGH/CRITICAL fixable vulnerabilities, and scans the Dockerfile,
# render.yaml and workflows for HIGH/CRITICAL misconfigurations.
#
# Requirements: docker (daemon reachable) and trivy on PATH.
# Exit codes: 0 = clean or skipped (non-strict), 1 = scan findings/tool failure,
#             2 = trivy missing while STRICT=1.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

IMAGE="${IMAGE:-tessera-security-scan:local}"
SEVERITY="${SEVERITY:-HIGH,CRITICAL}"
STRICT="${STRICT:-0}"

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker is not installed or not on PATH; container scan cannot run." >&2
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo "ERROR: docker daemon is not reachable (is the daemon running / socket mounted?)." >&2
  exit 1
fi

if ! command -v trivy >/dev/null 2>&1; then
  echo "SKIP: trivy is not installed; no container or IaC vulnerability scan was performed."
  echo "Install trivy (https://trivy.dev) or run the aquasec/trivy image via Docker."
  if [[ "$STRICT" == "1" ]]; then
    exit 2
  fi
  exit 0
fi

echo "== Building image ${IMAGE} from Dockerfile =="
docker build --pull -t "$IMAGE" .

echo "== Trivy image scan (severity ${SEVERITY}, fixed vulnerabilities only) =="
trivy image --no-progress --scanners vuln --severity "$SEVERITY" --ignore-unfixed --exit-code 1 "$IMAGE"

echo "== Trivy config scan (Dockerfile, render.yaml, GitHub workflows) =="
trivy config --no-progress --severity "$SEVERITY" --exit-code 1 \
  Dockerfile render.yaml .github/workflows

echo "OK: container and IaC scans passed at severity ${SEVERITY}."
