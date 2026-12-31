#!/usr/bin/env node
// Verifies hybrid SSR/CSR delivery:
// - public marketing routes arrive with server-rendered root markup
// - auth/app/org/platform routes arrive as empty CSR shells
// - health and security headers are present
const args = process.argv.slice(2);
const baseArg = args.find((a) => a.startsWith('--base='));
const unknown = args.filter((a) => !a.startsWith('--base='));
if (unknown.length > 0) {
  console.error(`verify-ssr.mjs: unexpected argument(s) ${unknown.join(', ')}; usage: node scripts/verify-ssr.mjs [--base=<url>]`);
  process.exit(1);
}
let base = (baseArg ? baseArg.slice('--base='.length) : process.env['PROD_BASE_URL'] || 'http://127.0.0.1:3000').replace(/\/$/, '');
try {
  const parsed = new URL(base);
  if (!parsed.protocol.startsWith('http')) throw new Error('protocol');
} catch {
  console.error(`verify-ssr.mjs: base must be a valid http(s) URL (got "${base.slice(0, 80)}").`);
  process.exit(1);
}

const failures = [];
let checked = 0;

function check(cond, label, detail) {
  checked += 1;
  if (!cond) failures.push({ label, detail });
}

async function get(path) {
  return fetch(base + path, { redirect: 'manual', headers: { Accept: 'text/html' } });
}

const publicRoutes = ['/', '/product', '/pricing', '/about', '/security', '/security/whitepaper', '/cookies', '/terms', '/refund-policy'];
for (const path of publicRoutes) {
  const res = await get(path);
  const html = await res.text();
  check(res.status === 200, `ssr ${path} status`, `HTTP ${res.status}`);
  check((res.headers.get('content-type') || '').includes('text/html'), `ssr ${path} content-type`, res.headers.get('content-type') || '');
  check(!/<div id="root">\s*<\/div>/.test(html), `ssr ${path} non-empty root`, 'root was empty');
  check(html.includes('Tessera'), `ssr ${path} brand`, 'missing Tessera');
  if (path === '/pricing') check(html.includes('Pricing'), `ssr ${path} pricing copy`, 'missing Pricing');
  if (path === '/pricing') check(html.includes('No-refund policy') && html.includes('non-refundable'), `ssr ${path} no-refund copy`, 'missing no-refund pricing disclosure');
  if (path === '/refund-policy') check(html.includes('No-Refund Policy') && html.includes('non-refundable'), `ssr ${path} refund policy copy`, 'missing refund policy copy');
}

const csrRoutes = ['/auth/sign-in', '/app/home', '/org/overview', '/platform/tenants'];
for (const path of csrRoutes) {
  const res = await get(path);
  const html = await res.text();
  check(res.status === 200, `csr ${path} status`, `HTTP ${res.status}`);
  check((res.headers.get('content-type') || '').includes('text/html'), `csr ${path} content-type`, res.headers.get('content-type') || '');
  check(/<div id="root">\s*<\/div>/.test(html), `csr ${path} empty root`, 'root was not empty');
}

const healthRes = await get('/api/health');
const health = await healthRes.json().catch(() => ({}));
check(healthRes.status === 200, 'health status', `HTTP ${healthRes.status}`);
check(health.status === 'ok' && health.database === 'connected', 'health payload', JSON.stringify(health));

const home = await get('/');
const requiredHeaders = [
  'x-content-type-options',
  'x-frame-options',
  'referrer-policy',
  'permissions-policy',
  'content-security-policy',
  'cross-origin-opener-policy',
  'cross-origin-resource-policy',
  'origin-agent-cluster',
  'x-dns-prefetch-control',
  'x-download-options',
  'x-permitted-cross-domain-policies',
  'x-tessera-api-version',
  'x-tessera-release',
];
if (base.startsWith('https://')) requiredHeaders.push('strict-transport-security');
for (const header of requiredHeaders) {
  check(Boolean(home.headers.get(header)), `home header ${header}`, home.headers.get(header) || 'missing');
}

const versionRes = await get('/api/version');
const version = await versionRes.json().catch(() => ({}));
check(versionRes.status === 200, 'version status', `HTTP ${versionRes.status}`);
check(version.apiVersion === 'v1', 'version payload', JSON.stringify(version));

console.log(JSON.stringify({ ok: failures.length === 0, base, checked, failureCount: failures.length, failures: failures.slice(0, 40) }, null, 2));
process.exit(failures.length === 0 ? 0 : 1);
