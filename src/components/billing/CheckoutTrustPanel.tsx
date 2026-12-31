import { useId } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  Database,
  ExternalLink,
  Lock,
  RefreshCw,
  Send,
  ShieldCheck,
} from 'lucide-react';
import type { BillingCycle } from '../../domain/billingAndTools';
import { founderContactEmail } from '../../seo/site';
import { PAYSTACK_COMPLIANCE_URL } from './CheckoutSession';

function PaystackComplianceLink({ className = 'co-inline-link' }: { className?: string }) {
  return (
    <a
      href={PAYSTACK_COMPLIANCE_URL}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
    >
      Paystack compliance
      <ExternalLink className="co-ext-icon" aria-hidden="true" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/**
 * Reusable trust disclosure. Deliberately states what Paystack does, what
 * Tessera never receives, what Tessera stores/sends, and the renewal /
 * cancellation / no-refund terms without claiming Tessera itself is PCI
 * certified or promising refunds.
 */
export function CheckoutTrustPanel({
  billingCycle = 'monthly',
  variant = 'full',
}: {
  billingCycle?: BillingCycle;
  variant?: 'full' | 'compact';
}) {
  const supportEmail = founderContactEmail();
  const supportHref = `mailto:${supportEmail}?subject=${encodeURIComponent('Tessera billing support')}`;
  const titleId = useId();

  if (variant === 'compact') {
    return (
      <aside className="co-trust-compact" aria-label="Payment security">
        <span className="co-trust-compact-icon" aria-hidden="true">
          <ShieldCheck />
        </span>
        <p>
          <strong>No card or bank details on this page.</strong> Payments are processed by
          Paystack, a <strong>PCI DSS Level 1 Service Provider</strong>. Full card numbers, CVV
          codes, and bank credentials are entered only on Paystack's secure hosted page and are
          never received or stored by Tessera. Billing details you enter here are saved to your
          workspace billing profile when you start payment.{' '}
          <PaystackComplianceLink />
        </p>
      </aside>
    );
  }

  const annual = billingCycle === 'annual';

  return (
    <section className="co-trust" aria-labelledby={titleId}>
      <div className="co-trust-head">
        <span className="co-trust-seal" aria-hidden="true">
          <ShieldCheck />
        </span>
        <div>
          <p className="co-eyebrow">Trust &amp; security</p>
          <h3 id={titleId} className="co-trust-title">
            How your payment is handled
          </h3>
          <p className="co-trust-intro">
            Tessera keeps the payment path narrow: totals are calculated and confirmed on our
            server, and card or bank credentials stay on Paystack's secure hosted page.
          </p>
        </div>
      </div>

      <div className="co-trust-section co-trust-section--lead">
        <h4>
          <Lock aria-hidden="true" />
          <span>Processed by Paystack</span>
        </h4>
        <p>
          Payments are processed by <strong>Paystack</strong>, a{' '}
          <strong>PCI DSS Level 1 Service Provider</strong>. Full card numbers, CVV codes, and
          bank credentials are entered only on Paystack's secure hosted page and are never
          received or stored by Tessera. Tessera does not itself process card or bank
          credentials. <PaystackComplianceLink />.
        </p>
      </div>

      <div className="co-trust-grid">
        <div className="co-trust-section">
          <h4>
            <Database aria-hidden="true" />
            <span>What Tessera stores</span>
          </h4>
          <ul>
            <li>
              Billing contact details you enter: legal name, billing email, address, city, country,
              and tax ID.
            </li>
            <li>Your plan and invoice history, plus payment references.</li>
            <li>Card brand and last 4 digits when Paystack returns them.</li>
            <li>
              Provider customer and authorization identifiers needed for renewals and support.
            </li>
          </ul>
        </div>
        <div className="co-trust-section">
          <h4>
            <Send aria-hidden="true" />
            <span>What Tessera sends to Paystack</span>
          </h4>
          <p>
            To start and reconcile your payment, Tessera sends Paystack your payment email, amount
            and currency, plan composition (plan, billing cycle, seats, add-ons, and any promo or
            proration), the payment reference, and matching metadata.
          </p>
          <p className="co-trust-emphasis">
            <strong>Totals are calculated on Tessera's server.</strong> The browser never sets the
            price, and the total is re-checked when payment starts.
          </p>
        </div>
      </div>

      <div className="co-trust-section">
        <h4>
          <RefreshCw aria-hidden="true" />
          <span>Renewal, cancellation &amp; refunds</span>
        </h4>
        <ul className="co-trust-list--labelled">
          <li>
            <strong>Auto-renewal.</strong> Your subscription renews automatically{' '}
            {annual ? 'each year (every 12 months)' : 'each month'} at the then-current price for
            your configuration, unless you cancel before the renewal date. Promotional discounts,
            proration credits, and one-time adjustments apply to this payment only.
          </li>
          <li>
            <strong>Cancellation.</strong> You can cancel auto-renewal at any time from workspace
            billing. Cancellation stops future renewal charges; you keep paid access through the
            end of the billing period you have already paid for.
          </li>
          <li>
            <strong>No refunds.</strong> All payments are final and non-refundable. Tessera does
            not offer refunds, partial-period refunds, or credits for unused time. Cancellation
            does not generate a refund or credit for the current period. Nothing in this policy
            limits any right that applicable law does not allow to be excluded.
          </li>
        </ul>
      </div>

      <div className="co-trust-section co-trust-section--help">
        <h4>
          <AlertCircle aria-hidden="true" />
          <span>If a payment looks ambiguous</span>
        </h4>
        <p>
          <strong>Do not pay twice.</strong> If you completed a payment but the status is unclear,
          choose <strong>Verify now</strong> or contact support at{' '}
          <a href={supportHref} className="co-inline-link">
            {supportEmail}
          </a>{' '}
          with your payment reference. Payment is confirmed by our server through Paystack
          verification and signed webhooks; your browser returning to this page is never treated
          as proof of payment.
        </p>
        <p>
          If you believe a payment was taken in error, contact support so the charge can be
          reviewed.
        </p>
      </div>

      <div className="co-trust-footer">
        <nav className="co-trust-links" aria-label="Checkout policies">
          <Link to="/privacy">Privacy Notice</Link>
          <Link to="/terms">Terms of Service</Link>
          <Link to="/refund-policy">No-Refund Policy</Link>
          <PaystackComplianceLink className="co-trust-link" />
        </nav>
        <p className="co-trust-contact">
          Questions?{' '}
          <a href={supportHref} className="co-inline-link">
            {supportEmail}
          </a>
        </p>
      </div>
    </section>
  );
}
