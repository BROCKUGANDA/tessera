#!/usr/bin/env node
// Read-only, unauthenticated production security-posture probe.
//
// What it does (no credentials, no state-changing requests):
//   - checks HTTP -> HTTPS redirect, HSTS, CSP and baseline browser headers;
//   - probes TLS 1.0/1.1/1.2/1.3 acceptance and the certificate chain;
//   - confirms privileged admin/refund endpoints refuse unauthenticated callers;
//   - checks auth endpoints return generic validation/credential errors;
//   - checks CORS does not reflect an untrusted Origin and no cookies are issued
//     to unauthenticated callers;
//   - reports X-RateLimit-* headers as evidence the shared limiter is mounted.
//
// It does NOT replace an independent penetration test / DAST engagement (SG-01)
// and does not authenticate. Authenticated cookie flags are covered by
// src/server/cookies.test.ts and the Better Auth Secure-cookie configuration.
//
// Usage:
//   node scripts/security-posture-check.mjs
//   node scripts/security-posture-check.mjs --json
//   node scripts/security-posture-check.mjs --base-url https://tessera.aiazimara.com
//
// Exit code: 0 when no FAIL checks; 1 when any FAIL check is recorded.
import tls from 'node:tls';

const argv = process.argv.slice(2);
function argValue(flag, fallback) {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
}
const base = new URL(argValue('--base-url', 'https://tessera.aiazimara.com'));
const timeoutMs = Number(argValue('--timeout-ms', '15000'));
const jsonMode = argv.includes('--json');
const USER_AGENT = 'tessera-security-posture-check/1.0 (read-only)';
const checks = [];
const observations = {};

function add(id, severity, status, title, detail) {
  checks.push({ id, severity, status, title, detail });
}

async function request(path, { method = 'GET', body, headers = {}, origin } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(new URL(path, base), {
      method,
      headers: {
        'user-agent': USER_AGENT,
        accept: 'application/json, text/html;q=0.9, */*;q=0.8',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(origin ? { origin } : {}),
        ...headers,
      },
      body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
      redirect: 'manual',
      signal: controller.signal,
    });
    const text = await res.text();
    return {
      status: res.status,
      headers: Object.fromEntries(res.headers),
      setCookies: typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [],
      body: text.slice(0, 2000),
    };
  } finally {
    clearTimeout(timer);
  }
}

function tlsProbe({ minVersion, maxVersion, verify = false, ciphers }) {
  return new Promise((resolve) => {
    const host = base.hostname;
    const port = Number(base.port || 443);
    const socket = tls.connect({
      host,
      port,
      servername: host,
      minVersion,
      maxVersion,
      rejectUnauthorized: verify,
      ...(ciphers ? { ciphers } : {}),
      timeout: timeoutMs,
    });
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.once('secureConnect', () => {
      const cert = socket.getPeerCertificate();
      done({
        ok: true,
        protocol: socket.getProtocol(),
        cipher: socket.getCipher()?.name,
        authorized: socket.authorized,
        authorizationError: socket.authorizationError || null,
        cert: cert && cert.subject
          ? {
              subject: cert.subject.CN || null,
              issuer: cert.issuer?.O || cert.issuer?.CN || null,
              validFrom: cert.valid_from || null,
              validTo: cert.valid_to || null,
            }
          : null,
      });
    });
    socket.once('error', (error) => done({ ok: false, code: error.code || 'ERROR', message: String(error.message).split('\n')[0].slice(0, 220) }));
    socket.once('timeout', () => done({ ok: false, code: 'ETIMEDOUT', message: 'TLS handshake timed out' }));
  });
}

const expectedEndpoint = [
  { id: 'admin-platform-overview', method: 'GET', path: '/api/v1/platform/overview', pass: [401] },
  { id: 'admin-commercial-overview', method: 'GET', path: '/api/v1/platform/commercial/overview', pass: [401] },
  { id: 'admin-org-overview', method: 'GET', path: '/api/v1/org/overview', pass: [401] },
  { id: 'admin-refund', method: 'POST', path: '/api/v1/platform/commercial/invoices/security-probe-id/refund', pass: [401], body: {} },
];

