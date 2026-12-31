#!/usr/bin/env node
// WP2 pre-flight probe (READ-ONLY).
//
// Prints aggregate evidence about the configured Paystack account — key kind
// (test/live), transaction status/currency counts, settled-fee-field presence,
// transfer count — using GET list endpoints only. It never initializes,
// charges, refunds, or mutates anything, and never prints references,
// emails, amounts, or secrets.
//
// Usage: node scripts/paystack-probe.mjs
import 'dotenv/config';

const secret = (process.env.PAYSTACK_SECRET_KEY || '').trim();
const kind = secret.startsWith('sk_test') ? 'test' : secret.startsWith('sk_live') ? 'live' : secret ? 'unknown' : 'missing';
if (secret.length < 10) {
  console.error('PAYSTACK_SECRET_KEY is missing or too short; nothing to probe.');
  process.exit(1);
}
console.log(`keyKind=${kind} keyLength=${secret.length}${kind === 'live' ? ' (LIVE key: GET list endpoints only in this script)' : ''}`);

const headers = { Authorization: `Bearer ${secret}` };

async function getJson(path) {
  const res = await fetch(`https://api.paystack.co${path}`, { headers, signal: AbortSignal.timeout(20000) });
  const json = await res.json().catch(() => ({}));
  return { httpStatus: res.status, ok: Boolean(json.status), message: json.message || null, data: Array.isArray(json.data) ? json.data : [] };
}

const tx = await getJson('/transaction?perPage=100&page=1');
const byStatus = {};
const byCurrency = {};
let settled = 0;
let settledWithFees = 0;
let settledWithPaidAt = 0;
for (const row of tx.data) {
  byStatus[row.status || 'unknown'] = (byStatus[row.status || 'unknown'] || 0) + 1;
  byCurrency[row.currency || 'unknown'] = (byCurrency[row.currency || 'unknown'] || 0) + 1;
  if (row.status === 'success') {
    settled += 1;
    if (row.fees !== undefined && row.fees !== null) settledWithFees += 1;
    if (row.paid_at) settledWithPaidAt += 1;
  }
}
const transfers = await getJson('/transfer?perPage=100&page=1');
console.log(JSON.stringify({
  transactions: {
    httpStatus: tx.httpStatus, ok: tx.ok, message: tx.message, count: tx.data.length,
    byStatus, byCurrency, settled, settledWithFeesField: settledWithFees, settledWithPaidAt,
  },
  transfers: { httpStatus: transfers.httpStatus, ok: transfers.ok, message: transfers.message, count: transfers.data.length },
}, null, 2));
