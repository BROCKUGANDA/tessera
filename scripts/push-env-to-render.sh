#!/usr/bin/env bash
# Push local .env secrets to a Render service via the Render API.
# Usage: RENDER_API_KEY=xxx RENDER_SERVICE_ID=srv-xxx bash scripts/push-env-to-render.sh
set -euo pipefail

if [ -z "${RENDER_API_KEY:-}" ] || [ -z "${RENDER_SERVICE_ID:-}" ]; then
  echo "RENDER_API_KEY and RENDER_SERVICE_ID must be set"; exit 1
fi

# Build JSON env var payload from .env (skip comments/blank lines)
python3 - <<'PY'
import json, os
vars_ = {}
with open('.env') as f:
    for line in f:
        line=line.strip()
        if not line or line.startswith('#'): continue
        if '=' not in line: continue
        k,v = line.split('=',1)
        vars_[k.strip()] = v.strip()
payload = [{"key":k,"value":v} for k,v in vars_.items()]
with open('/tmp/render-env.json','w') as f:
    json.dump(payload, f)
print("prepared", len(payload), "vars")
PY

curl -s -X PUT "https://api.render.com/v1/services/${RENDER_SERVICE_ID}/env-vars" \
  -H "Authorization: Bearer ${RENDER_API_KEY}" \
  -H "Content-Type: application/json" \
  -d @/tmp/render-env.json

echo
echo "Env vars pushed to Render service ${RENDER_SERVICE_ID}."