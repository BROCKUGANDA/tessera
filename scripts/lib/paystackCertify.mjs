/**
 * Pure helpers for the WP2 Paystack test-mode certification harness.
 *
 * Safety rules encoded here:
 * - only test-mode keys (`sk_test…`) may drive a certification run;
 * - evidence never contains raw references, emails, keys or tokens;
 * - cells are only `passed` / `failed` / `manual-required` / `not-run`; a
 *   dashboard-assisted step is never reported as passed by automation.
 */
import crypto from 'node:crypto';

export const CERTIFY_CELL_STATUSES = ['not-run', 'passed', 'failed', 'manual-required'];

export const CERTIFY_CELLS = Object.freeze([
  { id: 'S5-01', title: 'Test-mode checkout initialize creates a Paystack-hosted test checkout' },
  { id: 'S5-02', title: 'Checkout verify settles the subscription exactly once' },
  { id: 'S5-03', title: 'Real charge.success webhook is ingested and processed' },
  { id: 'S5-04', title: 'Duplicate charge.success delivery is deduplicated' },
  { id: 'S5-05', title: 'Stale renewal charge after cancel-at-period-end does not reactivate the subscription' },
  { id: 'S5-06', title: 'Renewal success via charge_authorization settles as a renewal' },
  { id: 'S5-07', title: 'Renewal failure moves the subscription to past_due and schedules dunning' },
  { id: 'S5-08', title: 'Cancel at period end flags the subscription and requests provider disable' },
  { id: 'S5-09', title: 'Resume re-enables the Paystack subscription' },
  { id: 'S5-10', title: 'Provider-originated refund webhook records a refund adjustment' },
  { id: 'S5-11', title: 'Dispute create webhook records a dispute adjustment' },
  { id: 'S5-12', title: 'Dispute resolve (lost/won) applies the correction or clears the hold' },
  { id: 'S5-13', title: 'Fee-field semantics captured across verify, webhook and charge_authorization' },
  { id: 'S5-14', title: 'Settlement and payout timing recorded from test-mode transactions' },
]);

export function classifyPaystackKey(secret) {
  const value = (secret || '').trim();
  if (value.length < 10) return 'missing';
  if (value.startsWith('sk_test')) return 'test';
  if (value.startsWith('sk_live')) return 'live';
  return 'unknown';
}

export function certifyModeGuard(secret) {
  const mode = classifyPaystackKey(secret);
  if (mode === 'test') return { allowed: true, mode, reason: null };
  const reason = mode === 'live'
    ? 'Refusing to run certification with a live Paystack key; only test-mode keys (sk_test…) are allowed.'
    : mode === 'missing'
      ? 'PAYSTACK_SECRET_KEY is missing or too short.'
      : 'PAYSTACK_SECRET_KEY is not a recognised test-mode key (sk_test…).';
  return { allowed: false, mode, reason };
}

function shortHash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 12);
}

export function redactReference(reference) {
  const value = String(reference ?? '').trim();
  return value ? `ref:${shortHash(value)}` : null;
}

export function redactEmail(email) {
  const value = String(email ?? '').trim().toLowerCase();
  return value ? `email:${shortHash(value)}` : null;
}

const SECRET_PATTERN = /\b(sk_(?:test|live)_[A-Za-z0-9]+|whsec_[A-Za-z0-9_]+)\b/g;
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const BEARER_PATTERN = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi;

export function scrubText(text) {
  return String(text ?? '')
    .replace(SECRET_PATTERN, '[redacted-secret]')
    .replace(EMAIL_PATTERN, '[redacted-email]')
    .replace(BEARER_PATTERN, '$1 [redacted-token]');
}

export function createCells() {
  return CERTIFY_CELLS.map(({ id, title }) => ({ id, title, status: 'not-run', detail: '' }));
}

export function recordCell(cells, id, status, detail = '') {
  if (!CERTIFY_CELL_STATUSES.includes(status)) throw new Error(`Unknown cell status: ${status}`);
  const cell = cells.find((entry) => entry.id === id);
  if (!cell) throw new Error(`Unknown certification cell: ${id}`);
  cell.status = status;
  cell.detail = scrubText(detail);
  return cell;
}

export function summarizeCells(cells) {
  const counts = { passed: 0, failed: 0, manualRequired: 0, notRun: 0 };
  for (const cell of cells) {
    if (cell.status === 'passed') counts.passed += 1;
    else if (cell.status === 'failed') counts.failed += 1;
    else if (cell.status === 'manual-required') counts.manualRequired += 1;
    else counts.notRun += 1;
  }
  return {
    counts,
    failedCellIds: cells.filter((cell) => cell.status === 'failed').map((cell) => cell.id),
    manualCellIds: cells.filter((cell) => cell.status === 'manual-required').map((cell) => cell.id),
    notRunCellIds: cells.filter((cell) => cell.status === 'not-run').map((cell) => cell.id),
    hasFailures: counts.failed > 0,
    hasNotRun: counts.notRun > 0,
  };
}

export function buildEvidence({ ranAt, keyKind, stagingHost, cells }) {
  let host = null;
  if (stagingHost) {
    try {
      host = new URL(stagingHost).host;
    } catch {
      host = null;
    }
  }
  return {
    schemaVersion: 1,
    mode: 'test',
    ranAt,
    keyKind: keyKind || 'test',
    stagingHost: host,
    summary: summarizeCells(cells),
    cells,
  };
}

export function assertEvidenceSafe(evidence) {
  const serialized = JSON.stringify(evidence);
  if (/\b(sk_(?:test|live)_[A-Za-z0-9]{4,}|whsec_[A-Za-z0-9_]{4,})/.test(serialized)) {
    throw new Error('Refusing to write evidence: a secret-shaped token is present.');
  }
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(serialized)) {
    throw new Error('Refusing to write evidence: an email-shaped value is present.');
  }
  return true;
}

/**
 * Sign a replayed test-mode webhook payload the same way the app verifies it:
 * `Paystack-Signature: t=<unix>,v1=<hmacSha512(secret, `${t}.${rawBody}`)>` when a
 * whsec_ signing secret is configured, else the legacy `x-paystack-signature`
 * HMAC-SHA512 over the raw body with the secret key.
 */
export function signPaystackWebhookReplay(rawBody, { webhookSigningSecret, secretKey, timestampSeconds } = {}) {
  const raw = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
  const signingSecret = (webhookSigningSecret || '').trim();
  if (signingSecret) {
    const timestamp = Number.isInteger(timestampSeconds) ? timestampSeconds : Math.floor(Date.now() / 1000);
    const digest = crypto.createHmac('sha512', signingSecret).update(`${timestamp}.`).update(raw).digest('hex');
    return { 'Paystack-Signature': `t=${timestamp},v1=${digest}` };
  }
  const key = (secretKey || '').trim();
  if (!key) throw new Error('A webhook signing secret or secret key is required to sign a replay.');
  const digest = crypto.createHmac('sha512', key).update(raw).digest('hex');
  return { 'x-paystack-signature': digest };
}

export function formatCellLines(cells) {
  return cells.map((cell) => `${cell.id} [${cell.status}] ${cell.title}${cell.detail ? ` — ${cell.detail}` : ''}`);
}
