import { useEffect, useRef } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CreditCard,
  Landmark,
  Smartphone,
} from 'lucide-react';
import clsx from 'clsx';
import type { PaystackChannel } from '../../domain/billingAndTools';
import type { DetailsErrors, DetailsValues } from './CheckoutTypes';
import { CheckoutField } from './CheckoutPrimitives';
import { CheckoutTrustPanel } from './CheckoutTrustPanel';

const CHANNELS: Array<{
  key: PaystackChannel;
  label: string;
  desc: string;
  icon: typeof CreditCard;
}> = [
  { key: 'card', label: 'Card', desc: 'Visa, Mastercard, Verve', icon: CreditCard },
  { key: 'bank_transfer', label: 'Bank transfer', desc: 'Instant virtual account', icon: Landmark },
  { key: 'ussd', label: 'USSD', desc: 'Nigerian bank codes', icon: Smartphone },
  { key: 'mobile_money', label: 'Mobile Money', desc: 'MTN, Vodafone, M-Pesa', icon: Smartphone },
  { key: 'bank', label: 'Direct bank', desc: 'Pay with bank account', icon: Landmark },
];

interface DetailsStepProps {
  values: DetailsValues;
  errors: DetailsErrors;
  errorFocusKey: number;
  channel: PaystackChannel;
  onFieldChange: (field: keyof DetailsValues, value: string) => void;
  onChannelChange: (channel: PaystackChannel) => void;
  onBack: () => void;
  onContinue: () => void;
}

