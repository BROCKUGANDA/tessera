const baseRaw = (process.env['PROD_BASE_URL'] || 'https://tessera.aiazimara.com').replace(/\/$/, '');
let base = baseRaw;
try {
  const u = new URL(base);
  if (!u.protocol.startsWith('http')) throw new Error('protocol');
} catch {
  console.error(`smoke-prod.mjs: PROD_BASE_URL must be a valid http(s) URL (got "${baseRaw.slice(0, 80)}").`);
  process.exit(1);
}
const results = [];

async function check(name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, latencyMs: Date.now() - started, detail });
  } catch (err) {
    results.push({ name, ok: false, latencyMs: Date.now() - started, error: err instanceof Error ? err.message : String(err) });
  }
}

async function request(path, init) {
  return fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(20_000) });
}

await check('health', async () => {
  const res = await request('/api/health');
  const body = await res.json().catch(() => ({}));
  if (res.status !== 200 || body.status !== 'ok' || body.database !== 'connected') {
    throw new Error(`Unexpected health response: HTTP ${res.status} ${JSON.stringify(body)}`);
  }
  return { status: body.status, database: body.database, aiConfigured: body.aiConfigured };
});

await check('public-status', async () => {
  const res = await request('/api/public/status');
  const body = await res.json().catch(() => ({}));
  if (res.status !== 200 || body.overall !== 'operational') throw new Error(`Unexpected status response: HTTP ${res.status} ${JSON.stringify(body)}`);
  return { overall: body.overall, components: (body.components || []).map((c) => `${c.name}:${c.status}`) };
});

await check('openapi', async () => {
  const res = await request('/api/v1/openapi.json');
  const body = await res.json().catch(() => ({}));
  if (res.status !== 200 || !body.openapi) throw new Error(`OpenAPI failed: HTTP ${res.status}`);
  return { openapi: body.openapi, paths: Object.keys(body.paths || {}).length };
});

await check('unsigned-paystack-webhook-rejected', async () => {
  const res = await request('/api/webhooks/paystack', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  if (res.status !== 401) throw new Error(`Expected 401, got HTTP ${res.status}`);
  return { status: res.status };
});

await check('unauthenticated-platform-api-rejected', async () => {
  const res = await request('/api/v1/platform/overview');
  if (res.status !== 401) throw new Error(`Expected 401, got HTTP ${res.status}`);
  return { status: res.status };
});

await check('unauthenticated-scim-rejected', async () => {
  const res = await request('/api/scim/v2/Users');
  if (res.status !== 401) throw new Error(`Expected 401, got HTTP ${res.status}`);
  return { status: res.status };
});

await check('home-and-security-headers', async () => {
  const res = await request('/');
  if (res.status !== 200) throw new Error(`Expected 200, got HTTP ${res.status}`);
  const required = ['strict-transport-security', 'x-content-type-options', 'referrer-policy', 'permissions-policy'];
  const missing = required.filter((h) => !res.headers.get(h));
  if (missing.length > 0) throw new Error(`Missing security headers: ${missing.join(', ')}`);
  return { status: res.status, headers: required };
});

const ok = results.every((r) => r.ok);
console.log(JSON.stringify({ checkedAt: new Date().toISOString(), base, ok, results }, null, 2));
if (!ok) process.exitCode = 1;
