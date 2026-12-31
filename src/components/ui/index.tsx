import {
  Component,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useState,
  type ButtonHTMLAttributes,
  type ErrorInfo,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import clsx from 'clsx';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  EyeOff,
  Info,
  X,
} from 'lucide-react';
import { getInitials } from '../../lib/format';
import { isChunkLoadError } from '../../lib/chunkLoadRecovery';

// ---------------------------------------------------------------------------
// Button
// ---------------------------------------------------------------------------
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'champagne' | 'outline-light';
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
}

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled,
  className,
  children,
  type = 'button',
  ...rest
}: ButtonProps) {
  const base =
    'inline-flex items-center justify-center gap-2 font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed rounded-[4px]';
  const sizes = {
    sm: 'h-9 px-3 text-xs',
    md: 'h-10 px-4 text-sm',
    lg: 'h-11 px-5 text-sm',
  }[size];
  const variants = {
    primary: 'bg-accent text-accent-ink hover:bg-accent-hover',
    secondary: 'bg-surface border border-line-strong text-ink hover:bg-surface-hover',
    ghost: 'bg-transparent text-ink-secondary hover:bg-surface-muted hover:text-ink',
    danger: 'bg-tone-danger text-white hover:opacity-90 dark:text-[#1D0F13]',
    champagne: 'bg-salon-gold text-[#1D1118] hover:bg-[#E7CEAD] font-semibold',
    'outline-light': 'border border-salon-ivory/35 text-salon-ivory hover:bg-salon-ivory/10',
  }[variant];

  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={clsx(base, sizes, variants, className)}
      {...rest}
    >
      {loading && (
        <span
          aria-hidden="true"
          className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
        />
      )}
      {children}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Form controls
// ---------------------------------------------------------------------------
const inputBase =
  'w-full rounded-[4px] border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-muted transition-colors focus:border-accent disabled:opacity-60';

// Propagated from Field to Input/Textarea/Select so label/aria wiring survives
// arbitrary wrapper markup (e.g. a relative container around a password input).
interface FieldContextValue {
  id: string;
  describedBy?: string;
  invalid: boolean;
}
const FieldContext = createContext<FieldContextValue | null>(null);

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  const field = useContext(FieldContext);
  return (
    <input
      id={rest.id ?? field?.id}
      aria-invalid={rest['aria-invalid'] ?? (field?.invalid ? true : undefined)}
      aria-describedby={rest['aria-describedby'] ?? field?.describedBy}
      className={clsx(inputBase, 'h-10', className)}
      {...rest}
    />
  );
}

