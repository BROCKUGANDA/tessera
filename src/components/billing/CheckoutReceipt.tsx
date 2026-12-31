import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Printer,
  ShieldCheck,
} from 'lucide-react';
import { formatCurrencyMinor } from '../../domain/billingAndTools';
import type { BillingOverview, ReceiptState } from './CheckoutTypes';
import { PAYSTACK_COMPLIANCE_URL } from './CheckoutSession';

export function CheckoutReceipt({
  receipt,
  overview,
  legalName,
  onboardingFlow,
  supportEmail,
}: {
  receipt: ReceiptState;
  overview: BillingOverview | null;
  legalName: string;
  onboardingFlow: boolean;
  supportEmail: string;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => headingRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, []);

  const sandbox = receipt.mode === 'sandbox';
  const entity =
    legalName.trim() || overview?.billingProfile?.legalName?.trim() || 'Workspace Organization';
  const supportHref = `mailto:${supportEmail}?subject=${encodeURIComponent(
    `Tessera payment ${receipt.invoiceNumber}`,
  )}`;
  const issuedDate = new Date(receipt.issuedAt);
  const issuedLabel = Number.isNaN(issuedDate.getTime())
    ? receipt.issuedAt
    : issuedDate.toLocaleDateString();

  return (
    <section className="co-receipt-view" aria-label="Payment receipt">
      <article className="co-receipt print-receipt co-receipt-enter" aria-labelledby="co-receipt-title">
        <div className="co-receipt-head">
          <span className="co-receipt-seal" aria-hidden="true">
            <CheckCircle2 />
          </span>
          <p className="co-eyebrow">Payment confirmed by our server</p>
          <h2 id="co-receipt-title" ref={headingRef} tabIndex={-1} className="co-receipt-title">
            Invoice {receipt.invoiceNumber}
          </h2>
          <p className="co-receipt-status">
            <span className={sandbox ? 'co-receipt-chip is-sandbox' : 'co-receipt-chip'}>
              <CheckCircle2 aria-hidden="true" />
              <span>{sandbox ? 'Paid (Sandbox Receipt)' : 'Paid via Paystack'}</span>
            </span>
            <span className="co-receipt-meta">
              Payment reference <span className="co-mono">{receipt.reference}</span>
            </span>
            <span className="co-receipt-meta">{receipt.periodLabel}</span>
          </p>
        </div>

        <dl className="co-receipt-grid">
          <div className="co-receipt-cell">
            <dt>Plan &amp; cycle</dt>
            <dd>
              {receipt.planName} - {receipt.billingCycle}
            </dd>
          </div>
          <div className="co-receipt-cell">
            <dt>Billed entity</dt>
            <dd>{entity}</dd>
          </div>
          <div className="co-receipt-cell co-receipt-cell--amount">
            <dt>Amount settled</dt>
            <dd>
              <span className="co-receipt-amount">
                {formatCurrencyMinor(receipt.amountMinor, receipt.currency)}
              </span>
              <span className="co-receipt-amount-usd">
                USD {receipt.amountUsd.toLocaleString()} equivalent
              </span>
            </dd>
          </div>
          <div className="co-receipt-cell">
            <dt>Invoice date</dt>
            <dd>{issuedLabel}</dd>
          </div>
          <div className="co-receipt-cell">
            <dt>Billing period</dt>
            <dd>{receipt.periodLabel}</dd>
          </div>
          <div className="co-receipt-cell">
            <dt>Payment reference</dt>
            <dd className="co-mono co-break">{receipt.reference}</dd>
          </div>
        </dl>

        {onboardingFlow ? (
          <p className="co-receipt-next">
            <ShieldCheck aria-hidden="true" />
            <span>
              Next step: finish your profile setup to complete your Tessera onboarding.
            </span>
          </p>
        ) : null}

        <div className="co-receipt-actions no-print">
          {onboardingFlow ? (
            <>
              <Link to="/auth/complete-profile" className="co-btn co-btn--primary co-btn--lg">
                <span>Continue to profile setup</span>
                <ArrowRight aria-hidden="true" />
              </Link>
              <Link to="/org/billing" className="co-btn co-btn--secondary co-btn--lg">
                <span>View billing history</span>
              </Link>
            </>
          ) : (
            <Link to="/org/billing" className="co-btn co-btn--primary co-btn--lg">
              <span>View billing history</span>
              <ArrowRight aria-hidden="true" />
            </Link>
          )}
          <button
            type="button"
            className="co-btn co-btn--secondary co-btn--lg"
            onClick={() => window.print()}
          >
            <Printer aria-hidden="true" />
            <span>Print receipt</span>
          </button>
        </div>

        <p className="co-receipt-foot">
          This receipt reflects the invoice verified by our server and is kept in your workspace
          billing history. If a payment is unclear, do not pay again - contact support at{' '}
          <a href={supportHref} className="co-inline-link">
            {supportEmail}
          </a>{' '}
          with reference <span className="co-mono">{receipt.reference}</span>.
        </p>

        <nav className="co-receipt-links no-print" aria-label="Checkout policies">
          <Link to="/privacy">Privacy Notice</Link>
          <Link to="/terms">Terms of Service</Link>
          <Link to="/refund-policy">No-Refund Policy</Link>
          <a href={PAYSTACK_COMPLIANCE_URL} target="_blank" rel="noopener noreferrer">
            Paystack compliance
            <ExternalLink className="co-ext-icon" aria-hidden="true" />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </nav>
      </article>
    </section>
  );
}
