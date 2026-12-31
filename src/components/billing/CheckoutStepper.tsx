import { Check } from 'lucide-react';
import { CHECKOUT_STEPS, type CheckoutStep } from './CheckoutTypes';

export function CheckoutStepper({
  step,
  onNavigate,
}: {
  step: CheckoutStep;
  onNavigate: (next: CheckoutStep) => void;
}) {
  return (
    <nav className="co-stepper" aria-label="Checkout progress">
      <ol className="co-stepper-list">
        {CHECKOUT_STEPS.map((item, index) => {
          const state = item.id < step ? 'complete' : item.id === step ? 'current' : 'upcoming';
          const marker = (
            <span className="co-stepper-marker" aria-hidden="true">
              {state === 'complete' ? <Check /> : item.id}
            </span>
          );
          const text = (
            <span className="co-stepper-text">
              <span className="co-stepper-kicker">
                Step {item.id}
                {state === 'complete' ? ' - Done' : state === 'current' ? ' of 3' : ''}
              </span>
              <span className="co-stepper-label">{item.label}</span>
            </span>
          );
          return (
            <li key={item.id} className={`co-stepper-item co-stepper-item--${state}`}>
              {state === 'complete' ? (
                <button
                  type="button"
                  className="co-stepper-control"
                  onClick={() => onNavigate(item.id)}
                  aria-label={`Step ${item.id} of 3: ${item.label} - completed, go back`}
                >
                  {marker}
                  {text}
                </button>
              ) : (
                <span
                  className="co-stepper-control"
                  aria-current={state === 'current' ? 'step' : undefined}
                >
                  {marker}
                  {text}
                </span>
              )}
              {index < CHECKOUT_STEPS.length - 1 ? (
                <span className="co-stepper-connector" aria-hidden="true" />
              ) : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