export function CheckoutDetailsStep({
  values,
  errors,
  errorFocusKey,
  channel,
  onFieldChange,
  onChannelChange,
  onBack,
  onContinue,
}: DetailsStepProps) {
  const summaryRef = useRef<HTMLDivElement>(null);
  const hasErrors = Boolean(errors.legalName || errors.billingEmail);

  useEffect(() => {
    if (errorFocusKey > 0 && hasErrors) summaryRef.current?.focus();
    // Only a fresh validation attempt should move focus; clearing an error
    // while typing must never pull focus out of the field.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [errorFocusKey]);

  const focusField = (id: string) => {
    const field = document.getElementById(id);
    if (field instanceof HTMLElement) field.focus();
  };

  return (
    <form
      className="co-details-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onContinue();
      }}
    >
      {hasErrors ? (
        <div
          ref={summaryRef}
          tabIndex={-1}
          role="alert"
          className="co-error-summary"
          aria-labelledby="co-details-error-title"
        >
          <span className="co-error-summary-icon" aria-hidden="true">
            <AlertCircle />
          </span>
          <div>
            <p id="co-details-error-title" className="co-error-summary-title">
              Please check your billing details
            </p>
            <ul className="co-error-summary-list">
              {errors.legalName ? (
                <li>
                  <a
                    href="#checkout-legal-name"
                    className="co-error-link"
                    onClick={(event) => {
                      event.preventDefault();
                      focusField('checkout-legal-name');
                    }}
                  >
                    {errors.legalName}
                  </a>
                </li>
              ) : null}
              {errors.billingEmail ? (
                <li>
                  <a
                    href="#checkout-billing-email"
                    className="co-error-link"
                    onClick={(event) => {
                      event.preventDefault();
                      focusField('checkout-billing-email');
                    }}
                  >
                    {errors.billingEmail}
                  </a>
                </li>
              ) : null}
            </ul>
          </div>
        </div>
      ) : null}

      <fieldset className="co-fieldset">
        <legend className="co-legend">Billing entity</legend>
        <p className="co-field-hint co-legend-hint">
          These details appear on invoices and are saved to your workspace billing profile when you
          start payment. Everything is editable.
        </p>
        <div className="co-form-grid">
          <CheckoutField
            id="checkout-legal-name"
            label="Legal entity name"
            error={errors.legalName}
            hint={errors.legalName ? undefined : 'As it should appear on invoices and receipts.'}
          >
            {(aria) => (
              <input
                id="checkout-legal-name"
                name="legalName"
                type="text"
                className="co-input"
                value={values.legalName}
                onChange={(event) => onFieldChange('legalName', event.target.value)}
                placeholder="e.g. Meridian Capital Partners"
                autoComplete="organization"
                {...aria}
              />
            )}
          </CheckoutField>

          <CheckoutField
            id="checkout-billing-email"
            label="Billing email"
            error={errors.billingEmail}
            hint={
              errors.billingEmail
                ? undefined
                : 'Receipts and payment correspondence are sent here.'
            }
          >
            {(aria) => (
              <input
                id="checkout-billing-email"
                name="billingEmail"
                type="email"
                inputMode="email"
                className="co-input"
                value={values.billingEmail}
                onChange={(event) => onFieldChange('billingEmail', event.target.value)}
                placeholder="finance@company.com"
                autoComplete="email"
                {...aria}
              />
            )}
          </CheckoutField>

          <CheckoutField
            id="checkout-address-line"
            label="Street address"
            optional
            className="co-field--full"
          >
            {(aria) => (
              <input
                id="checkout-address-line"
                name="addressLine"
                type="text"
                className="co-input"
                value={values.addressLine}
                onChange={(event) => onFieldChange('addressLine', event.target.value)}
                placeholder="14 Adeola Odeku Street"
                autoComplete="street-address"
                {...aria}
              />
            )}
          </CheckoutField>

          <CheckoutField id="checkout-city" label="City" optional>
            {(aria) => (
              <input
                id="checkout-city"
                name="city"
                type="text"
                className="co-input"
                value={values.city}
                onChange={(event) => onFieldChange('city', event.target.value)}
                placeholder="Lagos"
                autoComplete="address-level2"
                {...aria}
              />
            )}
          </CheckoutField>

          <CheckoutField id="checkout-country" label="Country">
            {(aria) => (
              <input
                id="checkout-country"
                name="country"
                type="text"
                className="co-input"
                value={values.country}
                onChange={(event) => onFieldChange('country', event.target.value)}
                placeholder="Nigeria"
                autoComplete="country-name"
                {...aria}
              />
            )}
          </CheckoutField>

          <CheckoutField
            id="checkout-tax-id"
            label="Tax / VAT / TIN ID"
            optional
            className="co-field--full"
          >
            {(aria) => (
              <input
                id="checkout-tax-id"
                name="taxId"
                type="text"
                className="co-input"
                value={values.taxId}
                onChange={(event) => onFieldChange('taxId', event.target.value)}
                placeholder="TIN / VAT number"
                autoComplete="off"
                {...aria}
              />
            )}
          </CheckoutField>
        </div>
      </fieldset>

      <fieldset className="co-fieldset">
        <legend className="co-legend">Payment preference</legend>
        <p className="co-field-hint co-legend-hint">
          Choose how you'd like to pay, or leave the default. Paystack shows the methods available
          for your region and currency; the final options are confirmed on its hosted page.
        </p>
        <div className="co-channel-grid">
          {CHANNELS.map((item) => {
            const Icon = item.icon;
            const checked = channel === item.key;
            return (
              <label key={item.key} className="co-channel-card">
                <input
                  type="radio"
                  className="co-radio-input"
                  name="checkout-channel"
                  value={item.key}
                  checked={checked}
                  onChange={() => onChannelChange(item.key)}
                />
                <span className={clsx('co-channel-inner', checked && 'is-selected')}>
                  <span className="co-channel-icon" aria-hidden="true">
                    <Icon />
                  </span>
                  <span className="co-channel-text">
                    <span className="co-channel-name">{item.label}</span>
                    <span className="co-channel-desc">{item.desc}</span>
                  </span>
                  <span className="co-channel-mark" aria-hidden="true">
                    {checked ? <Check /> : null}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>

      <CheckoutTrustPanel variant="compact" />

      <div className="co-actions co-actions--split">
        <button type="button" className="co-btn co-btn--secondary co-btn--lg" onClick={onBack}>
          <ArrowLeft aria-hidden="true" />
          <span>Back to plan</span>
        </button>
        <button type="submit" className="co-btn co-btn--primary co-btn--lg">
          <span>Continue to review &amp; pay</span>
          <ArrowRight aria-hidden="true" />
        </button>
      </div>
    </form>
  );
}