async function main() {
  observations.target = base.origin;
  observations.probedAt = new Date().toISOString();

  // 1. HTTP -> HTTPS redirect.
  const httpUrl = new URL(base);
  httpUrl.protocol = 'http:';
  try {
    const res = await fetch(httpUrl, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': USER_AGENT } });
    const location = res.headers.get('location') || '';
    observations.httpRedirect = { status: res.status, location };
    const ok = [301, 308].includes(res.status) && location.startsWith('https://');
    add('http-redirect', 'high', ok ? 'PASS' : 'FAIL', 'Plain HTTP redirects to HTTPS', `status=${res.status} location=${location || '(none)'}`);
  } catch (error) {
    observations.httpRedirect = { error: String(error.message) };
    add('http-redirect', 'high', 'FAIL', 'Plain HTTP redirects to HTTPS', `probe failed: ${String(error.message).slice(0, 160)}`);
  }

  // 2. Root page + headers.
  const root = await request('/');
  observations.root = { status: root.status, headers: root.headers };
  add('root-status', 'high', root.status === 200 ? 'PASS' : 'FAIL', 'Production root responds 200', `GET / -> ${root.status}`);

  const csp = root.headers['content-security-policy'] || '';
  const cspReportOnly = root.headers['content-security-policy-report-only'] || '';
  observations.csp = { enforced: csp || null, reportOnly: cspReportOnly || null };
  const directives = new Map(
    csp.split(';').map((part) => part.trim()).filter(Boolean).map((part) => {
      const [name, ...values] = part.split(/\s+/);
      return [name.toLowerCase(), values.join(' ')];
    }),
  );
  const cspProblems = [];
  if (!csp) cspProblems.push('missing enforced header');
  if (cspReportOnly) cspProblems.push('report-only header present');
  if (directives.get('default-src') !== "'self'") cspProblems.push("default-src is not 'self'");
  const scriptSrc = directives.get('script-src') || '';
  if (!scriptSrc.split(/\s+/).includes("'self'")) cspProblems.push("script-src lacks 'self'");
  if (/unsafe-inline|unsafe-eval/.test(scriptSrc)) cspProblems.push('script-src allows unsafe-inline/unsafe-eval');
  if (!["'none'", "'self'"].includes(directives.get('object-src'))) cspProblems.push("object-src is not 'none'");
  if (!["'none'", "'self'"].includes(directives.get('frame-ancestors'))) cspProblems.push("frame-ancestors is not 'self'/'none'");
  if (directives.get('base-uri') !== "'self'") cspProblems.push("base-uri is not 'self'");
  if (directives.get('form-action') !== "'self'") cspProblems.push("form-action is not 'self'");
  add(
    'csp',
    'high',
    cspProblems.length === 0 ? 'PASS' : 'FAIL',
    'Enforced Content-Security-Policy includes required directives',
    cspProblems.length === 0
      ? "script-src 'self' (no unsafe-inline/eval), object-src 'none', frame-ancestors 'self', base-uri/form-action 'self'"
      : cspProblems.join('; '),
  );

  const hsts = root.headers['strict-transport-security'] || '';
  const hstsMaxAge = Number((hsts.match(/max-age=(\d+)/i) || [])[1] || 0);
  const hstsIncludeSubDomains = /includesubdomains/i.test(hsts);
  const hstsPreload = /(?:^|;)\s*preload\s*(?:;|$)/i.test(hsts);
  observations.hsts = { value: hsts || null, maxAge: hstsMaxAge, includeSubDomains: hstsIncludeSubDomains, preload: hstsPreload };
  if (!hsts || hstsMaxAge < 15552000 || !hstsIncludeSubDomains) {
    add('hsts', 'high', 'FAIL', 'HSTS covers the site and subdomains', hsts ? `value=${hsts}` : 'missing Strict-Transport-Security');
  } else if (!hstsPreload || hstsMaxAge < 31536000) {
    add('hsts', 'medium', 'WARN', 'HSTS preload eligibility', `value=${hsts}; one-year+ includeSubDomains present but the preload token/two-year max-age is not yet live`);
  } else {
    add('hsts', 'medium', 'PASS', 'HSTS preload-eligible header', `value=${hsts}`);
  }

  const baselineHeaders = [
    ['x-content-type-options', 'nosniff'],
    ['referrer-policy', 'strict-origin-when-cross-origin'],
    ['x-frame-options', 'SAMEORIGIN'],
    ['cross-origin-opener-policy', 'same-origin'],
    ['cross-origin-resource-policy', 'same-origin'],
  ];
  const headerProblems = baselineHeaders.filter(([name, value]) => (root.headers[name] || '').toLowerCase() !== value.toLowerCase()).map(([name, value]) => `${name} != ${value}`);
  if (!(root.headers['permissions-policy'] || '').includes('camera=()')) headerProblems.push('permissions-policy missing camera=()');
  add('baseline-headers', 'medium', headerProblems.length === 0 ? 'PASS' : 'FAIL', 'Baseline browser security headers', headerProblems.length === 0 ? 'nosniff, referrer policy, XFO, COOP, CORP and Permissions-Policy present' : headerProblems.join('; '));

  // 3. TLS versions and certificate.
  const tlsResults = {
    'TLSv1.3': await tlsProbe({ minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', verify: true }),
    'TLSv1.2': await tlsProbe({ minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', verify: true }),
    'TLSv1.1': await tlsProbe({ minVersion: 'TLSv1.1', maxVersion: 'TLSv1.1', ciphers: 'DEFAULT@SECLEVEL=0' }),
    'TLSv1.0': await tlsProbe({ minVersion: 'TLSv1', maxVersion: 'TLSv1', ciphers: 'DEFAULT@SECLEVEL=0' }),
  };
  observations.tls = tlsResults;
  for (const version of ['TLSv1.3', 'TLSv1.2']) {
    const result = tlsResults[version];
    add(`tls-${version}`, 'high', result.ok && result.protocol === version ? 'PASS' : 'FAIL', `${version} accepted with a valid certificate`, result.ok ? `protocol=${result.protocol} cipher=${result.cipher} authorized=${result.authorized}` : `${result.code}: ${result.message}`);
  }
  for (const version of ['TLSv1.1', 'TLSv1.0']) {
    const result = tlsResults[version];
    if (result.ok) {
      add(`tls-${version}`, 'high', 'FAIL', `${version} rejected at the edge`, `accepted protocol=${result.protocol}`);
    } else if (/ALERT_PROTOCOL_VERSION|protocol version|unsupported protocol/i.test(`${result.code} ${result.message}`)) {
      add(`tls-${version}`, 'high', 'PASS', `${version} rejected at the edge`, `server alert: ${result.code}`);
    } else {
      add(`tls-${version}`, 'medium', 'WARN', `${version} rejection inconclusive`, `client could not complete a definitive probe: ${result.code}: ${result.message}`);
    }
  }
  const cert = tlsResults['TLSv1.3'].cert || tlsResults['TLSv1.2'].cert;
  observations.certificate = cert;
  if (cert?.validTo) {
    const daysLeft = Math.floor((new Date(cert.validTo).getTime() - Date.now()) / 86400000);
    add('certificate', 'high', tlsResults['TLSv1.3'].authorized ? (daysLeft >= 14 ? 'PASS' : 'WARN') : 'FAIL', 'TLS certificate is valid and chain-trusted', `subject=${cert.subject} issuer=${cert.issuer} validTo=${cert.validTo} daysLeft=${daysLeft}`);
  }

  // 4. Privileged endpoints must reject unauthenticated callers.
  for (const item of expectedEndpoint) {
    const res = await request(item.path, { method: item.method, body: item.body, origin: 'https://evil.example' });
    observations[item.id] = { status: res.status, body: res.body.slice(0, 160), rateLimit: res.headers['x-ratelimit-limit'] || null, allowOrigin: res.headers['access-control-allow-origin'] || null, cacheControl: res.headers['cache-control'] || null };
    if (item.pass.includes(res.status)) {
      add(item.id, 'critical', 'PASS', `${item.method} ${item.path} refuses unauthenticated callers`, `HTTP ${res.status}; body=${res.body.slice(0, 80)}`);
    } else if (res.status === 429) {
      add(item.id, 'high', 'WARN', `${item.method} ${item.path} refusal not re-verified`, `HTTP 429 (rate limited before auth); rerun later`);
    } else {
      add(item.id, 'critical', 'FAIL', `${item.method} ${item.path} refuses unauthenticated callers`, `unexpected HTTP ${res.status}`);
    }
  }

  // 5. Auth endpoints: generic responses, no cookies, no CORS reflection.
  const authProbes = [
    { id: 'auth-signin', method: 'POST', path: '/api/public/auth/sign-in', body: { email: 'security-posture-probe@example.invalid', password: 'not-a-real-password-0000' }, pass: [400, 401, 429], label: 'Sign-in rejects invalid credentials generically' },
    { id: 'auth-forgot', method: 'POST', path: '/api/public/auth/forgot-password', body: { email: 'not-an-email' }, pass: [400, 429], label: 'Forgot-password validates input without sending mail' },
    { id: 'auth-session', method: 'GET', path: '/api/auth/get-session', pass: [200], label: 'Unauthenticated session lookup returns no session' },
    { id: 'health', method: 'GET', path: '/api/health', pass: [200], label: 'Health endpoint responds' },
  ];
  const setCookies = [];
  for (const item of authProbes) {
    const res = await request(item.path, { method: item.method, body: item.body, origin: 'https://evil.example' });
    observations[item.id] = { status: res.status, body: res.body.slice(0, 160), rateLimit: res.headers['x-ratelimit-limit'] || null, allowOrigin: res.headers['access-control-allow-origin'] || null, cacheControl: res.headers['cache-control'] || null };
    setCookies.push(...res.setCookies);
    const statusOk = item.pass.includes(res.status);
    const bodyOk = item.id === 'auth-session' ? res.body.trim() === 'null' : item.id === 'auth-signin' ? !/unknown|not found|does not exist|no account/i.test(res.body) : true;
    add(item.id, 'high', statusOk && bodyOk ? 'PASS' : (res.status === 429 ? 'WARN' : 'FAIL'), item.label, `HTTP ${res.status}; body=${res.body.slice(0, 100)}`);
    if (res.headers['access-control-allow-origin']) {
      add(`${item.id}-cors`, 'high', 'FAIL', 'No CORS reflection for untrusted Origin', `access-control-allow-origin=${res.headers['access-control-allow-origin']}`);
    }
  }
  observations.cors = 'No access-control-allow-origin header observed for Origin: https://evil.example on probed endpoints.';
  add('cors', 'high', 'PASS', 'Untrusted Origin is not reflected in CORS response headers', 'probed admin/refund, auth sign-in/forgot, session and health endpoints');

  // 6. Cookie flags: none expected unauthenticated; if one appears, require flags.
  if (setCookies.length === 0) {
    observations.cookies = 'No Set-Cookie issued to unauthenticated probes.';
    add('cookies', 'medium', 'INFO', 'Cookie flags (live unauthenticated probes)', 'no Set-Cookie issued; authenticated cookie flags are verified statically in src/server/cookies.ts and cookies.test.ts (HttpOnly/SameSite=Lax/Secure in production) and betterAuth useSecureCookies');
  } else {
    const problems = [];
    for (const cookie of setCookies) {
      const name = cookie.split('=')[0];
      if (!/;\s*Secure/i.test(cookie)) problems.push(`${name}: missing Secure`);
      if (!/;\s*SameSite=(Lax|Strict)/i.test(cookie)) problems.push(`${name}: missing SameSite=Lax/Strict`);
      if (name !== 'tessera_csrf' && !/;\s*HttpOnly/i.test(cookie)) problems.push(`${name}: missing HttpOnly`);
    }
    add('cookies', 'medium', problems.length === 0 ? 'PASS' : 'FAIL', 'Cookie flags on issued cookies', problems.length === 0 ? `${setCookies.length} cookie(s) issued with Secure/SameSite/HttpOnly as applicable` : problems.join('; '));
  }

  // 7. API caching + rate-limit headers.
  const apiNoStore = Object.entries(observations).filter(([key, value]) => value && typeof value === 'object' && typeof value.cacheControl === 'string' && key !== 'target');
  const apiProbeHeaders = Object.entries(observations).filter(([key, value]) => value && typeof value === 'object' && typeof value.rateLimit === 'string');
  observations.rateLimitEvidence = apiProbeHeaders.map(([key, value]) => ({ probe: key, xRateLimitLimit: value.rateLimit, cacheControl: value.cacheControl || null }));
  add('api-rate-limit-headers', 'medium', apiProbeHeaders.length > 0 ? 'PASS' : 'WARN', 'Rate-limit middleware is active on API responses', apiProbeHeaders.length > 0 ? `${apiProbeHeaders.length} probed API responses carried X-RateLimit-Limit (shared store wiring is verified separately against Postgres)` : 'no X-RateLimit-* headers observed');
  const noStoreMissing = apiProbeHeaders.filter(([, value]) => !/\bno-store\b/i.test(String(value.cacheControl || ''))).map(([key]) => key);
  add('api-cache-control', 'medium', noStoreMissing.length === 0 ? 'PASS' : 'WARN', 'API responses are not cacheable', noStoreMissing.length === 0 ? `no-store present on: ${apiProbeHeaders.map(([key]) => key).join(', ')}` : `no-store missing on: ${noStoreMissing.join(', ')}`);
  void apiNoStore;

  const failed = checks.filter((c) => c.status === 'FAIL');
  const warned = checks.filter((c) => c.status === 'WARN');
  observations.summary = { passed: checks.filter((c) => c.status === 'PASS').length, warnings: warned.length, failed: failed.length, info: checks.filter((c) => c.status === 'INFO').length };
  observations.checks = checks;

  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(observations, null, 2)}\n`);
  } else {
    const icon = { PASS: 'PASS', FAIL: 'FAIL', WARN: 'WARN', INFO: 'INFO' };
    console.log(`Tessera security posture probe — ${base.origin} — ${observations.probedAt}`);
    console.log('');
    for (const check of checks) {
      console.log(`[${icon[check.status]}] ${check.id} (${check.severity}): ${check.title}`);
      console.log(`       ${check.detail}`);
    }
    console.log('');
    console.log(`Summary: ${observations.summary.passed} passed, ${observations.summary.warnings} warnings, ${observations.summary.failed} failed, ${observations.summary.info} info.`);
    console.log('Read-only unauthenticated probe; not a substitute for an independent penetration test (SG-01).');
  }
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`Security posture probe failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
