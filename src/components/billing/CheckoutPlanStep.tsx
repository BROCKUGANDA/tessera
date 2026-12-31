import {
  ArrowRight,
  Check,
  CheckCircle2,
  Minus,
  Plus,
  Tag,
} from 'lucide-react';
import clsx from 'clsx';
import {
  formatCurrencyMinor,
  type BillingAddonDef,
  type BillingCycle,
  type BillingPlanDef,
  type CurrencyCode,
  type CurrencyDef,
  type PlanKey,
} from '../../domain/billingAndTools';
import { founderContactEmail } from '../../seo/site';
import type { BillingOverview } from './CheckoutTypes';
import { CheckoutField } from './CheckoutPrimitives';

interface PlanStepProps {
  overview: BillingOverview;
  planKey: PlanKey;
  billingCycle: BillingCycle;
  currency: CurrencyCode;
  extraSeats: number;
  addonKeys: string[];
  promoInput: string;
  appliedPromo: string | null;
  promoError: string | null;
  curDef?: CurrencyDef;
  onSelectPlan: (key: PlanKey) => void;
  onSelectCycle: (cycle: BillingCycle) => void;
  onSelectCurrency: (currency: CurrencyCode) => void;
  onExtraSeatsChange: (next: number) => void;
  onToggleAddon: (key: string) => void;
  onPromoInputChange: (value: string) => void;
  onApplyPromo: (code?: string) => void;
  onContinue: () => void;
}

