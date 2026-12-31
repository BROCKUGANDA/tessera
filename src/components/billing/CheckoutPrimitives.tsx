import { useEffect, useRef, type ReactNode } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';

export function Spinner({ className = '' }: { className?: string }) {
  return <span className={`co-spinner ${className}`.trim()} aria-hidden="true" />;
}

export interface FieldAriaProps {
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
}

/**
 * Brand-styled form field with an explicit id so labels, hints, errors and the
 * error-summary links all reference the same control.
 */
export function CheckoutField({
  id,
  label,
  hint,
  error,
  optional = false,
  className = '',
  children,
}: {
  id: string;
  label: string;
  hint?: ReactNode;
  error?: string | null;
  optional?: boolean;
  className?: string;
  children: (aria: FieldAriaProps) => ReactNode;
}) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = error ? errorId : hintId;
  const aria: FieldAriaProps = {
    ...(describedBy ? { 'aria-describedby': describedBy } : {}),
    ...(error ? { 'aria-invalid': true } : {}),
  };

  return (
    <div className={`co-field ${className}`.trim()}>
      <div className="co-field-head">
        <label htmlFor={id} className="co-field-label">
          {label}
        </label>
        {optional ? <span className="co-optional">Optional</span> : null}
      </div>
      {children(aria)}
      {error ? (
        <p id={errorId} role="alert" className="co-field-error">
          <AlertCircle aria-hidden="true" />
          <span>{error}</span>
        </p>
      ) : hint ? (
        <p id={hintId} className="co-field-hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Inline quote recovery. Payment stays disabled while this is shown; the
 * control is focused when it appears so keyboard and screen-reader users land
 * on the recovery path rather than a disabled pay button.
 */
export function QuoteRecovery({
  message,
  quoting,
  onRetry,
  className = '',
}: {
  message: string;
  quoting: boolean;
  onRetry: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const lastMessage = useRef<string | null>(null);

  useEffect(() => {
    if (message && lastMessage.current !== message) ref.current?.focus();
    lastMessage.current = message;
  }, [message]);

  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="alert"
      className={`co-quote-recovery ${className}`.trim()}
      aria-labelledby="co-quote-recovery-title"
    >
      <span className="co-quote-recovery-icon" aria-hidden="true">
        <AlertCircle />
      </span>
      <div className="co-quote-recovery-body">
        <p id="co-quote-recovery-title" className="co-quote-recovery-title">
          We couldn't recalculate your total
        </p>
        <p className="co-quote-recovery-message">{message}</p>
        <button
          type="button"
          className="co-btn co-btn--secondary co-btn--sm"
          onClick={onRetry}
          disabled={quoting}
        >
          {quoting ? <Spinner /> : <RefreshCw aria-hidden="true" />}
          <span>{quoting ? 'Retrying total...' : 'Retry total'}</span>
        </button>
      </div>
    </div>
  );
}
