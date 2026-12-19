import clsx from 'clsx';

interface TesseraMarkProps {
  variant?: 'lockup' | 'icon';
  tone?: 'light' | 'dark' | 'monochrome';
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

/**
 * Tessera — two complementary interlocking arcs inspired by the classical
 * tessera hospitalis, a split hospitality token joined only upon mutual consent.
 */
export function TesseraMark({
  variant = 'lockup',
  tone = 'light',
  size = 'md',
  className,
}: TesseraMarkProps) {
  const dim = size === 'sm' ? 20 : size === 'lg' ? 32 : 24;
  const textSize = size === 'sm' ? 'text-base' : size === 'lg' ? 'text-2xl' : 'text-[19px]';

  const leftFill =
    tone === 'monochrome'
      ? 'currentColor'
      : tone === 'dark'
        ? '#4B303B'
        : '#F5EDE5';
  const rightFill =
    tone === 'monochrome'
      ? 'currentColor'
      : tone === 'dark'
        ? '#9B6D44'
        : '#DDC09A';
  const wordColor =
    tone === 'monochrome'
      ? 'text-current'
      : tone === 'dark'
        ? 'text-ink'
        : 'text-salon-ivory';

  const icon = (
    <svg
      width={dim}
      height={dim}
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      {/* Left half-token */}
      <path
        d="M12.6 3.2C6.8 3.9 2.4 8.8 2.4 14.8C2.4 20.1 5.9 24.5 10.8 25.9L12.6 19.6C10.9 18.9 9.7 17.1 9.7 15C9.7 12.6 11.2 10.5 13.4 9.8L12.6 3.2Z"
        fill={leftFill}
      />
      {/* Right complementary half-token */}
      <path
        d="M15.4 24.8C21.2 24.1 25.6 19.2 25.6 13.2C25.6 7.9 22.1 3.5 17.2 2.1L15.4 8.4C17.1 9.1 18.3 10.9 18.3 13C18.3 15.4 16.8 17.5 14.6 18.2L15.4 24.8Z"
        fill={rightFill}
      />
      {/* Center quiet seam node */}
      <circle cx="14" cy="14" r="1.45" fill={rightFill} />
    </svg>
  );

  if (variant === 'icon') {
    return <span className={clsx('inline-flex items-center', className)}>{icon}</span>;
  }

  return (
    <span className={clsx('inline-flex items-center gap-2.5 whitespace-nowrap shrink-0', className)}>
      {icon}
      <span
        className={clsx(
          'font-display font-medium tracking-[-0.015em] leading-none',
          textSize,
          wordColor,
        )}
      >
        Tessera
      </span>
    </span>
  );
}
