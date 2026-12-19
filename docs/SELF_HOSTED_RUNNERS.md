# Self-Hosted Runners (OVH / Hetzner VPS)

Tessera uses a self-hosted GitHub Actions runner on a VPS for deployment and
heavy workloads. Any OVH or Hetzner VPS running Ubuntu 22.04+ works.

## Provision a VPS
1. Create a VPS (minimum 2 vCPU / 4 GB RAM) on OVH or Hetzner.
2. Point a DNS A record (e.g. `runner.tessera.example`) to the VPS IP.
3. SSH in as root.

## Install the runner
```bash
sudo apt-get update && sudo apt-get install -y curl
export RUNNER_TOKEN=<token from GitHub Settings -> Actions -> Runners -> New self-hosted runner>
export REPO_URL=https://github.com/<org>/tessera
curl -O https://raw.githubusercontent.com/<org>/tessera/main/scripts/setup-self-hosted-runner.sh
sudo bash setup-self-hosted-runner.sh
```

## GitHub configuration
- Settings → Actions → Runners → New self-hosted runner → copy token.
- Add repository secret `RUNNER_TOKEN` (rotated regularly).
- The deploy workflow (`.github/workflows/deploy.yml`) targets `runs-on: [self-hosted, linux, tessera]`.

## Security
- Runner runs as non-root `runner` user.
- Restrict inbound firewall to SSH + HTTPS only.
- Enable unattended-upgrades.
- Rotate runner token quarterly.