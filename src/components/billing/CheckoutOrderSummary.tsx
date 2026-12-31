import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Lock, ShieldCheck } from 'lucide-react';
import clsx from 'clsx';
import {
  formatCurrencyMinor,
  type BillingQuote,
} from '../../domain/billingAndTools';
import type { BillingOverview, SettlementInfo } from './CheckoutTypes';
import { Spinner } from './CheckoutPrimitives';

function usd(value: number): string {
  return `$${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

function SummaryLines({ quote }: { quote: BillingQuote }) {
  const baseTotal = quote.baseMonthlyUsd * quote.monthsBilled;
  const extraSeatsTotal = quote.extraSeatsMonthlyUsd * quote.monthsBilled;
  const addonsTotal = quote.addonsMonthlyUsd * quote.monthsBilled;
  const annualDiscountPct =
    quote.annualDiscountUsd > 0 && quote.subtotalUsd > 0
      ? Math.round((quote.annualDiscountUsd / quote.subtotalUsd) * 100)
      : 0;
  const taxLabel = quote.taxName
    ? `Tax (${quote.taxName} ${quote.taxRatePercent}%)`
    : 'Tax';

  return (
    <dl className="co-summary-lines">
      <div className="co-summary-line">
        <dt>
          <span>{quote.planName} plan</span>
          <span className="co-summary-sub">
            {quote.monthsBilled} month{quote.monthsBilled === 1 ? '' : 's'} x {usd(quote.baseMonthlyUsd)}
          </span>
        </dt>
        <dd>{usd(baseTotal)}</dd>
      </div>
      {quote.extraSeats > 0 ? (
        <div className="co-summary-line">
          <dt>
            <span>
              {quote.extraSeats} extra seat{quote.extraSeats === 1 ? '' : 's'}
            </span>
            <span className="co-summary-sub">
              {usd(quote.extraSeatsMonthlyUsd / quote.extraSeats)}/seat/mo x {quote.monthsBilled}
            </span>
          </dt>
          <dd>{usd(extraSeatsTotal)}</dd>
        </div>
      ) : null}
      {quote.addonsMonthlyUsd > 0 ? (
        <div className="co-summary-line">
          <dt>
            <span>
              {quote.addonKeys.length} add-on{quote.addonKeys.length === 1 ? '' : 's'}
            </span>
            <span className="co-summary-sub">
              {usd(quote.addonsMonthlyUsd)}/mo x {quote.monthsBilled}
            </span>
          </dt>
          <dd>{usd(addonsTotal)}</dd>
        </div>
      ) : null}
      {quote.annualDiscountUsd > 0 ? (
        <div className="co-summary-line co-summary-line--credit">
          <dt>Annual discount{annualDiscountPct > 0 ? ` (${annualDiscountPct}%)` : ''}</dt>
          <dd>-{usd(quote.annualDiscountUsd)}</dd>
        </div>
      ) : null}
      {quote.promoDiscountUsd > 0 ? (
        <div className="co-summary-line co-summary-line--credit">
          <dt>
            <span>Promo {quote.promoCode}</span>
            <span className="co-summary-sub">{quote.promoDiscountPercent}% off</span>
          </dt>
          <dd>-{usd(quote.promoDiscountUsd)}</dd>
        </div>
      ) : null}
      {quote.taxMinor > 0 ? (
        <div className="co-summary-line">
          <dt>{taxLabel}</dt>
          <dd>{formatCurrencyMinor(quote.taxMinor, quote.currency)}</dd>
        </div>
      ) : null}
      {quote.prorationCreditUsd > 0 ? (
        <div className="co-summary-line co-summary-line--credit">
          <dt>Upgrade proration credit</dt>
          <dd>-{usd(quote.prorationCreditUsd)}</dd>
        </div>
      ) : null}
    </dl>
  );
}

/**
 * Always-available order summary. On desktop it is the sticky right column; on
 * mobile the page's fixed dock opens this same breakdown in a sheet.
 */
export function CheckoutOrderSummary({
  quote,
  quoting,
  quoteError,
  overview,
  settlementInfo,
  variant = 'card',
}: {
  quote: BillingQuote | null;
  quoting: boolean;
  quoteError: string | null;
  overview: BillingOverview | null;
  settlementInfo: SettlementInfo | null;
  variant?: 'card' | 'sheet';
}) {
  const sandbox = Boolean(overview?.isSandbox);
  const loadingQuote = !quote && !quoteError;
  const stale = Boolean(quoteError);

  return (
    <section
      className={clsx('co-summary', variant === 'card' ? 'co-summary--card' : 'co-summary--sheet')}
      aria-label="Order summary"
    >
      {variant === 'card' ? (
        <div className="co-summary-head">
          <div>
            <p className="co-eyebrow">Order summary</p>
            <h2 className="co-summary-title">Your order</h2>
          </div>
          <span className="co-mode-chip">
            <Lock aria-hidden="true" />
            <span>{sandbox ? 'Sandbox demo' : 'Paystack'}</span>
          </span>
        </div>
      ) : (
        <div className="co-summary-sheet-head">
          <span className="co-mode-chip">
            <Lock aria-hidden="true" />
            <span>{sandbox ? 'Sandbox demo' : 'Paystack'}</span>
          </span>
          <span className="co-server-flag">
            <ShieldCheck aria-hidden="true" />
            <span>Server-calculated</span>
          </span>
        </div>
      )}

      {quote ? (
        <div className={clsx('co-summary-items', quoting && 'is-updating')} aria-busy={quoting}>
          <SummaryLines quote={quote} />
        </div>
      ) : loadingQuote ? (
        <div className="co-summary-items" aria-hidden="true">
          {[0, 1, 2, 3, 4].map((row) => (
            <div key={row} className="co-summary-line co-summary-line--skel">
              <span className="co-skel co-skel--label" />
              <span className="co-skel co-skel--value" />
            </div>
          ))}
        </div>
      ) : null}

      {quote ? (
        <div
          className={clsx(
            'co-summary-total',
            stale && 'is-stale',
            quoting && 'is-updating',
          )}
          aria-busy={quoting || undefined}
        >
          <div className="co-summary-total-head">
            <span className="co-summary-total-label">
              {stale ? 'Last confirmed total' : 'Total due today'}
            </span>
            {quoting ? (
              <span className="co-updating">
                <Spinner />
                <span>Updating...</span>
              </span>
            ) : stale ? (
              <span className="co-stale-flag">
                <AlertCircle aria-hidden="true" />
                <span>Needs refresh</span>
              </span>
            ) : (
              <span className="co-server-flag">
                <ShieldCheck aria-hidden="true" />
                <span>Server-calculated</span>
              </span>
            )}
          </div>
          <div className="co-summary-total-row">
            <span
              key={`${quote.currency}-${quote.totalMinor}`}
              className="co-total-amount co-quote-change"
            >
              {formatCurrencyMinor(quote.totalMinor, quote.currency)}
            </span>
          </div>
          <p className="co-summary-total-meta">
            {usd(quote.totalUsd)} USD equivalent - {usd(quote.effectiveMonthlyUsd)}/mo effective -{' '}
            {quote.totalSeats} seat{quote.totalSeats === 1 ? '' : 's'}
          </p>
          {settlementInfo?.converted ? (
            <p className="co-summary-settlement">
              Paystack settles this payment in USD (
              {formatCurrencyMinor(settlementInfo.amountMinor, 'USD')}).
            </p>
          ) : null}
          <p className="co-summary-billing">
            {quote.billingCycle === 'annual'
              ? `Billed annually for ${quote.monthsBilled} months`
              : 'Billed monthly'}{' '}
            - auto-renews {quote.billingCycle === 'annual' ? 'each year' : 'each month'} until
            cancelled.
          </p>
        </div>
      ) : loadingQuote ? (
        <div className="co-summary-total co-summary-total--skel" aria-hidden="true">
          <span className="co-skel co-skel--label" />
          <span className="co-skel co-skel--amount" />
          <span className="co-skel co-skel--meta" />
        </div>
      ) : (
        <div className="co-summary-total co-summary-total--unavailable">
          <div className="co-summary-total-head">
            <span className="co-summary-total-label">Total due today</span>
            <span className="co-stale-flag">
              <AlertCircle aria-hidden="true" />
              <span>Needs refresh</span>
            </span>
          </div>
          <div className="co-summary-total-row">
            <span className="co-total-amount co-total-amount--placeholder">-</span>
          </div>
          <p className="co-summary-total-meta">
            Retry the total above to see your exact amount. Payment stays disabled until it
            refreshes.
          </p>
        </div>
      )}

      {quote && !stale ? (
        <p className="co-summary-note">
          <CheckCircle2 aria-hidden="true" />
          <span>
            {quote.billingCycle === 'annual'
              ? 'Annual billing - annual discount applied.'
              : 'Monthly billing - cancel anytime to stop future renewals.'}
          </span>
        </p>
      ) : null}

      <p className="co-summary-disclosure">
        Auto-renews until cancelled. Payments are non-refundable; nothing in this policy limits any
        right that applicable law does not allow to be excluded.{' '}
        <Link to="/refund-policy" className="co-inline-link">
          No-Refund Policy
        </Link>
        .
      </p>
    </section>
  );
}
