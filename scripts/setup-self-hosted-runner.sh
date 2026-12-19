#!/usr/bin/env bash
# Self-hosted GitHub Actions runner setup for OVH / Hetzner VPS
# Usage: sudo RUNNER_TOKEN=xxxx REPO_URL=https://github.com/org/repo bash setup-self-hosted-runner.sh

set -euo pipefail

RUNNER_VERSION="2.321.0"
RUNNER_DIR="/opt/actions-runner"
RUNNER_USER="runner"

if [ -z "${RUNNER_TOKEN:-}" ] || [ -z "${REPO_URL:-}" ]; then
  echo "RUNNER_TOKEN and REPO_URL must be set"; exit 1
fi

# Install dependencies
apt-get update
apt-get install -y curl tar libicu-dev

# Create runner user
id -u $RUNNER_USER >/dev/null 2>&1 || useradd -m -s /bin/bash $RUNNER_USER

mkdir -p $RUNNER_DIR
chown $RUNNER_USER:$RUNNER_USER $RUNNER_DIR
cd $RUNNER_DIR

sudo -u $RUNNER_USER bash -c "
  curl -o actions-runner.tar.gz -L https://github.com/actions/runner/releases/download/v${RUNNER_VERSION}/actions-runner-linux-x64-${RUNNER_VERSION}.tar.gz
  tar xzf actions-runner.tar.gz
  ./config.sh --url ${REPO_URL} --token ${RUNNER_TOKEN} --name tessera-vps-runner --labels self-hosted,linux,tessera --unattended
"

# Install as service
./svc.sh install $RUNNER_USER
./svc.sh start

echo "Self-hosted runner installed and started."