export function CheckoutPlanStep({
  overview,
  planKey,
  billingCycle,
  currency,
  extraSeats,
  addonKeys,
  promoInput,
  appliedPromo,
  promoError,
  curDef,
  onSelectPlan,
  onSelectCycle,
  onSelectCurrency,
  onExtraSeatsChange,
  onToggleAddon,
  onPromoInputChange,
  onApplyPromo,
  onContinue,
}: PlanStepProps) {
  const selfServePlans = overview.plans.filter((p) => p.monthlyUsd != null && p.monthlyUsd > 0);
  const enterprisePlan = overview.plans.find((p) => p.key === 'enterprise');
  const plan = overview.plans.find((p) => p.key === planKey);
  const currencies = overview.currencies;
  const rate = curDef?.rateFromUsd ?? 1;
  const minorFactor = curDef?.minorFactor ?? 100;
  const includedSeats = plan?.includedSeats ?? 0;
  const maxExtraSeats = plan?.maxExtraSeats ?? 0;
  const totalSeats = includedSeats + extraSeats;
  const annualDiscount = plan?.annualDiscountPercent ?? 20;

  const planMonthlyLabel = (p: BillingPlanDef & { annualDiscountPercent: number }): string => {
    const discount = billingCycle === 'annual' ? 1 - p.annualDiscountPercent / 100 : 1;
    const monthlyMinor = Math.round((p.monthlyUsd ?? 0) * discount * rate * minorFactor);
    return formatCurrencyMinor(monthlyMinor, currency);
  };

  const addonMonthlyLabel = (addon: BillingAddonDef): string => {
    const monthlyUsd =
      billingCycle === 'annual'
        ? Math.round(addon.monthlyUsd * (1 - annualDiscount / 100))
        : addon.monthlyUsd;
    return formatCurrencyMinor(Math.round(monthlyUsd * rate * minorFactor), currency);
  };

  return (
    <div className="co-plan-step">
      <fieldset className="co-fieldset co-cycle-fieldset">
        <legend className="co-legend">Billing cycle</legend>
        <div className="co-cycle-options">
          <label className="co-cycle-option">
            <input
              type="radio"
              className="co-radio-input"
              name="checkout-cycle"
              value="annual"
              checked={billingCycle === 'annual'}
              onChange={() => onSelectCycle('annual')}
            />
            <span className="co-cycle-pill">
              <span className="co-cycle-check" aria-hidden="true">
                <Check />
              </span>
              <span>Annual</span>
              {annualDiscount > 0 ? (
                <span className="co-cycle-save">Save {annualDiscount}%</span>
              ) : null}
            </span>
          </label>
          <label className="co-cycle-option">
            <input
              type="radio"
              className="co-radio-input"
              name="checkout-cycle"
              value="monthly"
              checked={billingCycle === 'monthly'}
              onChange={() => onSelectCycle('monthly')}
            />
            <span className="co-cycle-pill">
              <span className="co-cycle-check" aria-hidden="true">
                <Check />
              </span>
              <span>Monthly</span>
            </span>
          </label>
        </div>
        <p className="co-field-hint">
          Annual billing charges once for 12 months. Monthly billing renews every month; you can
          cancel auto-renewal at any time.
        </p>
      </fieldset>

      <fieldset className="co-fieldset">
        <legend className="co-legend">Select your plan</legend>
        <div className="co-plan-grid" role="presentation">
          {selfServePlans.map((p) => {
            const selected = p.key === planKey;
            return (
              <label key={p.key} className="co-plan-card">
                <input
                  type="radio"
                  className="co-radio-input"
                  name="checkout-plan"
                  value={p.key}
                  checked={selected}
                  onChange={() => onSelectPlan(p.key)}
                />
                <span className="co-plan-inner">
                  <span className="co-plan-top">
                    <span className="co-plan-name">{p.name}</span>
                    <span className="co-plan-mark" aria-hidden="true">
                      {selected ? <Check /> : null}
                    </span>
                  </span>
                  <span className="co-plan-tagline">{p.tagline}</span>
                  <span className="co-plan-price-row">
                    <span className="co-plan-price">{planMonthlyLabel(p)}</span>
                    <span className="co-plan-per">/ mo</span>
                  </span>
                  <span className="co-plan-billing-note">
                    {billingCycle === 'annual'
                      ? `Billed annually - save ${p.annualDiscountPercent}%`
                      : 'Billed monthly'}
                  </span>
                  <span className="co-plan-facts">
                    <span>
                      {p.includedSeats} seat{p.includedSeats === 1 ? '' : 's'} included
                    </span>
                    <span>{p.activeIntentsLimit}</span>
                    <span>{p.retentionLabel}</span>
                  </span>
                  {p.highlights.length > 0 ? (
                    <span className="co-plan-highlights">
                      {p.highlights.map((highlight) => (
                        <span key={highlight} className="co-plan-highlight">
                          <Check aria-hidden="true" />
                          <span>{highlight}</span>
                        </span>
                      ))}
                    </span>
                  ) : null}
                </span>
              </label>
            );
          })}
        </div>
        <div className="co-enterprise">
          <p>
            <strong>{enterprisePlan?.name ?? 'Enterprise'}</strong>{' '}
            {enterprisePlan?.tagline ?? 'Custom quote only.'}
          </p>
          <a
            href={`mailto:${founderContactEmail()}?subject=${encodeURIComponent('Enterprise custom quote - Tessera')}`}
            className="co-inline-link"
          >
            Contact sales for a custom quote
          </a>
        </div>
      </fieldset>

      <div className="co-plan-controls">
        <CheckoutField
          id="checkout-currency"
          label="Billing currency"
          hint={
            curDef?.paystackSupported
              ? 'Settled directly via Paystack in this currency.'
              : 'Indicative estimate; Paystack settles this payment in USD.'
          }
        >
          {(aria) => (
            <select
              id="checkout-currency"
              className="co-input co-select"
              value={currency}
              onChange={(event) => onSelectCurrency(event.target.value as CurrencyCode)}
              {...aria}
            >
              {currencies.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.label} {c.paystackSupported ? '- Direct' : '- Est.'}
                </option>
              ))}
            </select>
          )}
        </CheckoutField>

        <fieldset className="co-fieldset co-seats-field">
          <legend className="co-legend">Extra seats</legend>
          <div className="co-seats-control" role="group" aria-label="Extra seats">
            <button
              type="button"
              className="co-step-btn"
              aria-label="Decrease extra seats"
              disabled={extraSeats <= 0}
              onClick={() => onExtraSeatsChange(Math.max(0, extraSeats - 1))}
            >
              <Minus aria-hidden="true" />
            </button>
            <output className="co-seats-value" aria-label={`Extra seats: ${extraSeats}`}>
              {extraSeats}
            </output>
            <button
              type="button"
              className="co-step-btn"
              aria-label="Increase extra seats"
              disabled={extraSeats >= maxExtraSeats}
              onClick={() => onExtraSeatsChange(Math.min(maxExtraSeats, extraSeats + 1))}
            >
              <Plus aria-hidden="true" />
            </button>
          </div>
          <p className="co-field-hint">
            ${plan?.extraSeatMonthlyUsd ?? 0} per extra seat / month. Total seats: {totalSeats} (
            {includedSeats} included, up to {includedSeats + maxExtraSeats}).
          </p>
        </fieldset>
      </div>

      <fieldset className="co-fieldset">
        <legend className="co-legend">
          Add-ons <span className="co-optional">Optional</span>
        </legend>
        <p className="co-field-hint co-legend-hint">
          Add-ons renew with your plan on the same billing cycle. Annual discounts are reflected in
          your total.
        </p>
        {overview.addons.length === 0 ? (
          <p className="co-empty-note">
            No optional add-ons are available for this workspace right now.
          </p>
        ) : (
          <div className="co-addon-list">
            {overview.addons.map((addon) => {
              const checked = addonKeys.includes(addon.key);
              return (
                <label key={addon.key} className={clsx('co-addon', checked && 'is-checked')}>
                  <input
                    type="checkbox"
                    className="co-check-input"
                    checked={checked}
                    onChange={() => onToggleAddon(addon.key)}
                  />
                  <span className="co-addon-inner">
                    <span className="co-check-box" aria-hidden="true">
                      {checked ? <Check /> : null}
                    </span>
                    <span className="co-addon-copy">
                      <span className="co-addon-name">{addon.name}</span>
                      <span className="co-addon-desc">{addon.description}</span>
                    </span>
                    <span className="co-addon-price">
                      <span>{addonMonthlyLabel(addon)}</span>
                      <span className="co-addon-price-unit">/mo</span>
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        )}
      </fieldset>

      <form
        className="co-promo"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          onApplyPromo();
        }}
      >
        <CheckoutField
          id="checkout-promo"
          label="Promo code"
          optional
          error={promoError}
          hint={appliedPromo ? undefined : "Have a code? Apply it and we'll refresh your total."}
        >
          {(aria) => (
            <div className="co-promo-row">
              <input
                id="checkout-promo"
                type="text"
                className="co-input co-promo-input"
                value={promoInput}
                onChange={(event) => onPromoInputChange(event.target.value.toUpperCase())}
                placeholder="e.g. TESSERA20"
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                {...aria}
              />
              <button type="submit" className="co-btn co-btn--secondary co-btn--md">
                <Tag aria-hidden="true" />
                <span>Apply</span>
              </button>
            </div>
          )}
        </CheckoutField>
        {appliedPromo && !promoError ? (
          <div className="co-promo-applied" role="status">
            <span className="co-promo-applied-label">
              <CheckCircle2 aria-hidden="true" />
              <span>
                Applied <strong>{appliedPromo}</strong>
              </span>
            </span>
            <button type="button" className="co-link-btn" onClick={() => onApplyPromo('')}>
              Remove
            </button>
          </div>
        ) : null}
        {overview.availablePromos.length > 0 && !appliedPromo ? (
          <div className="co-promo-suggestions">
            <span>Available now:</span>
            {overview.availablePromos.slice(0, 3).map((promo) => (
              <button
                key={promo.code}
                type="button"
                className="co-promo-chip"
                title={promo.description}
                onClick={() => onApplyPromo(promo.code)}
              >
                <span className="co-promo-code">{promo.code}</span>
                <span>{promo.discountPercent}% off</span>
              </button>
            ))}
          </div>
        ) : null}
      </form>

      <div className="co-actions co-actions--end">
        <p className="co-actions-note">You'll review everything before paying.</p>
        <button type="button" className="co-btn co-btn--primary co-btn--lg" onClick={onContinue}>
          <span>Continue to billing details</span>
          <ArrowRight aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
