#!/usr/bin/env bash
# Add extra self-hosted runners (tessera-upcloud-2 … -5) to this host.
#
# Usage (on the UpCloud host, as root):
#   bash scripts/add-runners.sh            # uses gh on the host if available
#   RUNNER_TOKEN=<token> bash scripts/add-runners.sh
#   COUNT=2 bash scripts/add-runners.sh    # only two extra runners
#
# Each extra runner gets its own directory + systemd service via
# setup-self-hosted-runner.sh (same labels: upcloud,tessera), so GitHub can
# distribute queued jobs across all instances. Capacity note: this host has
# 4 vCPU / 8 GB shared with the production-adjacent staging services — five
# concurrent commercial-db jobs will contend for CPU/RAM and may OOM. Start
# with COUNT=2 and watch `free -h` / runner busy states before adding more.
set -euo pipefail

COUNT="${COUNT:-4}"
REPO_URL="${REPO_URL:-https://github.com/BROCKUGANDA/tessera}"
REPO_SLUG="${REPO_SLUG:-BROCKUGANDA/tessera}"
START_INDEX="${START_INDEX:-2}"

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root (sudo)." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SETUP_SCRIPT="$SCRIPT_DIR/setup-self-hosted-runner.sh"
if [ ! -f "$SETUP_SCRIPT" ]; then
  echo "setup-self-hosted-runner.sh not found next to this script ($SETUP_SCRIPT)." >&2
  exit 1
fi

mint_token() {
  if command -v gh >/dev/null 2>&1; then
    gh api -X POST "repos/${REPO_SLUG}/actions/runners/registration-token" --jq .token 2>/dev/null || true
  fi
}

for ((i = START_INDEX; i < START_INDEX + COUNT; i++)); do
  TOKEN="$(mint_token)"
  if [ -z "$TOKEN" ]; then
    TOKEN="${RUNNER_TOKEN:-}"
  fi
  if [ -z "$TOKEN" ]; then
    echo "No registration token for runner $i: install/authenticate gh on this host or set RUNNER_TOKEN." >&2
    exit 1
  fi
  echo "=== Installing tessera-upcloud-${i} (/opt/actions-runner-${i}) ==="
  RUNNER_TOKEN="$TOKEN" \
  REPO_URL="$REPO_URL" \
  RUNNER_NAME="tessera-upcloud-${i}" \
  RUNNER_DIR="/opt/actions-runner-${i}" \
  bash "$SETUP_SCRIPT"
done

echo "Done. Verify with:"
echo "  gh api repos/${REPO_SLUG}/actions/runners --jq '.runners[] | {name, status, busy}'"
