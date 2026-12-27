#!/usr/bin/env node
// Comprehensive view + API + production-header smoke check.
// Usage: node scripts/smoke-views.mjs --base=http://127.0.0.1:3218 --prod
// Boot the server with ALLOW_SANDBOX=true to exercise the sandbox persona flows;
// without it (default off) the suite asserts the disabled DEMO_DISABLED responses.
const argvFlags = process.argv.slice(2);
const positional = argvFlags.filter((a) => !a.startsWith('--'));
if (positional.length > 0) {
  console.error(`smoke-views.mjs: unexpected argument(s) ${positional.join(', ')}; usage: node scripts/smoke-views.mjs [--base=<url>] [--prod]`);
  process.exit(1);
}
const unknownFlags = argvFlags.filter((a) => a.startsWith('--') && a !== '--prod' && !a.startsWith('--base='));
if (unknownFlags.length > 0) {
  console.error(`smoke-views.mjs: unknown flag(s) ${unknownFlags.join(', ')}; usage: node scripts/smoke-views.mjs [--base=<url>] [--prod]`);
  process.exit(1);
}
const baseArg = argvFlags.find((a) => a.startsWith('--base='));
let base = (baseArg ? baseArg.slice('--base='.length) : process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
try {
  const parsedBase = new URL(base);
  if (!parsedBase.protocol.startsWith('http')) throw new Error('protocol');
} catch {
  console.error(`smoke-views.mjs: --base must be a valid http(s) URL (got "${base.slice(0, 80)}").`);
  process.exit(1);
}
const prod = argvFlags.includes('--prod');

const publicViews = [
  '/', '/product', '/how-it-works', '/for-investors', '/for-founders', '/for-enterprise',
  '/for-communities', '/for-talent', '/trust', '/security', '/integrations', '/pricing',
  '/about', '/privacy', '/terms', '/contact', '/request-demo', '/status', '/changelog',
  '/checkout?plan=team&cycle=annual&currency=USD',
];
const authViews = [
  '/auth/sign-in', '/auth/sign-up', '/auth/verify', '/auth/recover', '/auth/reset',
  '/auth/invitation', '/auth/sso-complete', '/auth/mfa', '/auth/complete-profile',
];
const appViews = [
  '/dashboard', '/app', '/app/home', '/app/intentions', '/app/discover', '/app/matches', '/app/network',
  '/app/introductions', '/app/relationships', '/app/opportunities', '/app/agent', '/app/integrations',
  '/app/analytics', '/app/extensions', '/app/profile', '/app/privacy', '/app/notifications', '/app/settings',
  '/app/templates', '/app/meetings', '/app/tasks', '/app/events', '/app/referrals',
];
const orgViews = [
  '/org', '/org/overview', '/org/members', '/org/policies', '/org/audit', '/org/billing',
  '/org/security', '/org/compliance', '/org/developers', '/org/checkout',
];
const platformViews = ['/platform', '/platform/tenants', '/platform/costs', '/platform/requests', '/platform/health', '/platform/security'];
const staticAssets = [
  '/favicon.svg', '/favicon-32.png', '/apple-touch-icon.png', '/og-image.png', '/llms.txt',
  '/robots.txt', '/sitemap.xml', '/site.webmanifest',
];

const requiredHeaders = [
  'x-content-type-options', 'x-frame-options', 'referrer-policy', 'permissions-policy',
  'content-security-policy', 'cross-origin-opener-policy', 'cross-origin-resource-policy',
  'origin-agent-cluster', 'x-dns-prefetch-control', 'x-download-options', 'x-permitted-cross-domain-policies',
];
if (prod) requiredHeaders.push('strict-transport-security');

const failures = [];
let checked = 0;

function check(cond, label, detail) {
  checked += 1;
  if (!cond) failures.push({ label, detail });
}

function checkHeaders(label, res) {
  for (const header of requiredHeaders) {
    const value = res.headers.get(header);
    check(Boolean(value), `${label} header ${header}`, value || 'missing');
  }
}

async function get(path, init) {
  const res = await fetch(base + path, { redirect: 'manual', ...init });
  return res;
}

// 1. HTML views return 200 HTML and security headers.
for (const path of [...publicViews, ...authViews, ...appViews, ...orgViews, ...platformViews]) {
  const res = await get(path, { headers: { Accept: 'text/html' } });
  const text = await res.text();
  check(res.status === 200, `view ${path}`, `HTTP ${res.status}`);
  check((res.headers.get('content-type') || '').includes('text/html'), `view ${path} content-type`, res.headers.get('content-type') || '');
  check(text.includes('<div id="root">'), `view ${path} shell`, 'missing root');
  checkHeaders(`view ${path}`, res);
}

// 2. Static assets return 200 and security headers.
for (const path of staticAssets) {
  const res = await get(path);
  await res.arrayBuffer();
  check(res.status === 200, `asset ${path}`, `HTTP ${res.status}`);
  checkHeaders(`asset ${path}`, res);
}

// 3. Public API + error paths + headers.
for (const path of ['/api/health', '/api/public/status', '/api/v1/openapi.json']) {
  const res = await get(path);
  await res.arrayBuffer();
  check(res.status === 200, `api ${path}`, `HTTP ${res.status}`);
  checkHeaders(`api ${path}`, res);
}
{
  const res = await get('/api/v1/me');
  await res.arrayBuffer();
  check(res.status === 401, 'api /me unauthenticated', `HTTP ${res.status}`);
  checkHeaders('api /me 401', res);
}
{
  const res = await get('/api/does-not-exist');
  await res.arrayBuffer();
  check(res.status === 404, 'api 404', `HTTP ${res.status}`);
  checkHeaders('api 404', res);
}
{
  const res = await get('/api/auth/login');
  await res.arrayBuffer();
  check(res.status === 404, 'removed external auth API route', `HTTP ${res.status}`);
}

// 4. Sandbox auth + core workbench + RBAC gates.
// The demonstration sandbox preview is OFF by default (ALLOW_SANDBOX unset or
// not exactly 'true'): boot the server with ALLOW_SANDBOX=true to exercise the
// sandbox persona flows below; with it disabled the suite asserts the
// disabled DEMO_DISABLED responses instead.
{
  const res = await get('/api/sandbox/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ persona: 'org_admin' }),
  });
  const data = await res.json().catch(() => ({}));
  const sandboxDisabled = res.status !== 200 || !data.token;
  if (sandboxDisabled) {
    check(
      [401, 403, 410].includes(res.status) && String(data.code || '').includes('DEMO_DISABLED'),
      'sandbox session disabled',
      `HTTP ${res.status} ${JSON.stringify(data).slice(0, 120)}`,
    );
    const bearerDisabled = await get('/api/v1/me', {
      headers: { Authorization: `Bearer sbx.invalid` },
    });
    await bearerDisabled.arrayBuffer();
    check(bearerDisabled.status === 401, 'sandbox token path disabled', `HTTP ${bearerDisabled.status}`);
  } else {
  check(res.status === 200 && Boolean(data.token), 'sandbox session', `HTTP ${res.status}`);
  const auth = { Authorization: `Bearer ${data.token}` };
  for (const path of [
    '/api/v1/me', '/api/v1/home', '/api/v1/org/overview', '/api/v1/billing/overview',
    '/api/v1/intents', '/api/v1/discover', '/api/v1/matches', '/api/v1/network',
    '/api/v1/introductions', '/api/v1/agents', '/api/v1/relationships', '/api/v1/opportunities',
    '/api/v1/notifications', '/api/v1/analytics', '/api/v1/templates', '/api/v1/meetings',
    '/api/v1/tasks', '/api/v1/events', '/api/v1/referrals', '/api/v1/privacy/overview',
    '/api/v1/extensions/usage-summary',
  ]) {
    const r = await get(path, { headers: auth });
    await r.arrayBuffer();
    check(r.status === 200, `sandbox api ${path}`, `HTTP ${r.status}`);
    checkHeaders(`sandbox api ${path}`, r);
  }
  const platform = await get('/api/v1/platform/overview', { headers: auth });
  await platform.arrayBuffer();
  check(platform.status === 403, 'org_admin blocked from platform API', `HTTP ${platform.status}`);
  const costsBlocked = await get('/api/v1/platform/costs', { headers: auth });
  await costsBlocked.arrayBuffer();
  check(costsBlocked.status === 403, 'org_admin blocked from platform costs API', `HTTP ${costsBlocked.status}`);
  const platformTokenRes = await get('/api/sandbox/role', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ persona: 'platform_admin' }),
  });
  const platformToken = await platformTokenRes.json().catch(() => ({}));
  const p = await get('/api/v1/platform/overview', { headers: { Authorization: `Bearer ${platformToken.token}` } });
  await p.arrayBuffer();
  check(p.status === 200, 'platform_admin platform API', `HTTP ${p.status}`);
  const pc = await get('/api/v1/platform/costs', { headers: { Authorization: `Bearer ${platformToken.token}` } });
  const pcBody = await pc.json().catch(() => ({}));
  check(pc.status === 200 && typeof pcBody.mrrUsd === 'number' && Array.isArray(pcBody.plans), 'platform_admin platform costs API', `HTTP ${pc.status}`);
  const memberTokenRes = await get('/api/sandbox/role', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ persona: 'member' }),
  });
  const memberToken = await memberTokenRes.json().catch(() => ({}));
  const m = await get('/api/v1/org/overview', { headers: { Authorization: `Bearer ${memberToken.token}` } });
  await m.arrayBuffer();
  check(m.status === 403, 'member blocked from org API', `HTTP ${m.status}`);
  }
}

console.log(JSON.stringify({ ok: failures.length === 0, base, prod, checked, failureCount: failures.length, failures: failures.slice(0, 40) }, null, 2));
process.exit(failures.length === 0 ? 0 : 1);
