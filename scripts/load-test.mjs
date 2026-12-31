#!/usr/bin/env node
// Local/staging HTTP concurrency probe for Tessera.
//
// Examples:
//   node scripts/load-test.mjs --base=http://127.0.0.1:3000 --path=/api/health \
//     --concurrency=30 --duration=10
//   node scripts/load-test.mjs --base=http://127.0.0.1:3000 \
//     --path=/api/v1/billing/overview --sandbox --xff --concurrency=30 --duration=10
//
// --sandbox  creates a sandbox org_admin token (requires ALLOW_SANDBOX=true).
// --xff      gives each worker a distinct local X-Forwarded-For address to
//            simulate many clients; only allowed against localhost and requires
//            the server to trust its local proxy (TRUST_PROXY=1).
//
// Non-local targets are refused unless --allow-live is passed. Never run a
// high-concurrency probe against production without an explicit maintenance
// window and owner approval.

const args = process.argv.slice(2);
function arg(name, fallback) {
  const hit = args.find((value) => value.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const base = arg('base', process.env['LOAD_TEST_BASE'] || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const path = arg('path', '/api/health');
const concurrency = Math.max(1, Math.floor(Number(arg('concurrency', '20'))));
const durationSec = Math.max(1, Number(arg('duration', '10')));
const timeoutMs = Math.max(1000, Number(arg('timeout-ms', '15000')));
const allowLive = args.includes('--allow-live');
const sandbox = args.includes('--sandbox');
const useXff = args.includes('--xff');
const local = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(base);

if (!local && !allowLive) {
  console.error(`Refusing non-local target ${base}. Pass --allow-live only after explicit owner approval.`);
  process.exit(2);
}
if (useXff && !local) {
  console.error('--xff is only permitted against a localhost target.');
  process.exit(2);
}

async function call(method, targetPath, body, token) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${base}${targetPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { status: res.status, text: await res.text() };
}

let token = arg('token', process.env['LOAD_TEST_TOKEN'] || '');
if (sandbox && !token) {
  const session = await call('POST', '/api/sandbox/session', { persona: 'org_admin', tenant: 'org_demo_meridian' });
  if (session.status !== 200) {
    console.error(`Sandbox session unavailable (${session.status}): ${session.text.slice(0, 200)}`);
    process.exit(1);
  }
  token = JSON.parse(session.text).token;
}

const statuses = new Map();
const latencies = [];
const errors = [];
const deadline = Date.now() + durationSec * 1000;
let startedAt = 0;

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

async function worker(index) {
  const xff = `10.${(index >> 16) & 255}.${(index >> 8) & 255}.${index & 255}`;
  while (Date.now() < deadline) {
    const started = performance.now();
    try {
      const headers = {};
      if (token) headers.authorization = `Bearer ${token}`;
      if (useXff) headers['x-forwarded-for'] = xff;
      const res = await fetch(`${base}${path}`, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      await res.arrayBuffer();
      latencies.push(performance.now() - started);
      statuses.set(res.status, (statuses.get(res.status) || 0) + 1);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
}

startedAt = Date.now();
await Promise.all(Array.from({ length: concurrency }, (_, index) => worker(index)));
const elapsedMs = Math.max(1, Date.now() - startedAt);
const sorted = latencies.slice().sort((a, b) => a - b);
const total = latencies.length + errors.length;
const statusCounts = Object.fromEntries([...statuses.entries()].sort(([a], [b]) => a - b));

console.log(JSON.stringify({
  base,
  path,
  concurrency,
  durationSeconds: durationSec,
  useXff,
  totalRequests: total,
  requestsPerSecond: Number((total / (elapsedMs / 1000)).toFixed(1)),
  statusCounts,
  errorCount: errors.length,
  sampleErrors: errors.slice(0, 5),
  latencyMs: {
    p50: Number(percentile(sorted, 50).toFixed(1)),
    p95: Number(percentile(sorted, 95).toFixed(1)),
    p99: Number(percentile(sorted, 99).toFixed(1)),
    max: Number((sorted[sorted.length - 1] || 0).toFixed(1)),
  },
}, null, 2));
