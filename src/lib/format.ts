export function formatDate(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const d = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

export function formatDateTime(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const d = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

export function formatRelativeDays(days: number): string {
  if (days <= 0) return 'Confirmed today';
  if (days === 1) return 'Confirmed 1d ago';
  if (days < 30) return `Confirmed ${days}d ago`;
  const months = Math.round(days / 30);
  return `Confirmed ${months}mo ago`;
}

export function formatUsd(amount: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatProvenance(tier: string): string {
  const map: Record<string, string> = {
    confirmed: 'Confirmed record',
    user_declared: 'User declared',
    licensed_third_party: 'Licensed source',
    inferred: 'Inferred (unconfirmed)',
    unverified: 'Unverified',
  };
  return map[tier] ?? tier.replace(/_/g, ' ');
}

export function formatCategory(cat: string): string {
  const map: Record<string, string> = {
    investor: 'Investor',
    founder: 'Founder',
    customer: 'Customer',
    partner: 'Partner',
    partnership: 'Partnership',
    hire: 'Hiring',
    recruiting: 'Recruiting',
    advisor: 'Advisor',
    advisory: 'Advisory',
    research: 'Research',
    researcher: 'Researcher',
    mentor: 'Mentor',
    supplier: 'Supplier',
    community: 'Community',
    expert: 'Domain expert',
  };
  return map[cat] ?? cat.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function formatDiscoveryMode(mode: string): string {
  const map: Record<string, string> = {
    intent: 'Intent-based',
    relationship: 'Warm-path',
    internal_network: 'Internal network',
    federated: 'Federated A2A',
    event_ecosystem: 'Events & ecosystems',
    serendipity: 'Serendipity',
    offer_reciprocal: 'Reciprocal offer',
  };
  return map[mode] ?? mode.replace(/_/g, ' ');
}

export function getInitials(label: string): string {
  const parts = label.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'TS';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function parseCsvList(input: string): string[] {
  return input
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function formatUptime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${seconds % 60}s`;
  return `${seconds}s`;
}

/** Copies text to the clipboard and reports whether it actually succeeded. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
