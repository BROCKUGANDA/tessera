#!/usr/bin/env bash
# Self-hosted GitHub Actions runner setup for UpCloud (Ubuntu 22.04+).
# Tested on UpCloud Ubuntu 26.04 (4 vCPU / 8 GB, DE-FRA1).
#
# Usage:
#   sudo RUNNER_TOKEN=<registration-token> \
#        REPO_URL=https://github.com/BROCKUGANDA/tessera \
#        bash scripts/setup-self-hosted-runner.sh
#
# Optional overrides:
#   RUNNER_NAME=tessera-upcloud-1
#   RUNNER_LABELS=upcloud,tessera
#   RUNNER_VERSION=2.339.1
#   RUNNER_DIR=/opt/actions-runner
#   RUNNER_USER=runner

set -euo pipefail

RUNNER_TOKEN="${RUNNER_TOKEN:-}"
REPO_URL="${REPO_URL:-}"
RUNNER_VERSION="${RUNNER_VERSION:-2.339.1}"
RUNNER_DIR="${RUNNER_DIR:-/opt/actions-runner}"
RUNNER_USER="${RUNNER_USER:-runner}"
RUNNER_NAME="${RUNNER_NAME:-tessera-upcloud-1}"
RUNNER_LABELS="${RUNNER_LABELS:-upcloud,tessera}"
RUNNER_WORK="${RUNNER_WORK:-_work}"

if [ -z "$RUNNER_TOKEN" ] || [ -z "$REPO_URL" ]; then
  echo "RUNNER_TOKEN and REPO_URL must be set" >&2
  exit 1
fi
if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root (sudo)." >&2
  exit 1
fi

missing=()
for pkg in curl tar git libicu-dev; do
  dpkg -s "$pkg" >/dev/null 2>&1 || missing+=("$pkg")
done
if [ "${#missing[@]}" -gt 0 ]; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y
  apt-get install -y --no-install-recommends "${missing[@]}"
fi

if ! id -u "$RUNNER_USER" >/dev/null 2>&1; then
  useradd --create-home --shell /bin/bash "$RUNNER_USER"
fi

mkdir -p "$RUNNER_DIR"
chown "$RUNNER_USER:$RUNNER_USER" "$RUNNER_DIR"
cd "$RUNNER_DIR"

if [ ! -x ./config.sh ]; then
  curl -fsSL -o actions-runner.tar.gz \
    "https://github.com/actions/runner/releases/download/v${RUNNER_VERSION}/actions-runner-linux-x64-${RUNNER_VERSION}.tar.gz"
  tar xzf actions-runner.tar.gz
  rm -f actions-runner.tar.gz
fi
chown -R "$RUNNER_USER:$RUNNER_USER" "$RUNNER_DIR"

# Keep the registration token off the command line. The runner user reads it
# from a short-lived 0600 file while config.sh consumes it.
TOKEN_FILE="$(mktemp)"
printf '%s' "$RUNNER_TOKEN" > "$TOKEN_FILE"
chown "$RUNNER_USER" "$TOKEN_FILE"
chmod 600 "$TOKEN_FILE"
trap 'rm -f "$TOKEN_FILE"' EXIT

if [ -f "$RUNNER_DIR/.runner" ]; then
  echo "Existing runner configuration found; removing it before re-registering."
  ./svc.sh stop >/dev/null 2>&1 || true
  ./svc.sh uninstall >/dev/null 2>&1 || true
  sudo -u "$RUNNER_USER" bash -c "cd '$RUNNER_DIR' && ./config.sh remove --token \"\$(cat '$TOKEN_FILE')\"" || true
fi

sudo -u "$RUNNER_USER" bash -c "cd '$RUNNER_DIR' && ./config.sh --url '$REPO_URL' --token \"\$(cat '$TOKEN_FILE')\" --name '$RUNNER_NAME' --labels '$RUNNER_LABELS' --work '$RUNNER_WORK' --unattended --replace"

./svc.sh install "$RUNNER_USER"
./svc.sh start
./svc.sh status || true

echo "Runner $RUNNER_NAME installed in $RUNNER_DIR with labels: $RUNNER_LABELS"
