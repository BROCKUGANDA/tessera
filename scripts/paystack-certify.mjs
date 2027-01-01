#!/usr/bin/env node
// WP2 Paystack test-mode lifecycle certification harness.
//
// Exercises the real Paystack test-mode API against a staging Tessera
// deployment configured with `sk_test…` keys and records per-cell evidence for
// the S5 certification matrix. It refuses live keys by construction, never
// prints or stores secrets/references/emails, and never reports a
// dashboard-assisted step as passed.
//
// Prerequisites (see docs/commercial-readiness/evidence/commercial/wp2_provider_lifecycle_certification.md):
//   PAYSTACK_SECRET_KEY        test-mode secret key (sk_test…) of the staging account
//   PAYSTACK_WEBHOOK_SECRET    optional whsec_ signing secret (used to re-sign replays)
//   TESSERA_STAGING_URL        base URL of the staging Tessera deployment with test keys
//   TESSERA_STAGING_TOKEN      org_admin bearer token for a NON-sandbox staging workspace
//   TESSERA_CERTIFY_DB_URL     optional read-only Postgres URL for staging row assertions
//
// Usage:
//   node scripts/paystack-certify.mjs --plan
//   node scripts/paystack-certify.mjs --out <path> [--timeout-ms 20000]
//   node scripts/paystack-certify.mjs --reference <completed-test-reference>
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertEvidenceSafe,
  buildEvidence,
  certifyModeGuard,
  createCells,
  formatCellLines,
  recordCell,
  redactReference,
  scrubText,
  signPaystackWebhookReplay,
  summarizeCells,
  CERTIFY_CELLS,
} from './lib/paystackCertify.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flagValue = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 && index + 1 < argv.length ? argv[index + 1] : null;
};

const USAGE = `Usage:
  node scripts/paystack-certify.mjs --plan
  node scripts/paystack-certify.mjs [--out <evidence.json>] [--reference <test-reference>] [--timeout-ms 20000]

Required env for a run: PAYSTACK_SECRET_KEY (sk_test…), TESSERA_STAGING_URL, TESSERA_STAGING_TOKEN.
Optional env: PAYSTACK_WEBHOOK_SECRET, TESSERA_CERTIFY_DB_URL, TESSERA_CERTIFY_PLAN (default team), TESSERA_CERTIFY_CYCLE (default annual).`;

if (argv.includes('--help') || argv.includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}

if (argv.includes('--plan')) {
  console.log('WP2 Paystack test-mode certification cells (no requests made):');
  for (const cell of CERTIFY_CELLS) console.log(`${cell.id}  ${cell.title}`);
  process.exit(0);
}

const secret = (process.env['PAYSTACK_SECRET_KEY'] || '').trim();
const guard = certifyModeGuard(secret);
if (!guard.allowed) {
  console.error(`BLOCKED: ${guard.reason} No requests were made and no evidence file was written.`);
  process.exit(2);
}

const baseUrl = (process.env['TESSERA_STAGING_URL'] || '').trim().replace(/\/+$/, '');
const stagingToken = (process.env['TESSERA_STAGING_TOKEN'] || '').trim();
if (!baseUrl || !stagingToken) {
  console.error('BLOCKED: TESSERA_STAGING_URL and TESSERA_STAGING_TOKEN are required for a test-mode certification run. No requests were made and no evidence file was written.');
  process.exit(2);
}

const apiBase = (process.env['PAYSTACK_API_BASE'] || 'https://api.paystack.co').replace(/\/+$/, '');
const webhookSigningSecret = (process.env['PAYSTACK_WEBHOOK_SECRET'] || '').trim();
const dbUrl = (process.env['TESSERA_CERTIFY_DB_URL'] || '').trim();
const planKey = (process.env['TESSERA_CERTIFY_PLAN'] || 'team').trim();
const billingCycle = (process.env['TESSERA_CERTIFY_CYCLE'] || 'annual').trim();
const timeoutMs = Math.max(5000, Number(flagValue('--timeout-ms') || 20000));
const referenceArg = (flagValue('--reference') || '').trim();
const outPath = path.resolve(root, flagValue('--out') || 'docs/commercial-readiness/evidence/commercial/wp2-paystack-test-certification.json');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waitSeconds = Math.round(timeoutMs / 1000);

async function jsonFetch(url, init = {}) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(20000) });
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  return { status: response.status, ok: response.ok, body };
}