export function Textarea({ className, rows = 4, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const field = useContext(FieldContext);
  return (
    <textarea
      id={rest.id ?? field?.id}
      aria-invalid={rest['aria-invalid'] ?? (field?.invalid ? true : undefined)}
      aria-describedby={rest['aria-describedby'] ?? field?.describedBy}
      rows={rows}
      className={clsx(inputBase, 'py-2.5 leading-relaxed', className)}
      {...rest}
    />
  );
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  const field = useContext(FieldContext);
  return (
    <select
      id={rest.id ?? field?.id}
      aria-invalid={rest['aria-invalid'] ?? (field?.invalid ? true : undefined)}
      aria-describedby={rest['aria-describedby'] ?? field?.describedBy}
      className={clsx(inputBase, 'h-10 pr-8', className)}
      {...rest}
    >
      {children}
    </select>
  );
}

export function Field({
  label,
  hint,
  error,
  required,
  children,
  className,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  required?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  const errorId = useId();
  const hintId = useId();
  const describedBy =
    [error ? errorId : null, !error && hint ? hintId : null].filter(Boolean).join(' ') || undefined;
  return (
    <FieldContext.Provider value={{ id, describedBy, invalid: Boolean(error) }}>
      <div className={clsx('space-y-1.5', className)}>
        <label htmlFor={id} className="block text-xs font-medium tracking-[0.01em] text-ink-secondary">
          {label}
          {required && <span className="ml-0.5 text-tone-danger" aria-hidden="true">*</span>}
        </label>
        <div>{children}</div>
        {error ? (
          <p id={errorId} role="alert" className="text-xs text-tone-danger">{error}</p>
        ) : hint ? (
          <p id={hintId} className="text-xs leading-relaxed text-ink-muted">{hint}</p>
        ) : null}
      </div>
    </FieldContext.Provider>
  );
}

export function Switch({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={clsx(
        'relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors disabled:opacity-45 disabled:cursor-not-allowed',
        checked ? 'border-accent bg-accent' : 'border-line-strong bg-surface-muted',
      )}
    >
      <span
        className={clsx(
          'inline-block h-4 w-4 rounded-full transition-transform',
          checked
            ? 'translate-x-5.5 bg-accent-ink'
            : 'translate-x-0.5 bg-ink-muted',
        )}
      />
    </button>
  );
}

// ---------------------------------------------------------------------------
// Surface & Headers
// ---------------------------------------------------------------------------
export function Surface({
  children,
  className,
  padding = 'md',
}: {
  children: ReactNode;
  className?: string;
  padding?: 'none' | 'sm' | 'md' | 'lg';
}) {
  const pad = { none: '', sm: 'p-4', md: 'p-5 sm:p-6', lg: 'p-6 sm:p-8' }[padding];
  return (
    <div className={clsx('rounded-[6px] border border-line bg-surface', pad, className)}>
      {children}
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  className,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={clsx(
        'flex flex-col gap-4 border-b border-line pb-5 sm:flex-row sm:items-end sm:justify-between',
        className,
      )}
    >
      <div className="min-w-0 space-y-1">
        {eyebrow && (
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-warm">
            {eyebrow}
          </p>
        )}
        <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink sm:text-[26px]">
          {title}
        </h1>
        {description && (
          <p className="max-w-2xl text-sm leading-relaxed text-ink-muted">{description}</p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2.5 shrink-0">{actions}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Zero-pill metadata & accessible status line (icon + label, never color-only)
// ---------------------------------------------------------------------------
export function MetaLine({
  items,
  className,
  mono,
}: {
  items: Array<string | number | null | undefined | false>;
  className?: string;
  mono?: boolean;
}) {
  const filtered = items.filter((v): v is string | number => v !== null && v !== undefined && v !== false && String(v).length > 0);
  if (filtered.length === 0) return null;
  return (
    <p
      className={clsx(
        'flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-muted',
        mono && 'font-mono tabular-nums',
        className,
      )}
    >
      {filtered.map((item, idx) => (
        <span key={`${idx}-${String(item)}`} className="inline-flex items-center gap-2">
          {idx > 0 && (
            <span aria-hidden="true" className="text-line-strong">
              ·
            </span>
          )}
          <span>{item}</span>
        </span>
      ))}
    </p>
  );
}

export type StatusTone = 'ok' | 'warn' | 'danger' | 'blind' | 'neutral';

export function StatusLine({
  tone = 'neutral',
  label,
  className,
}: {
  tone?: StatusTone;
  label: string;
  className?: string;
}) {
  const map: Record<StatusTone, { icon: typeof Info; cls: string }> = {
    ok: { icon: CheckCircle2, cls: 'text-tone-ok' },
    warn: { icon: Clock, cls: 'text-tone-warn' },
    danger: { icon: AlertCircle, cls: 'text-tone-danger' },
    blind: { icon: EyeOff, cls: 'text-tone-blind' },
    neutral: { icon: Info, cls: 'text-ink-muted' },
  };
  const { icon: Icon, cls } = map[tone];
  return (
    <span className={clsx('inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap', cls, className)}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function AvatarMonogram({
  label,
  blind = false,
  size = 'md',
  className,
}: {
  label: string;
  blind?: boolean;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const dims = { sm: 'h-8 w-8 text-[11px]', md: 'h-10 w-10 text-xs', lg: 'h-12 w-12 text-sm' }[size];
  return (
    <span
      aria-hidden="true"
      className={clsx(
        'inline-flex shrink-0 items-center justify-center rounded-full border font-mono font-medium',
        dims,
        blind
          ? 'border-dashed border-line-strong bg-surface-muted text-tone-blind'
          : 'border-line bg-salon-aubergine text-salon-gold dark:bg-salon-wine',
        className,
      )}
    >
      {blind ? <EyeOff className="h-3.5 w-3.5" /> : getInitials(label)}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Interactive Tabs (underline) & Segmented Control
// ---------------------------------------------------------------------------
export function Tabs({
  items,
  value,
  onChange,
  className,
}: {
  items: Array<{ value: string; label: string; count?: number }>;
  value: string;
  onChange: (next: string) => void;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      className={clsx('flex items-center gap-6 overflow-x-auto border-b border-line', className)}
    >
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.value)}
            className={clsx(
              'relative -mb-px flex items-center gap-1.5 whitespace-nowrap border-b-2 pb-3 pt-1 text-sm font-medium transition-colors cursor-pointer',
              active
                ? 'border-accent text-ink'
                : 'border-transparent text-ink-muted hover:text-ink',
            )}
          >
            <span>{item.label}</span>
            {typeof item.count === 'number' && (
              <span className="font-mono text-[11px] tabular-nums text-ink-muted">
                {item.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function SegmentedControl({
  items,
  value,
  onChange,
  className,
}: {
  items: Array<{ value: string; label: string }>;
  value: string;
  onChange: (next: string) => void;
  className?: string;
}) {
  return (
    <div
      role="group"
      className={clsx(
        'inline-flex flex-wrap items-center gap-1 rounded-[5px] border border-line bg-surface-muted p-1',
        className,
      )}
    >
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(item.value)}
            className={clsx(
              'rounded-[3px] px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer',
              active
                ? 'bg-surface text-ink shadow-xs border border-line'
                : 'text-ink-muted hover:text-ink border border-transparent',
            )}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Dialog & Drawer
// ---------------------------------------------------------------------------
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  maxWidth = 'max-w-lg',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  maxWidth?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#140B10]/70 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className={clsx('flex max-h-[88vh] w-full flex-col rounded-[6px] border border-line bg-surface shadow-xl', maxWidth)}>
        <div className="flex items-start justify-between gap-4 border-b border-line px-6 py-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-ink">{title}</h2>
            {description && <p className="text-xs leading-relaxed text-ink-muted">{description}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="rounded-[4px] p-1.5 text-ink-muted hover:bg-surface-muted hover:text-ink cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer && (
          <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-line px-6 py-4">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[#140B10]/55" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" aria-label="Close panel" onClick={onClose} className="flex-1 cursor-default" />
      <aside className="flex h-full w-full max-w-md flex-col border-l border-line bg-surface shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-line px-6 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-ink">{title}</h2>
            {subtitle && <p className="mt-0.5 truncate text-xs text-ink-muted">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close drawer"
            className="rounded-[4px] p-1.5 text-ink-muted hover:bg-surface-muted hover:text-ink cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
      </aside>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Feedback: Alert, EmptyState, Skeleton, Toast, ErrorBoundary
// ---------------------------------------------------------------------------
export function Alert({
  tone = 'info',
  title,
  children,
  className,
}: {
  tone?: 'info' | 'ok' | 'warn' | 'danger';
  title?: string;
  children: ReactNode;
  className?: string;
}) {
  const styles = {
    info: 'border-line bg-surface-muted text-ink-secondary',
    ok: 'border-tone-ok/30 bg-tone-ok/8 text-ink',
    warn: 'border-tone-warn/35 bg-tone-warn/10 text-ink',
    danger: 'border-tone-danger/35 bg-tone-danger/10 text-ink',
  }[tone];
  const Icon = tone === 'ok' ? CheckCircle2 : tone === 'warn' ? Clock : tone === 'danger' ? AlertCircle : Info;
  const iconColor =
    tone === 'ok'
      ? 'text-tone-ok'
      : tone === 'warn'
        ? 'text-tone-warn'
        : tone === 'danger'
          ? 'text-tone-danger'
          : 'text-ink-muted';

  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={clsx('flex gap-3 rounded-[5px] border p-4 text-sm', styles, className)}>
      <Icon className={clsx('mt-0.5 h-4 w-4 shrink-0', iconColor)} aria-hidden="true" />
      <div className="min-w-0 space-y-1">
        {title && <p className="font-medium text-ink">{title}</p>}
        <div className="text-xs leading-relaxed text-ink-secondary">{children}</div>
      </div>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
  className,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={clsx('flex flex-col items-start justify-center rounded-[6px] border border-dashed border-line-strong bg-surface-muted/50 px-6 py-12', className)}>
      <h3 className="text-base font-semibold text-ink">{title}</h3>
      <p className="mt-1.5 max-w-md text-sm leading-relaxed text-ink-muted">{description}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={clsx('rounded-[4px] bg-surface-muted', className)} />;
}

interface ToastItem {
  id: string;
  message: string;
  tone: 'ok' | 'danger' | 'info';
}

const ToastContext = createContext<{ pushToast: (message: string, tone?: 'ok' | 'danger' | 'info') => void } | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const pushToast = useCallback((message: string, tone: 'ok' | 'danger' | 'info' = 'ok') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setItems((prev) => [...prev.slice(-2), { id, message, tone }]);
    window.setTimeout(() => {
      setItems((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  return (
    <ToastContext.Provider value={{ pushToast }}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-full max-w-sm flex-col gap-2 px-4 sm:px-0"
      >
        {items.map((t) => (
          <div
            key={t.id}
            className="pointer-events-auto flex items-start justify-between gap-3 rounded-[5px] border border-salon-gold/30 bg-salon-aubergine px-4 py-3 text-xs text-salon-ivory shadow-lg"
          >
            <span className="leading-relaxed">{t.message}</span>
            <button
              type="button"
              onClick={() => setItems((prev) => prev.filter((x) => x.id !== t.id))}
              aria-label="Dismiss notification"
              className="text-salon-blush hover:text-salon-ivory cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside ToastProvider');
  return ctx;
}

// ---------------------------------------------------------------------------
// Badge & Chip (compact metadata, no pill sandwiches)
// ---------------------------------------------------------------------------
export function Badge({ children, tone = 'neutral', className }: { children: ReactNode; tone?: StatusTone; className?: string }) {
  const cls = {
    ok: 'text-tone-ok border-tone-ok/30',
    warn: 'text-tone-warn border-tone-warn/35',
    danger: 'text-tone-danger border-tone-danger/35',
    blind: 'text-tone-blind border-tone-blind/30',
    neutral: 'text-ink-muted border-line',
  }[tone];
  return (
    <span className={clsx('inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-0.5 text-[11px] font-medium', cls, className)}>
      {children}
    </span>
  );
}

export function Chip({ children, onRemove, className }: { children: ReactNode; onRemove?: () => void; className?: string }) {
  return (
    <span className={clsx('inline-flex items-center gap-1 rounded-[3px] border border-line bg-surface-muted px-2 py-0.5 text-xs text-ink-secondary', className)}>
      {children}
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label="Remove" className="text-ink-muted hover:text-ink cursor-pointer">
          <X className="h-3 w-3" />
        </button>
      )}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Progress bar
// ---------------------------------------------------------------------------
export function Progress({ value, max = 100, className }: { value: number; max?: number; className?: string }) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  return (
    <div className={clsx('h-1.5 w-full overflow-hidden rounded-[2px] bg-line', className)} role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max}>
      <div className="h-full rounded-[2px] bg-accent transition-[width]" style={{ width: `${pct}%` }} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Stepper
// ---------------------------------------------------------------------------
export function Stepper({ steps, current, className }: { steps: string[]; current: number; className?: string }) {
  return (
    <ol className={clsx('flex items-center gap-2', className)}>
      {steps.map((s, i) => (
        <li key={s} className="flex items-center gap-2">
          <span
            className={clsx(
              'flex h-6 w-6 items-center justify-center rounded-full border text-[11px] font-medium',
              i < current ? 'border-tone-ok bg-tone-ok text-white' : i === current ? 'border-accent bg-accent text-accent-ink' : 'border-line text-ink-muted',
            )}
          >
            {i < current ? <CheckCircle2 className="h-3.5 w-3.5" /> : i + 1}
          </span>
          <span className={clsx('text-xs', i === current ? 'font-medium text-ink' : 'text-ink-muted')}>{s}</span>
          {i < steps.length - 1 && <span className="h-px w-6 bg-line" />}
        </li>
      ))}
    </ol>
  );
}

export class ErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; message: string; staleChunk: boolean }
> {
  state = { hasError: false, message: '', staleChunk: false };

  static getDerivedStateFromError(error: Error) {
    return {
      hasError: true,
      message: error.message || 'An unexpected interface error occurred.',
      staleChunk: isChunkLoadError(error),
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Surface render failures in production instead of swallowing them silently.
    console.error('[Tessera UI] Render error:', error);
    if (import.meta.env.DEV) {
      console.debug('[Tessera UI] Render error info:', info.componentStack);
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-canvas p-6">
          <Surface className="max-w-md space-y-4">
            <h1 className="font-display text-2xl text-ink">
              {this.state.staleChunk ? 'A new version of Tessera is available' : 'Unable to render this view'}
            </h1>
            <p className="text-sm leading-relaxed text-ink-muted">
              {this.state.staleChunk
                ? 'This tab is running an earlier build. Reload to load the current workspace.'
                : this.state.message}
            </p>
            <Button onClick={() => window.location.reload()}>Reload workspace</Button>
          </Surface>
        </div>
      );
    }
    return this.props.children;
  }
}
