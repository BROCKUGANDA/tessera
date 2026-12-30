import assert from 'node:assert/strict';

const base = (process.argv.find((arg) => arg.startsWith('--base='))?.slice(7) || process.env['COMMERCIAL_VERIFY_BASE'] || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const allowLive = process.argv.includes('--allow-live');
const local = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(base);
if (!local && !allowLive) {
  console.error(`Refusing non-local target ${base}. Pass --allow-live only after explicit owner approval.`);
  process.exit(2);
}

async function call<T>(path: string, init: RequestInit = {}, token?: string): Promise<{ status: number; body: T }> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(`${base}${path}`, { ...init, headers });
  const text = await response.text();
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: response.status, body: body as T };
}

async function main(): Promise<void> {
  const session = await call<{ token?: string; error?: string }>('/api/sandbox/session', {
    method: 'POST',
    body: JSON.stringify({ persona: 'org_admin', tenant: 'org_demo_meridian' }),
  });
  if (session.status !== 200 || !session.body.token) {
    throw new Error(`Sandbox session unavailable (${session.status}): ${session.body.error || 'no token'}`);
  }
  const token = session.body.token;

  const overview = await call<{ plans: Array<{ key: string }>; subscription: { planKey: string; status: string } | null }>('/api/v1/billing/overview', {}, token);
  assert.equal(overview.status, 200);
  const planKeys = overview.body.plans.map((p) => p.key);
  for (const required of ['free', 'professional', 'team', 'enterprise']) {
    assert.ok(planKeys.includes(required), `public catalog missing ${required}`);
  }

  const quote = await call<{ quote: { totalUsd: number; totalSeats: number; planKey: string } }>('/api/v1/billing/quote', {
    method: 'POST',
    body: JSON.stringify({ planKey: 'team', billingCycle: 'annual', currency: 'NGN', extraSeats: 1, addonKeys: ['a2a_relay'] }),
  }, token);
  assert.equal(quote.status, 200);
  assert.ok(quote.body.quote.totalUsd > 0);
  assert.equal(quote.body.quote.totalSeats, 16);

  const idempotencyKey = `verify-commercial-${Date.now()}`;
  const checkoutPayload = { planKey: 'team', billingCycle: 'annual', currency: 'USD', extraSeats: 0, addonKeys: [], channel: 'card', legalName: 'Verification Workspace' };
  const checkout = await call<{ mode: string; reference: string; error?: string }>('/api/v1/billing/checkout/initialize', {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(checkoutPayload),
  }, token);
  assert.equal(checkout.status, 201, checkout.body.error || 'sandbox checkout failed');
  assert.equal(checkout.body.mode, 'sandbox');
  assert.ok(checkout.body.reference.startsWith('TSR-SBX-'));

  const replay = await call<{ reference: string; idempotent?: boolean }>('/api/v1/billing/checkout/initialize', {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(checkoutPayload),
  }, token);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.reference, checkout.body.reference);
  assert.equal(replay.body.idempotent, true);

  const complete = await call<{ invoice?: { invoiceNumber: string } }>('/api/v1/billing/checkout/sandbox-complete', {
    method: 'POST',
    body: JSON.stringify({ reference: checkout.body.reference }),
  }, token);
  assert.ok(complete.status === 200 || complete.status === 201, `sandbox completion failed: ${complete.status}`);

  const credits = await call<{ wallet: { totalBalance: number }; packages: unknown[] }>('/api/v1/billing/credits', {}, token);
  assert.equal(credits.status, 200);
  assert.equal(typeof credits.body.wallet.totalBalance, 'number');

  const invoices = await call<{ invoices: Array<{ invoiceNumber: string }> }>('/api/v1/billing/invoices', {}, token);
  assert.equal(invoices.status, 200);
  assert.ok(invoices.body.invoices.length > 0);

  const cancel = await call<{ subscription: { cancelAtPeriodEnd: boolean } }>('/api/v1/billing/subscription/cancel', {
    method: 'POST',
    body: JSON.stringify({ reason: 'verification run' }),
  }, token);
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.subscription.cancelAtPeriodEnd, true);

  const resume = await call<{ subscription: { cancelAtPeriodEnd: boolean } }>('/api/v1/billing/subscription/resume', { method: 'POST' }, token);
  assert.equal(resume.status, 200);
  assert.equal(resume.body.subscription.cancelAtPeriodEnd, false);

  console.log(JSON.stringify({ ok: true, base, reference: checkout.body.reference, invoice: complete.body.invoice?.invoiceNumber ?? null }, null, 2));
}

main().catch((err) => {
  console.error('Commercial verification failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