async function paystack(method, apiPath, body) {
  return jsonFetch(`${apiBase}${apiPath}`, {
    method,
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function staging(method, route, body) {
  return jsonFetch(`${baseUrl}${route}`, {
    method,
    headers: { Authorization: `Bearer ${stagingToken}`, 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

let dbClient = null;
async function dbQuery(sql, params) {
  if (!dbUrl) return null;
  if (!dbClient) {
    const pg = await import('pg');
    dbClient = new pg.default.Client({
      connectionString: dbUrl,
      ssl: /sslmode=require/i.test(dbUrl) ? { rejectUnauthorized: false } : undefined,
    });
    await dbClient.connect();
  }
  const result = await dbClient.query(sql, params);
  return result.rows;
}

async function waitForRows(sql, params, predicate) {
  const deadline = Date.now() + timeoutMs;
  let rows = [];
  for (;;) {
    rows = await dbQuery(sql, params);
    if (rows === null) return null;
    if (rows.length > 0 && predicate(rows)) return rows;
    if (Date.now() >= deadline) return rows;
    await sleep(1000);
  }
}

async function chargeSavedCard({ authorizationCode, email, amountMinor, currency, reference }) {
  return paystack('POST', '/transaction/charge_authorization', {
    authorization_code: authorizationCode,
    email,
    amount: amountMinor,
    currency,
    reference,
  });
}

async function waitForWebhookEvent(eventType, reference, acceptStatuses) {
  return waitForRows(
    `SELECT status FROM webhook_events
      WHERE event_type = $1 AND payload_summary LIKE '%' || $2 || '%'
      ORDER BY created_at DESC LIMIT 1`,
    [eventType, reference],
    (rows) => acceptStatuses.includes(rows[0]?.status),
  );
}

async function subscriptionState(customerCode) {
  if (!customerCode) return null;
  const rows = await dbQuery(
    `SELECT status, cancel_at_period_end, paystack_subscription_code
       FROM subscriptions WHERE paystack_customer_code = $1 LIMIT 1`,
    [customerCode],
  );
  return rows && rows.length ? rows[0] : null;
}

function subscriptionCodeFrom(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  return value.split('|')[0].trim();
}

async function fetchProviderSubscription(code) {
  const result = await paystack('GET', `/subscription/${encodeURIComponent(code)}`);
  const data = result.body?.data || null;
  const providerStatus = typeof data?.status === 'string' ? data.status.toLowerCase() : null;
  return {
    ok: result.status === 200 && result.body?.status === true && Boolean(data),
    httpStatus: result.status,
    providerStatus,
    message: result.body?.message || null,
  };
}

async function replayChargeSuccess(providerTransaction) {
  const payload = JSON.stringify({ event: 'charge.success', data: providerTransaction });
  const headers = signPaystackWebhookReplay(payload, { webhookSigningSecret, secretKey: secret });
  return jsonFetch(`${baseUrl}/api/webhooks/paystack`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: payload,
  });
}

const cells = createCells();
let exitCode = 0;

const MANUAL_DETAILS = {
  'S5-07': 'Requires a real failed renewal or invoice.payment_failed webhook in Paystack test mode (dashboard-assisted). Scripted dunning is covered in-repo by lifecycleDunning.db.test.ts.',
  'S5-11': 'Paystack test mode cannot be asked by API to open a dispute; create it from the Paystack test dashboard and observe charge.dispute.create.',
  'S5-12': 'Resolve the test-mode dispute in the Paystack test dashboard and observe charge.dispute.resolve (lost/won).',
  'S5-14': 'Record payout/settlement timing from the Paystack test dashboard for the test transaction.',
};

function markCells(ids, status, detail) {
  for (const id of ids) {
    const cell = cells.find((entry) => entry.id === id);
    if (cell && cell.status === 'not-run') recordCell(cells, id, status, detail);
  }
}

function markManual(ids, detail) {
  markCells(ids, 'manual-required', detail);
}

function finish() {
  const summary = summarizeCells(cells);
  if (summary.hasFailures) exitCode = 1;
  console.log('');
  for (const line of formatCellLines(cells)) console.log(line);
  console.log('');
  const evidence = buildEvidence({
    ranAt: new Date().toISOString(),
    keyKind: 'test',
    stagingHost: baseUrl,
    cells,
  });
  assertEvidenceSafe(evidence);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(`Evidence written: ${path.relative(root, outPath)}`);
  console.log(`Summary: ${JSON.stringify(summary.counts)}`);
  return exitCode;
}

async function verifyAndSettle(reference) {
  const providerVerify = await paystack('GET', `/transaction/verify/${encodeURIComponent(reference)}`);
  const providerTx = providerVerify.body?.data || null;
  if (providerVerify.status !== 200 || providerTx?.status !== 'success') {
    recordCell(cells, 'S5-02', 'failed', `Paystack verify for the supplied reference did not return success (HTTP ${providerVerify.status}, status ${providerTx?.status || 'unknown'}).`);
    markCells(
      CERTIFY_CELLS.map((cell) => cell.id).filter((id) => !['S5-01', 'S5-02'].includes(id)),
      'not-run',
      'Skipped: the supplied test reference is not a successful test-mode payment.',
    );
    return null;
  }

  const verify = await staging('POST', '/api/v1/billing/checkout/verify', { reference });
  const verifyTx = verify.body?.transaction || null;
  const verifyFeeCaptured = verifyTx?.providerFeeMinor !== undefined && verifyTx?.providerFeeMinor !== null;
  const verifyOk = verify.status === 200 && verify.body?.verified === true && verifyTx?.status === 'success';
  if (verifyOk) {
    recordCell(cells, 'S5-02', 'passed', `Staging verify settled the transaction (alreadySettled=${verify.body?.alreadySettled === true}); providerFeeMinor captured on the transaction row: ${verifyFeeCaptured}.`);
  } else {
    recordCell(cells, 'S5-02', 'failed', `Staging checkout verify returned HTTP ${verify.status}: ${verify.body?.error || `verified=${verify.body?.verified === true}`}.`);
    markCells(
      CERTIFY_CELLS.map((cell) => cell.id).filter((id) => !['S5-01', 'S5-02'].includes(id)),
      'not-run',
      'Skipped: checkout verify did not settle the test payment.',
    );
    return null;
  }
  return { providerTx, verifyTx };
}

async function runReferenceCells(reference, { providerTx, verifyTx }) {
  const authorizationCode = typeof providerTx.authorization?.authorization_code === 'string' ? providerTx.authorization.authorization_code : '';
  const customerCode = typeof providerTx.customer?.customer_code === 'string' ? providerTx.customer.customer_code : '';
  const customerEmail = typeof providerTx.customer?.email === 'string' ? providerTx.customer.email : '';
  const paidAmount = Number(providerTx.amount);
  const paidCurrency = String(providerTx.currency || 'USD').toUpperCase();
  const providerFeePresent = providerTx.fees !== undefined && providerTx.fees !== null;
  const canChargeSavedCard = Boolean(authorizationCode && customerEmail && Number.isFinite(paidAmount) && paidAmount > 0);

  // S5-03: real charge.success webhook processed by staging.
  if (!dbUrl) {
    recordCell(cells, 'S5-03', 'manual-required', 'Set TESSERA_CERTIFY_DB_URL to observe the real charge.success row in webhook_events.');
  } else {
    const rows = await waitForWebhookEvent('charge.success', reference, ['processed']);
    const status = rows?.[0]?.status;
    if (status === 'processed') recordCell(cells, 'S5-03', 'passed', `webhook_events recorded the real charge.success as processed (${redactReference(reference)}).`);
    else recordCell(cells, 'S5-03', 'failed', `charge.success webhook was not observed as processed within ${waitSeconds}s (status=${status || 'missing'}). Check the Paystack test webhook URL points at this staging deployment.`);
  }

  // S5-04: duplicate delivery of the provider's charge.success payload.
  try {
    const first = await replayChargeSuccess(providerTx);
    const second = await replayChargeSuccess(providerTx);
    const accepted = (result) => result.status === 200 && result.body?.received === true && result.body?.rejected !== true && !result.body?.error;
    const deduped = first.body?.duplicate === true || second.body?.duplicate === true;
    const detail = `first HTTP ${first.status} (duplicate=${first.body?.duplicate === true}); second HTTP ${second.status} (duplicate=${second.body?.duplicate === true}).`;
    if (accepted(first) && accepted(second) && deduped) {
      recordCell(cells, 'S5-04', 'passed', `Re-signed replays of the provider charge.success were acknowledged and deduplicated (${detail})`);
    } else {
      recordCell(cells, 'S5-04', 'failed', `Replay deduplication was not established: ${detail}`);
    }
  } catch (error) {
    recordCell(cells, 'S5-04', 'failed', `Replay signing/delivery failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  // S5-06: renewal success via charge_authorization on the saved test authorization.
  let renewalCharge = null;
  if (!canChargeSavedCard) {
    recordCell(cells, 'S5-06', 'failed', 'Provider transaction did not expose a reusable authorization code, email and paid amount needed for a test renewal charge.');
  } else {
    const renewalReference = `TSR-RENEW-CERT-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    renewalCharge = await chargeSavedCard({
      authorizationCode,
      email: customerEmail,
      amountMinor: paidAmount,
      currency: paidCurrency,
      reference: renewalReference,
    });
    const renewalData = renewalCharge.body?.data || null;
    if (renewalCharge.status === 200 && renewalData?.status === 'success') {
      if (!dbUrl) {
        recordCell(cells, 'S5-06', 'manual-required', 'Provider charge_authorization succeeded; set TESSERA_CERTIFY_DB_URL to observe the renewal charge.success webhook and renewal transaction row.');
      } else {
        const rows = await waitForWebhookEvent('charge.success', renewalReference, ['processed', 'rejected']);
        const status = rows?.[0]?.status;
        if (status === 'processed') {
          recordCell(cells, 'S5-06', 'passed', `Test renewal charge_authorization settled as a processed renewal webhook (${redactReference(renewalReference)}).`);
        } else {
          recordCell(cells, 'S5-06', 'failed', `Renewal charge succeeded at Paystack but the staging webhook was ${status || 'not observed'} within ${waitSeconds}s (a rejected webhook usually means the renewal amount/currency did not match the stored expectation).`);
        }
      }
    } else {
      recordCell(cells, 'S5-06', 'failed', `charge_authorization returned HTTP ${renewalCharge.status} (status ${renewalData?.status || 'unknown'}): ${renewalCharge.body?.message || 'provider did not settle the renewal charge'}.`);
    }
  }

  // S5-08: cancel at period end (schedules cancellation and asks Paystack to disable the subscription).
  const cancel = await staging('POST', '/api/v1/billing/subscription/cancel', {
    reasonCode: 'other',
    reason: 'WP2 test-mode certification',
  });
  const cancelledSub = cancel.body?.subscription || null;
  let cancelLocalOk = cancel.status === 200 && cancelledSub?.cancelAtPeriodEnd === true;
  let cancelDbState = null;
  if (dbUrl && customerCode) {
    cancelDbState = await subscriptionState(customerCode);
    if (cancelDbState) cancelLocalOk = cancelLocalOk && cancelDbState.cancel_at_period_end === true;
  }
  let providerSubCode = subscriptionCodeFrom(cancelDbState?.paystack_subscription_code) || subscriptionCodeFrom(cancelledSub?.paystackSubscriptionCode);
  if (!cancelLocalOk) {
    recordCell(cells, 'S5-08', 'failed', `Cancel returned HTTP ${cancel.status} (${cancel.body?.error || `cancelAtPeriodEnd=${cancelledSub?.cancelAtPeriodEnd === true}`}).`);
  } else if (!providerSubCode) {
    recordCell(cells, 'S5-08', 'manual-required', 'cancelAtPeriodEnd=true locally, but no Paystack subscription code was observed (subscription.create webhook pending); provider disable could not be asserted.');
  } else {
    const providerSub = await fetchProviderSubscription(providerSubCode);
    if (providerSub.ok && providerSub.providerStatus && providerSub.providerStatus !== 'active') {
      recordCell(cells, 'S5-08', 'passed', `cancelAtPeriodEnd=true locally; Paystack subscription status=${providerSub.providerStatus} after disable.`);
    } else {
      recordCell(cells, 'S5-08', 'failed', `cancelAtPeriodEnd=true locally, but provider subscription state is ${providerSub.ok ? providerSub.providerStatus : `unreadable (HTTP ${providerSub.httpStatus}: ${providerSub.message || 'error'})`}.`);
    }
  }

  // S5-05: stale renewal charge arriving after cancel-at-period-end must not reactivate.
  if (!canChargeSavedCard) {
    recordCell(cells, 'S5-05', 'failed', 'Cannot drive a stale renewal without a reusable authorization code, email and amount from the provider transaction.');
  } else {
    const staleReference = `TSR-RENEW-STALE-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const staleCharge = await chargeSavedCard({
      authorizationCode,
      email: customerEmail,
      amountMinor: paidAmount,
      currency: paidCurrency,
      reference: staleReference,
    });
    const staleData = staleCharge.body?.data || null;
    if (staleCharge.status !== 200 || staleData?.status !== 'success') {
      recordCell(cells, 'S5-05', 'failed', `Stale-renewal charge_authorization did not settle at Paystack (HTTP ${staleCharge.status}, status ${staleData?.status || 'unknown'}).`);
    } else if (!dbUrl || !customerCode) {
      recordCell(cells, 'S5-05', 'manual-required', 'Stale-renewal charge succeeded at Paystack; set TESSERA_CERTIFY_DB_URL to observe whether staging rejected it.');
    } else {
      const rows = await waitForWebhookEvent('charge.success', staleReference, ['processed', 'rejected']);
      const webhookStatus = rows?.[0]?.status || null;
      const state = await subscriptionState(customerCode);
      if (state && state.cancel_at_period_end === true && (webhookStatus === 'rejected' || webhookStatus === 'processed')) {
        recordCell(cells, 'S5-05', 'passed', `Stale renewal webhook observed (status=${webhookStatus}) and the subscription stayed cancel_at_period_end=true (no reactivation).`);
      } else if (state && state.cancel_at_period_end !== true) {
        recordCell(cells, 'S5-05', 'failed', `Stale renewal reactivated or cleared cancellation (cancel_at_period_end=${state.cancel_at_period_end === true}, webhook status=${webhookStatus || 'missing'}).`);
      } else {
        recordCell(cells, 'S5-05', 'failed', `Stale renewal webhook was not observed within ${waitSeconds}s (status=${webhookStatus || 'missing'}).`);
      }
    }
  }

  // S5-09: resume re-enables the subscription at Paystack.
  const resume = await staging('POST', '/api/v1/billing/subscription/resume', {});
  const resumedSub = resume.body?.subscription || null;
  const resumeLocalOk = resume.status === 200 && resumedSub?.cancelAtPeriodEnd === false && (resumedSub?.status === 'active' || resumedSub?.status === 'trialing');
  if (!providerSubCode) providerSubCode = subscriptionCodeFrom(resumedSub?.paystackSubscriptionCode);
  if (!resumeLocalOk) {
    recordCell(cells, 'S5-09', 'failed', `Resume returned HTTP ${resume.status}: ${resume.body?.error || `code=${resume.body?.code || 'none'} cancelAtPeriodEnd=${resumedSub?.cancelAtPeriodEnd}`}.`);
  } else if (!providerSubCode) {
    recordCell(cells, 'S5-09', 'manual-required', 'Resume restored the local active state, but no Paystack subscription code was observed; provider enable could not be asserted.');
  } else {
    const providerSub = await fetchProviderSubscription(providerSubCode);
    if (providerSub.ok && providerSub.providerStatus === 'active') {
      recordCell(cells, 'S5-09', 'passed', `Resume restored the local active state and Paystack subscription status=active.`);
    } else {
      recordCell(cells, 'S5-09', 'failed', `Resume returned local active state, but provider subscription status is ${providerSub.ok ? providerSub.providerStatus : `unreadable (HTTP ${providerSub.httpStatus}: ${providerSub.message || 'error'})`}.`);
    }
  }

  // S5-10: provider-originated partial refund (self-serve refunds are disabled by policy).
  const refundAmount = Math.max(1, Math.floor((Number.isFinite(paidAmount) && paidAmount > 0 ? paidAmount : 100) / 10));
  const refund = await paystack('POST', '/refund', { transaction: reference, amount: refundAmount });
  if (refund.body?.status !== true) {
    recordCell(cells, 'S5-10', 'failed', `Paystack test refund request was rejected (HTTP ${refund.status}): ${refund.body?.message || 'no message'}.`);
  } else if (!dbUrl) {
    recordCell(cells, 'S5-10', 'manual-required', 'Test-mode refund accepted by Paystack; set TESSERA_CERTIFY_DB_URL to observe refund webhooks and the billing_adjustments row.');
  } else {
    const rows = await waitForRows(
      `SELECT status FROM billing_adjustments WHERE reference = $1 AND kind = 'refund' ORDER BY created_at DESC LIMIT 1`,
      [reference],
      (result) => result[0]?.status === 'processed',
    );
    const status = rows?.[0]?.status;
    if (status === 'processed') recordCell(cells, 'S5-10', 'passed', `Provider-originated partial refund webhook recorded a processed refund adjustment (${redactReference(reference)}).`);
    else recordCell(cells, 'S5-10', 'failed', `Refund adjustment was not observed as processed within ${waitSeconds}s (status=${status || 'missing'}).`);
  }

  // S5-13: fee-field semantics across provider responses and app capture.
  let dbFeeValue;
  if (dbUrl) {
    const rows = await dbQuery(`SELECT provider_fee_minor FROM paystack_transactions WHERE reference = $1 LIMIT 1`, [reference]);
    dbFeeValue = rows && rows.length ? rows[0].provider_fee_minor : null;
  }
  const renewalFeePresent = renewalCharge?.body?.data?.fees !== undefined && renewalCharge?.body?.data?.fees !== null;
  const capturedFee = dbUrl ? dbFeeValue : verifyTx?.providerFeeMinor;
  const feeUnknown = capturedFee === null || capturedFee === undefined;
  const feeConsistent = providerFeePresent ? !feeUnknown : feeUnknown;
  const feeDetail = `verify.fees present=${providerFeePresent}; charge_authorization.fees present=${renewalFeePresent}; captured providerFeeMinor=${feeUnknown ? 'null' : 'present'}; webhook payload raw fees not retained (payload summary only).`;
  if (feeConsistent) recordCell(cells, 'S5-13', 'passed', feeDetail);
  else recordCell(cells, 'S5-13', 'failed', `${feeDetail} — provider and captured fee disagree (unknown fees must stay null, never zero; supplied fees must be captured).`);

  // S5-07/S5-11/S5-12/S5-14 remain dashboard-assisted.
  for (const [id, detail] of Object.entries(MANUAL_DETAILS)) {
    const cell = cells.find((entry) => entry.id === id);
    if (cell && cell.status === 'not-run') recordCell(cells, id, 'manual-required', detail);
  }
}

try {
  const reference = referenceArg || null;
  if (!reference) {
    // S5-01: checkout initialize through staging with the test-mode key.
    const idempotencyKey = `cert-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const init = await staging('POST', '/api/v1/billing/checkout/initialize', {
      planKey,
      billingCycle,
      currency: 'USD',
      extraSeats: 0,
      addonKeys: [],
      channel: 'card',
      legalName: 'Tessera WP2 Test Certification',
      idempotencyKey,
      refundPolicyAcknowledged: true,
    });
    const initReference = typeof init.body?.reference === 'string' ? init.body.reference : '';
    const authorizationUrl = typeof init.body?.authorizationUrl === 'string' ? init.body.authorizationUrl : '';
    if (init.status === 201 && initReference && authorizationUrl) {
      recordCell(cells, 'S5-01', 'passed', `Test-mode checkout initialized (${redactReference(initReference)}); hosted authorization URL returned.`);
      console.log(`Test-mode checkout initialized (${redactReference(initReference)}).`);
      console.log(`Paystack test-mode authorization URL (complete with a Paystack test card, then rerun with --reference): ${authorizationUrl}`);
    } else {
      recordCell(cells, 'S5-01', 'failed', `Checkout initialize returned HTTP ${init.status}: ${init.body?.error || 'missing reference or authorization URL'}.`);
    }
    markCells(
      CERTIFY_CELLS.map((cell) => cell.id).filter((id) => id !== 'S5-01'),
      'manual-required',
      'Complete the printed Paystack test-mode checkout URL with a test card, then rerun with --reference <reference>.',
    );
  } else {
    // Continuation mode: the active test subscription can reject a second
    // checkout with HTTP 409, so initialize is not re-run; the staged verify
    // below proves the supplied reference belongs to an initialized transaction.
    const verified = await verifyAndSettle(reference);
    if (verified) {
      recordCell(cells, 'S5-01', 'passed', `Supplied test reference resolved to a staged transaction (${redactReference(reference)}); checkout initialize ran in the prior phase.`);
      await runReferenceCells(reference, verified);
    } else {
      recordCell(cells, 'S5-01', 'not-run', 'Continuation mode with --reference did not resolve to a settled staged transaction; initialize was not re-run.');
    }
  }
  finish();
} catch (error) {
  console.error(`Certification run failed: ${scrubText(error instanceof Error ? error.message : String(error))}`);
  try { finish(); } catch { /* evidence write itself failed */ }
  if (exitCode === 0) exitCode = 1;
} finally {
  if (dbClient) await dbClient.end().catch(() => undefined);
}
process.exitCode = exitCode;
