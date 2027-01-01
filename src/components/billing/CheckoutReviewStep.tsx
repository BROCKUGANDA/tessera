import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ExternalLink,
  Info,
  Lock,
  Pencil,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import clsx from 'clsx';
import {
  formatCurrencyMinor,
  type BillingCycle,
  type BillingPlanDef,
  type BillingQuote,
  type PaystackChannel,
  type PlanKey,
} from '../../domain/billingAndTools';
import { REFUND_POLICY_ACK_LABEL, REFUND_POLICY_PATH } from '../../domain/refundPolicy';
import { channelLabel, type BillingOverview, type DetailsValues, type LiveSessionState, type SettlementInfo } from './CheckoutTypes';
import { QuoteRecovery, Spinner } from './CheckoutPrimitives';
import { CheckoutTrustPanel } from './CheckoutTrustPanel';
import { safePaystackCheckoutUrl } from './CheckoutSession';

function usd(value: number): string {
  return `$${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

interface ReviewStepProps {
  overview: BillingOverview;
  quote: BillingQuote | null;
  quoting: boolean;
  quoteError: string | null;
  promoError: string | null;
  onRetryQuote: () => void;
  planKey: PlanKey;
  billingCycle: BillingCycle;
  extraSeats: number;
  addonKeys: string[];
  appliedPromo: string | null;
  channel: PaystackChannel;
  details: DetailsValues;
  settlementInfo: SettlementInfo | null;
  liveSession: LiveSessionState | null;
  redirecting: boolean;
  staleSession: boolean;
  submitting: boolean;
  verifying: boolean;
  canPay: boolean;
  payDisabledReason: string | null;
  refundPolicyAcknowledged: boolean;
  onRefundPolicyAcknowledgedChange: (acknowledged: boolean) => void;
  paystackUnavailable: boolean;
  supportEmail: string;
  onEditPlan: () => void;
  onEditDetails: () => void;
  onInitialize: () => void;
  onVerify: (reference: string) => void;
  onStartOver: () => void;
}

export function CheckoutReviewStep({
  overview,
  quote,
  quoting,
  quoteError,
  promoError,
  onRetryQuote,
  planKey,
  billingCycle,
  extraSeats,
  addonKeys,
  appliedPromo,
  channel,
  details,
  settlementInfo,
  liveSession,
  redirecting,
  staleSession,
  submitting,
  verifying,
  canPay,
  payDisabledReason,
  refundPolicyAcknowledged,
  onRefundPolicyAcknowledgedChange,
  paystackUnavailable,
  supportEmail,
  onEditPlan,
  onEditDetails,
  onInitialize,
  onVerify,
  onStartOver,
}: ReviewStepProps) {
  const plan: BillingPlanDef | undefined = overview.plans.find((p) => p.key === planKey);
  const planName = quote?.planName ?? plan?.name ?? 'Selected plan';
  const includedSeats = plan?.includedSeats ?? 0;
  const totalSeats = quote?.totalSeats ?? includedSeats + extraSeats;
  const addonNames = overview.addons
    .filter((addon) => addonKeys.includes(addon.key))
    .map((addon) => addon.name);
  const address = [details.addressLine.trim(), details.city.trim(), details.country.trim()]
    .filter(Boolean)
    .join(', ');
  const taxId = details.taxId.trim();
  const sandbox = overview.isSandbox;
  const renewalShort =
    billingCycle === 'annual'
      ? 'Auto-renews each year until cancelled.'
      : 'Auto-renews each month until cancelled.';
  const billingLine =
    billingCycle === 'annual'
      ? 'Billed annually for 12 months'
      : 'Billed monthly';
  const supportHref = `mailto:${supportEmail}?subject=${encodeURIComponent('Tessera billing support')}`;
  const sessionUrl = liveSession ? safePaystackCheckoutUrl(liveSession.authorizationUrl) : null;
  const payDescribedBy =
    !paystackUnavailable && payDisabledReason ? 'co-pay-disabled-reason' : undefined;

  return (
    <div className="co-review-step">
      <section className="co-review-block" aria-labelledby="co-review-plan-title">
        <div className="co-review-head">
          <h3 id="co-review-plan-title" className="co-review-heading">
            Plan &amp; billing
          </h3>
          <button type="button" className="co-link-btn co-edit-btn" onClick={onEditPlan}>
            <Pencil aria-hidden="true" />
            <span>Edit plan</span>
          </button>
        </div>
        <dl className="co-review-rows">
          <div className="co-review-row">
            <dt>Plan</dt>
            <dd>
              <span className="co-review-strong">{planName}</span>
              <span className="co-review-sub">
                {billingCycle === 'annual' ? 'Annual' : 'Monthly'} - {totalSeats} seat
                {totalSeats === 1 ? '' : 's'} ({includedSeats} included
                {extraSeats > 0 ? ` + ${extraSeats} extra` : ''})
              </span>
            </dd>
          </div>
          <div className="co-review-row">
            <dt>Add-ons</dt>
            <dd>{addonNames.length > 0 ? addonNames.join(', ') : 'None'}</dd>
          </div>
          <div className="co-review-row">
            <dt>Promo code</dt>
            <dd>{appliedPromo ? appliedPromo : 'None'}</dd>
          </div>
          <div className="co-review-row">
            <dt>Payment preference</dt>
            <dd>{channelLabel(channel)}</dd>
          </div>
        </dl>
      </section>

      <section className="co-review-block" aria-labelledby="co-review-contact-title">
        <div className="co-review-head">
          <h3 id="co-review-contact-title" className="co-review-heading">
            Billing contact
          </h3>
          <button type="button" className="co-link-btn co-edit-btn" onClick={onEditDetails}>
            <Pencil aria-hidden="true" />
            <span>Edit details</span>
          </button>
        </div>
        <dl className="co-review-rows">
          <div className="co-review-row">
            <dt>Legal entity</dt>
            <dd>{details.legalName.trim() || 'Not provided'}</dd>
          </div>
          <div className="co-review-row">
            <dt>Billing email</dt>
            <dd className="co-break">{details.billingEmail.trim() || 'Not provided'}</dd>
          </div>
          {address ? (
            <div className="co-review-row">
              <dt>Address</dt>
              <dd>{address}</dd>
            </div>
          ) : null}
          {taxId ? (
            <div className="co-review-row">
              <dt>Tax / VAT / TIN ID</dt>
              <dd>{taxId}</dd>
            </div>
          ) : null}
        </dl>
      </section>

      <div className={clsx('co-review-total', quoteError && 'is-stale')}>
        <div className="co-review-total-main">
          <p className="co-eyebrow">Exact total</p>
          <p className="co-review-total-label">
            {quoteError && quote ? 'Last confirmed total' : 'Total due today'}
          </p>
          {quote ? (
            <p className="co-review-total-amount">
              <span
                key={`${quote.currency}-${quote.totalMinor}`}
                className="co-quote-change"
              >
                {formatCurrencyMinor(quote.totalMinor, quote.currency)}
              </span>
            </p>
          ) : !quoteError ? (
            <p className="co-review-total-amount co-review-total-amount--skeleton" aria-hidden="true">
              <span className="co-skel co-skel--amount" />
            </p>
          ) : (
            <p className="co-review-total-amount co-review-total-amount--placeholder">-</p>
          )}
          {quote ? (
            <p className="co-review-total-meta">
              {usd(quote.totalUsd)} USD equivalent - {quote.totalSeats} seat
              {quote.totalSeats === 1 ? '' : 's'} -{' '}
              {quote.billingCycle === 'annual' ? 'billed annually' : 'billed monthly'}
            </p>
          ) : null}
          {quote && settlementInfo?.converted ? (
            <p className="co-review-total-meta">
              Paystack settles this payment in USD (
              {formatCurrencyMinor(settlementInfo.amountMinor, 'USD')}).
            </p>
          ) : null}
        </div>
        <div className="co-review-total-side">
          {quoting ? (
            <p className="co-updating">
              <Spinner />
              <span>Updating total...</span>
            </p>
          ) : null}
          {!quoting && quote && !quoteError ? (
            <p className="co-server-flag">
              <ShieldCheck aria-hidden="true" />
              <span>Server-calculated</span>
            </p>
          ) : null}
          {quoteError ? (
            <p className="co-stale-flag">
              <AlertCircle aria-hidden="true" />
              <span>Needs refresh</span>
            </p>
          ) : null}
          {!quote && !quoteError ? (
            <p className="co-inline-status" role="status">
              <Spinner />
              <span>Calculating your total...</span>
            </p>
          ) : null}
          <p className="co-review-total-note">
            The amount is computed and re-checked on Tessera's server before payment starts. You
            are not charged until you complete payment on Paystack.
          </p>
        </div>
        {quoteError ? (
          <QuoteRecovery
            className="co-review-recovery"
            message={quoteError}
            quoting={quoting}
            onRetry={onRetryQuote}
          />
        ) : null}
      </div>

      <CheckoutTrustPanel billingCycle={billingCycle} />

      {liveSession ? (
        <section
          className="co-pay-panel co-pay-panel--session co-session-enter"
          aria-labelledby="co-pay-title"
        >
          <div className="co-pay-head">
            <p className="co-pay-eyebrow">
              <Lock aria-hidden="true" />
              <span>Paystack secure checkout</span>
            </p>
            <h3 id="co-pay-title" className="co-pay-title">
              {redirecting ? "Opening Paystack's secure page..." : 'Your payment page is ready.'}
            </h3>
            <p className="co-pay-lead">
              {redirecting
                ? 'Taking you to Paystack in this tab. If nothing happens, use the secure link below.'
                : 'Continue to Paystack in this tab to finish paying. If you already paid, verify now.'}
            </p>
          </div>

          <div className="co-session-ref">
            <span>Payment reference</span>
            <code>{liveSession.reference}</code>
          </div>

          {staleSession ? (
            <div className="co-pay-stale" role="status">
              <p>
                Your selection has changed since this Paystack page was created. If you already
                paid there, verify that payment first - do not pay twice.
              </p>
              <button
                type="button"
                className="co-btn co-btn--on-dark co-btn--md"
                onClick={onStartOver}
              >
                <span>Start over with this selection</span>
              </button>
            </div>
          ) : null}

          <div className="co-session-actions">
            {sessionUrl ? (
              <a
                href={sessionUrl}
                className="co-btn co-btn--champagne co-btn--lg co-btn--block"
                rel="noopener noreferrer"
              >
                <span>Continue to Paystack</span>
                <ExternalLink aria-hidden="true" />
              </a>
            ) : (
              <p className="co-pay-message" role="alert">
                We couldn't verify this payment link, so it won't be opened. Use Verify now, or
                contact support with the reference above.
              </p>
            )}
            <button
              type="button"
              className="co-btn co-btn--on-dark co-btn--lg co-btn--block"
              onClick={() => onVerify(liveSession.reference)}
              disabled={verifying}
            >
              {verifying ? (
                <>
                  <Spinner />
                  <span>Verifying payment...</span>
                </>
              ) : (
                <>
                  <RefreshCw aria-hidden="true" />
                  <span>I completed payment - Verify now</span>
                </>
              )}
            </button>
          </div>

          <p className="co-pay-legal">
            Keep this page open. When you return, payment is confirmed with our server; your
            browser's return is never treated as proof of payment. If you're unsure whether a
            charge went through, do not pay twice - verify first or contact support at{' '}
            <a href={supportHref} className="co-pay-link">
              {supportEmail}
            </a>{' '}
            with the reference above.
          </p>
          <p className="co-pay-secureline">
            <ShieldCheck aria-hidden="true" />
            <span>
              Paystack hosts the payment page. Card and bank credentials are never collected on
              Tessera.
            </span>
          </p>
        </section>
      ) : (
        <section className="co-pay-panel co-pay-panel--cta" aria-labelledby="co-pay-title">
          <div className="co-pay-head">
            <p className="co-pay-eyebrow">
              <Lock aria-hidden="true" />
              <span>{sandbox ? 'Sandbox demo payment' : 'Paystack secure payment'}</span>
            </p>
            <h3 id="co-pay-title" className="co-pay-title">
              {sandbox ? 'Complete your sandbox checkout.' : 'Ready when you are.'}
            </h3>
          </div>

          <div className="co-pay-amount-row">
            <span className="co-pay-amount-label">Total due today</span>
            {quote && !quoteError ? (
              <strong
                key={`${quote.currency}-${quote.totalMinor}`}
                className="co-pay-amount co-quote-change"
              >
                {formatCurrencyMinor(quote.totalMinor, quote.currency)}
              </strong>
            ) : (
              <strong className="co-pay-amount co-pay-amount--muted">
                {quoteError ? 'Refresh required' : 'Calculating...'}
              </strong>
            )}
          </div>
          {quote && !quoteError ? (
            <p className="co-pay-amount-note">
              {billingLine} - {renewalShort}
            </p>
          ) : null}

          {paystackUnavailable ? (
            <p className="co-pay-message" role="status">
              Secure payments are temporarily unavailable. No charge was made. Contact support at{' '}
              <a href={supportHref} className="co-pay-link">
                {supportEmail}
              </a>{' '}
              and we'll help you complete your subscription.
            </p>
          ) : null}

          {!paystackUnavailable && payDisabledReason ? (
            <p id="co-pay-disabled-reason" className="co-pay-message">
              {payDisabledReason}
            </p>
          ) : null}

          {quoteError ? (
            <div className="co-pay-inline-recovery">
              <button
                type="button"
                className="co-btn co-btn--on-dark co-btn--md"
                onClick={onRetryQuote}
                disabled={quoting}
              >
                {quoting ? <Spinner /> : <RefreshCw aria-hidden="true" />}
                <span>{quoting ? 'Retrying total...' : 'Retry total'}</span>
              </button>
            </div>
          ) : null}

          {promoError && !quoteError ? (
            <div className="co-pay-inline-recovery">
              <button
                type="button"
                className="co-btn co-btn--on-dark co-btn--md"
                onClick={onEditPlan}
              >
                <Pencil aria-hidden="true" />
                <span>Edit promo code</span>
              </button>
            </div>
          ) : null}

          <div className="co-refund-ack">
            <div className="co-refund-ack-row">
              <input
                id="checkout-refund-policy-ack"
                type="checkbox"
                className="co-refund-ack-input"
                checked={refundPolicyAcknowledged}
                onChange={(event) => onRefundPolicyAcknowledgedChange(event.target.checked)}
                disabled={submitting}
                aria-required="true"
                aria-describedby="co-refund-ack-note"
              />
              <label htmlFor="checkout-refund-policy-ack" className="co-refund-ack-label">
                {REFUND_POLICY_ACK_LABEL}
              </label>
            </div>
            <p id="co-refund-ack-note" className="co-refund-ack-note">
              Required before paying.{' '}
              <Link
                to={REFUND_POLICY_PATH}
                className="co-pay-link"
                target="_blank"
                rel="noopener noreferrer"
              >
                <span>Read the No-Refund Policy</span>
                <ExternalLink aria-hidden="true" />
                <span className="sr-only"> (opens in a new tab)</span>
              </Link>
            </p>
          </div>

          <button
            type="button"
            className="co-btn co-btn--champagne co-btn--lg co-btn--block co-pay-cta"
            onClick={onInitialize}
            disabled={!canPay || submitting}
            aria-describedby={payDescribedBy}
            aria-busy={submitting || undefined}
          >
            {submitting ? (
              <>
                <Spinner />
                <span>Starting secure checkout...</span>
              </>
            ) : (
              <>
                <Lock aria-hidden="true" />
                <span>{sandbox ? 'Proceed to Sandbox Payment' : 'Pay securely with Paystack'}</span>
              </>
            )}
          </button>

          <p className="co-pay-legal">
            By continuing, you agree to the{' '}
            <Link to="/terms" className="co-pay-link">
              Terms of Service
            </Link>{' '}
            and acknowledge the{' '}
            <Link to="/refund-policy" className="co-pay-link">
              No-Refund Policy
            </Link>
            . {renewalShort} Promotional discounts and proration credits apply to this payment only.
          </p>

          {sandbox ? (
            <p className="co-pay-secureline">
              <Info aria-hidden="true" />
              <span>
                Synthetic sandbox checkout. No live card or bank network is contacted and no real
                charge is made.
              </span>
            </p>
          ) : (
            <p className="co-pay-secureline">
              <ShieldCheck aria-hidden="true" />
              <span>
                Payment is completed on Paystack's secure hosted page. Card and bank credentials are
                never collected here.
              </span>
            </p>
          )}
        </section>
      )}
    </div>
  );
}
