import { calculateTax, type TaxConfiguration } from './commercial/tax.ts';

export type PlanKey = 'free' | 'professional' | 'team' | 'network' | 'enterprise';
/** Plans sold publicly. All active commercial tiers are self-serve except Enterprise (custom quote). */
export const PUBLIC_PLAN_KEYS = ['free', 'professional', 'team', 'network', 'enterprise'] as const;
export type BillingCycle = 'monthly' | 'annual';
export type CurrencyCode = 'USD' | 'NGN' | 'GBP' | 'EUR' | 'GHS' | 'KES' | 'ZAR';
export type PaystackChannel = 'card' | 'bank_transfer' | 'ussd' | 'mobile_money' | 'bank';

// ---------------------------------------------------------------------------
// Public plan value presentation
// ---------------------------------------------------------------------------

/** Presentation grouping used by pricing cards, the comparison matrix and checkout. */
export type PlanEntitlementCategory = 'capacity' | 'discovery' | 'governance' | 'integrations' | 'baseline';
/**
 * How an entitlement is backed:
 * - `limit`: numeric allowance from the active plan version / usage gate.
 * - `feature`: boolean feature gate from the active plan version / PLAN_FEATURE_MIN_PLAN.
 * - `baseline`: all-plan platform right that is never sold as an upgrade (consent rooms, etc.).
 */
export type PlanEntitlementKind = 'limit' | 'feature' | 'baseline';

/**
 * Normalized, customer-facing value derived from enforced plan features and
 * shared baseline rights. Additive to the public plan catalog: values never
 * replace the authoritative `features` / `usageLimits` payload.
 */
export interface PlanEntitlement {
  /** Stable machine key (enforced feature key for limit/feature entries). */
  key: string;
  /** Customer-facing row label. */
  label: string;
  /** Customer-facing value, e.g. "10 / month", "1 active agent", "Included", "Unlimited". */
  value: string;
  category: PlanEntitlementCategory;
  kind: PlanEntitlementKind;
  /** Enforced `plan_features` key, or null for all-plan baseline rights. */
  featureKey: string | null;
  /** True when the plan includes the capability/allowance. */
  included: boolean;
  /** Normalized numeric value; null for unlimited, custom or non-numeric entries. */
  limit: number | null;
  /** True when the allowance is unlimited (e.g. Enterprise standing intentions). */
  unlimited: boolean;
  /** True for entries available identically on every public plan. */
  shared: boolean;
  /** Normalized unit, e.g. "seats", "agents", "runs/month", "days". */
  unit: string;
}

/** Non-gated commercial/support commitments attached to a plan (not entitlement gates). */
export const PLAN_COMMERCIAL_TERMS: Record<PlanKey, readonly string[]> = {
  free: [],
  professional: [],
  team: [],
  network: [],
  enterprise: ['DPA support & security review', 'Custom contract & procurement terms'],
};

export interface BillingPlanDef {
  key: PlanKey;
  name: string;
  tagline: string;
  /** Short "best for" audience label for pricing and signup choice cards. */
  bestFor: string;
  /** Self-serve monthly USD price. `null` = custom-quote only plan (Enterprise): no self-serve price, no checkout. */
  monthlyUsd: number | null;
  includedSeats: number;
  extraSeatMonthlyUsd: number;
  maxExtraSeats: number;
  activeIntentsLimit: string;
  retentionLabel: string;
  highlights: string[];
}

export const BILLING_PLANS: Record<PlanKey, BillingPlanDef> = {
  free: {
    key: 'free',
    name: 'Free',
    tagline: 'A private discovery workspace for evaluating Tessera.',
    bestFor: 'Evaluating Tessera privately before choosing a paid tier',
    monthlyUsd: 0,
    includedSeats: 1,
    extraSeatMonthlyUsd: 0,
    maxExtraSeats: 0,
    activeIntentsLimit: '1 active standing intention',
    retentionLabel: '30-day audit retention',
    highlights: [
      '1 seat · 1 active standing intention',
      '10 discovery runs & 10 AI tasks / month · 2 introductions / month',
      'Mutual-consent rooms, templates & .ics export included',
    ],
  },
  professional: {
    key: 'professional',
    name: 'Pro',
    tagline: 'For independent founders, advisors, and principals.',
    bestFor: 'Independent founders, advisors and principals',
    monthlyUsd: 95,
    includedSeats: 1,
    extraSeatMonthlyUsd: 65,
    maxExtraSeats: 4,
    activeIntentsLimit: '5 active standing intentions',
    retentionLabel: '90-day audit retention',
    highlights: [
      '1 active agent · 5 active standing intentions',
      '50 discovery runs & 100 AI tasks / month · 10 introductions / month',
      '90-day audit retention · up to 4 extra seats',
    ],
  },
  team: {
    key: 'team',
    name: 'Business',
    tagline: 'Shared org graph with private-by-default boundaries.',
    bestFor: 'Growing teams building a shared relationship graph',
    monthlyUsd: 490,
    includedSeats: 15,
    extraSeatMonthlyUsd: 35,
    maxExtraSeats: 35,
    activeIntentsLimit: '40 active standing intentions',
    retentionLabel: '365-day audit retention',
    highlights: [
      '15 seats · 5 active agents · 40 active standing intentions',
      '250 discovery runs, 50 introductions, 250 A2A requests & 500 AI tasks / month',
      'Shared org graph & CSV/vCard import · API keys & signed webhooks · allowlisted A2A gateway',
    ],
  },
  network: {
    key: 'network',
    name: 'Network',
    tagline: 'For funds, accelerators, and curated member guilds.',
    bestFor: 'Funds, accelerators and curated member guilds',
    monthlyUsd: 1400,
    includedSeats: 50,
    extraSeatMonthlyUsd: 28,
    maxExtraSeats: 150,
    activeIntentsLimit: '150 active standing intentions',
    retentionLabel: '730-day audit retention',
    highlights: [
      '50 seats · 25 active agents · 150 active standing intentions',
      '1,000 discovery runs, 200 introductions, 1,000 A2A requests & 2,000 AI tasks / month',
      'OIDC SSO readiness · compliance readiness workbench · curated salons & referrals',
    ],
  },
  enterprise: {
    key: 'enterprise',
    name: 'Enterprise',
    tagline: 'Dedicated governance, SAML/SCIM readiness, and retention.',
    bestFor: 'Institutions needing custom governance, SSO and retention',
    // Custom-quote only: no self-serve monthly price, no checkout, no Paystack
    // plan code in the self-serve catalog. Buyers contact sales for a custom
    // quote (pricing page 'Contact sales - custom'). The plan key stays first
    // class internally for feature gating (SAML/SCIM ranks enterprise).
    monthlyUsd: null,
    includedSeats: 250,
    extraSeatMonthlyUsd: 18,
    maxExtraSeats: 750,
    activeIntentsLimit: 'Unlimited standing intentions',
    retentionLabel: 'Custom (up to 10 years)',
    highlights: [
      '250 seats · unlimited standing intentions',
      'SAML 2.0 + SCIM 2.0 provisioning · custom retention up to 10 years',
      'Compliance workbench · DPA support & security review',
    ],
  },
};

export interface BillingAddonDef {
  key: string;
  name: string;
  description: string;
  monthlyUsd: number;
}

export const BILLING_ADDONS: BillingAddonDef[] = [
  {
    key: 'a2a_relay',
    name: 'Dedicated A2A Relay Pack',
    description: 'Higher federated overlap query quotas and priority remote-agent verification.',
    monthlyUsd: 180,
  },
  {
    key: 'audit_archive_7y',
    name: '7-Year Extended Audit Archive',
    description: 'Long-term immutable SHA-256 ledger retention and scheduled CSV/JSON exports.',
    monthlyUsd: 240,
  },
  {
    key: 'concierge_onboarding',
    name: 'Priority Concierge Onboarding',
    description: 'Assisted CSV/CRM migration, SSO metadata pairing, and governance review.',
    monthlyUsd: 350,
  },
];

export interface CurrencyDef {
  code: CurrencyCode;
  symbol: string;
  label: string;
  rateFromUsd: number; // Indicative FX rate for multi-currency Paystack quotes
  minorFactor: number;
  paystackSupported: boolean;
}

export const CURRENCIES: Record<CurrencyCode, CurrencyDef> = {
  NGN: { code: 'NGN', symbol: '₦', label: 'Nigerian Naira (NGN)', rateFromUsd: 1580, minorFactor: 100, paystackSupported: true },
  USD: { code: 'USD', symbol: '$', label: 'US Dollar (USD)', rateFromUsd: 1, minorFactor: 100, paystackSupported: true },
  GHS: { code: 'GHS', symbol: 'GH₵', label: 'Ghanaian Cedi (GHS)', rateFromUsd: 15.2, minorFactor: 100, paystackSupported: true },
  KES: { code: 'KES', symbol: 'KSh', label: 'Kenyan Shilling (KES)', rateFromUsd: 129, minorFactor: 100, paystackSupported: true },
  ZAR: { code: 'ZAR', symbol: 'R', label: 'South African Rand (ZAR)', rateFromUsd: 18.4, minorFactor: 100, paystackSupported: true },
  GBP: { code: 'GBP', symbol: '£', label: 'British Pound (GBP)', rateFromUsd: 0.79, minorFactor: 100, paystackSupported: false },
  EUR: { code: 'EUR', symbol: '€', label: 'Euro (EUR)', rateFromUsd: 0.93, minorFactor: 100, paystackSupported: false },
};

export interface QuoteInput {
  planKey: PlanKey;
  billingCycle: BillingCycle;
  currency: CurrencyCode;
  extraSeats?: number;
  addonKeys?: string[];
  promoDiscountPercent?: number;
  promoCode?: string | null;
  currentMonthlyUsd?: number;
  currentRenewsAt?: Date | string | null;
  currentBillingCycle?: BillingCycle | null;
  /** Current subscription identity, used to detect a like-for-like (renewal) checkout. */
  currentPlanKey?: PlanKey | null;
  currentExtraSeats?: number | null;
  currentAddons?: string[] | null;
  /** DB-backed catalog values; omitted callers keep the static defaults. */
  plan?: BillingPlanDef;
  addonsCatalog?: BillingAddonDef[];
  currencyCatalog?: Partial<Record<CurrencyCode, CurrencyDef>>;
  annualDiscountPercent?: number;
  taxConfig?: TaxConfiguration | null;
  minimumChargeUsd?: number;
}

export interface BillingQuote {
  planKey: PlanKey;
  planName: string;
  billingCycle: BillingCycle;
  currency: CurrencyCode;
  monthsBilled: number;
  baseMonthlyUsd: number;
  extraSeats: number;
  totalSeats: number;
  extraSeatsMonthlyUsd: number;
  addonsMonthlyUsd: number;
  addonKeys: string[];
  subtotalUsd: number;
  annualDiscountUsd: number;
  promoCode: string | null;
  promoDiscountPercent: number;
  promoDiscountUsd: number;
  prorationCreditUsd: number;
  totalUsd: number;
  subtotalMinor: number;
  discountMinor: number;
  totalMinor: number;
  taxMinor: number;
  taxUsd: number;
  taxName: string;
  taxRatePercent: number;
  fxRate: number;
  effectiveMonthlyUsd: number;
}

export function calculateBillingQuote(input: QuoteInput): BillingQuote {
  const plan = input.plan ?? BILLING_PLANS[input.planKey];
  if (!plan || plan.monthlyUsd == null) {
    throw new Error(
      plan
        ? `The ${plan.name} plan is custom-quote only - contact sales for a custom quote (${String(process.env['FOUNDER_EMAIL'] || process.env['SUPPORT_OPS_EMAIL'] || 'founder@aiazimara.com').trim() || 'founder@aiazimara.com'}).`
        : 'Unknown plan.',
    );
  }
  const cur = input.currencyCatalog?.[input.currency] ?? CURRENCIES[input.currency] ?? CURRENCIES.USD;
  const addonCatalog = input.addonsCatalog ?? BILLING_ADDONS;
  const extraSeats = Math.max(0, Math.min(plan.maxExtraSeats, Math.floor(input.extraSeats ?? 0)));
  const validAddons = addonCatalog.filter((a) => (input.addonKeys ?? []).includes(a.key));
  const monthsBilled = input.billingCycle === 'annual' ? 12 : 1;

  const baseMonthlyUsd = plan.monthlyUsd;
  const extraSeatsMonthlyUsd = extraSeats * plan.extraSeatMonthlyUsd;
  const addonsMonthlyUsd = validAddons.reduce((sum, a) => sum + a.monthlyUsd, 0);
  const combinedMonthlyUsd = baseMonthlyUsd + extraSeatsMonthlyUsd + addonsMonthlyUsd;

  const subtotalUsd = combinedMonthlyUsd * monthsBilled;
  const annualDiscountPercent = Math.max(0, Math.min(90, Math.floor(input.annualDiscountPercent ?? 20)));
  const annualDiscountUsd = input.billingCycle === 'annual' ? Math.round((subtotalUsd * annualDiscountPercent) / 100) : 0;
  const afterAnnualUsd = subtotalUsd - annualDiscountUsd;

  const pct = Math.max(0, Math.min(80, Math.floor(input.promoDiscountPercent ?? 0)));
  const promoDiscountUsd = pct > 0 ? Math.round((afterAnnualUsd * pct) / 100) : 0;

  // Proration credit for mid-period plan switches: refund the unused prepaid
  // value of the current subscription (remaining-period proration) so downgrades
  // are not double-charged and upgrades credit the time actually left. Without
  // a known period end the credit falls back to a flat half-month.
  // Only a CHANGE gets credit: a like-for-like re-purchase (same plan, cycle,
  // seats, add-ons) is a renewal and must be charged full price (R3-C-01).
  const normalizeAddonKeys = (keys: readonly string[] | null | undefined): string =>
    [...(keys ?? [])].map((k) => String(k)).sort().join(',');
  const sameConfig =
    input.currentPlanKey != null &&
    input.currentPlanKey === input.planKey &&
    (input.currentBillingCycle ?? null) === input.billingCycle &&
    (input.currentExtraSeats ?? 0) === extraSeats &&
    normalizeAddonKeys(input.currentAddons) === normalizeAddonKeys(validAddons.map((a) => a.key));
  const currentMonthly = sameConfig ? 0 : Math.max(0, Math.floor(input.currentMonthlyUsd ?? 0));
  let prorationCreditUsd = 0;
  if (currentMonthly > 0) {
    let creditUsd: number;
    const renewsRaw = input.currentRenewsAt == null ? null : new Date(input.currentRenewsAt);
    const renewsAt = renewsRaw instanceof Date && !Number.isNaN(renewsRaw.getTime()) ? renewsRaw : null;
    if (renewsAt && renewsAt.getTime() > Date.now()) {
      const cycle = input.currentBillingCycle === 'annual' ? 'annual' : 'monthly';
      const periodDays = cycle === 'annual' ? 365 : 30;
      const monthsOfCycle = cycle === 'annual' ? 12 : 1;
      const remainingMs = Math.max(0, renewsAt.getTime() - Date.now());
      const fraction = Math.min(1, remainingMs / (periodDays * 86_400_000));
      creditUsd = Math.round(currentMonthly * monthsOfCycle * fraction);
    } else {
      creditUsd = Math.round(currentMonthly * 0.5);
    }
    prorationCreditUsd = Math.min(Math.max(0, creditUsd), Math.max(0, afterAnnualUsd - promoDiscountUsd));
  }

  const configuredMinimum = input.minimumChargeUsd != null ? Math.max(0, Math.floor(input.minimumChargeUsd)) : undefined;
  const minimumChargeUsd = configuredMinimum ?? (plan.monthlyUsd === 0 && combinedMonthlyUsd === 0 ? 0 : 1);
  const preTaxUsd = Math.max(minimumChargeUsd, afterAnnualUsd - promoDiscountUsd - prorationCreditUsd);
  const totalDiscountUsd = annualDiscountUsd + promoDiscountUsd + prorationCreditUsd;

  const subtotalMinor = Math.round(subtotalUsd * cur.rateFromUsd * cur.minorFactor);
  const discountMinor = Math.round(totalDiscountUsd * cur.rateFromUsd * cur.minorFactor);
  const preTaxMinor = Math.max(
    minimumChargeUsd * cur.minorFactor,
    Math.round(preTaxUsd * cur.rateFromUsd * cur.minorFactor),
  );
  const tax = calculateTax(preTaxMinor, input.taxConfig ?? null);
  const taxMinor = tax.taxMinor;
  const totalMinor = tax.totalMinor;
  const totalUsd = Math.round(totalMinor / (cur.rateFromUsd * cur.minorFactor));
  const taxUsd = Math.round(taxMinor / (cur.rateFromUsd * cur.minorFactor));

  return {
    planKey: plan.key,
    planName: plan.name,
    billingCycle: input.billingCycle,
    currency: cur.code,
    monthsBilled,
    baseMonthlyUsd,
    extraSeats,
    totalSeats: plan.includedSeats + extraSeats,
    extraSeatsMonthlyUsd,
    addonsMonthlyUsd,
    addonKeys: validAddons.map((a) => a.key),
    subtotalUsd,
    annualDiscountUsd,
    promoCode: pct > 0 && input.promoCode ? input.promoCode.toUpperCase() : null,
    promoDiscountPercent: pct,
    promoDiscountUsd,
    prorationCreditUsd,
    totalUsd,
    subtotalMinor,
    discountMinor,
    totalMinor,
    taxMinor,
    taxUsd,
    taxName: tax.taxName,
    taxRatePercent: tax.ratePercent,
    fxRate: cur.rateFromUsd,
    effectiveMonthlyUsd: Math.round(totalUsd / monthsBilled),
  };
}

// ---------------------------------------------------------------------------
// Public price math (mirrors the quote calculation for display only; the server
// quote remains authoritative at checkout).
// ---------------------------------------------------------------------------

const MAX_ANNUAL_DISCOUNT_PERCENT = 90;

function normalizeAnnualDiscountPercent(percent: number): number {
  if (!Number.isFinite(percent)) return 0;
  return Math.max(0, Math.min(MAX_ANNUAL_DISCOUNT_PERCENT, Math.floor(percent)));
}

export interface PlanPriceMath {
  billingCycle: BillingCycle;
  /** Published monthly USD price before any cycle discount. */
  listMonthlyUsd: number;
  /** Display monthly price at the selected cycle (integer USD, as billed per month equivalent). */
  effectiveMonthlyUsd: number;
  /** Hypothetical 12-month total after the annual discount (shown only for annual billing). */
  annualTotalUsd: number;
  /** Savings versus paying monthly for twelve months. */
  annualSavingsUsd: number;
  annualDiscountPercent: number;
}

/**
 * Plan price arithmetic matching `calculateBillingQuote` for a base plan (no
 * extra seats, add-ons, tax or promo): annual subtotal is 12× monthly, discount
 * is rounded to whole USD, and the effective monthly price is the rounded
 * annual total divided by 12.
 */
export function planPriceMath(
  monthlyUsd: number,
  annualDiscountPercent: number,
  billingCycle: BillingCycle,
): PlanPriceMath {
  const listMonthlyUsd = Number.isFinite(monthlyUsd) ? Math.max(0, monthlyUsd) : 0;
  const discountPercent = normalizeAnnualDiscountPercent(annualDiscountPercent);
  const annualSubtotalUsd = listMonthlyUsd * 12;
  const annualSavingsUsd = Math.round((annualSubtotalUsd * discountPercent) / 100);
  const annualTotalUsd = annualSubtotalUsd - annualSavingsUsd;
  const effectiveMonthlyUsd =
    billingCycle === 'annual' ? Math.round(annualTotalUsd / 12) : Math.round(listMonthlyUsd);
  return {
    billingCycle,
    listMonthlyUsd,
    effectiveMonthlyUsd,
    annualTotalUsd,
    annualSavingsUsd,
    annualDiscountPercent: discountPercent,
  };
}

/**
 * Monthly-equivalent USD for any recurring line item (extra seat, add-on) at the
 * selected cycle. Annual billing spreads the plan's annual discount across the
 * recurring line before the invoice total is rounded.
 */
export function cycleEquivalentMonthlyUsd(
  monthlyUsd: number,
  annualDiscountPercent: number,
  billingCycle: BillingCycle,
): number {
  const list = Number.isFinite(monthlyUsd) ? Math.max(0, monthlyUsd) : 0;
  if (billingCycle !== 'annual') return list;
  const discountPercent = normalizeAnnualDiscountPercent(annualDiscountPercent);
  // Round to cents so display math never leaks binary floating-point noise.
  return Math.round(list * (1 - discountPercent / 100) * 100) / 100;
}

/** Monthly price per included seat for display; null when seats or price is unavailable. */
export function perSeatMonthlyUsd(effectiveMonthlyUsd: number, includedSeats: number): number | null {
  if (!Number.isFinite(effectiveMonthlyUsd) || !Number.isFinite(includedSeats) || includedSeats <= 0) return null;
  return effectiveMonthlyUsd / includedSeats;
}

export function formatCurrencyMinor(amountMinor: number, currency: string = 'USD'): string {
  const code = (currency.toUpperCase() as CurrencyCode) in CURRENCIES ? (currency.toUpperCase() as CurrencyCode) : 'USD';
  const cur = CURRENCIES[code];
  const major = amountMinor / cur.minorFactor;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: code,
      maximumFractionDigits: code === 'NGN' || code === 'KES' ? 0 : 2,
    }).format(major);
  } catch {
    return `${cur.symbol}${major.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  }
}

export function formatCurrencyMajorFromUsd(usd: number, currency: CurrencyCode = 'USD'): string {
  const cur = CURRENCIES[currency] ?? CURRENCIES.USD;
  const converted = Math.round(usd * cur.rateFromUsd);
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      maximumFractionDigits: 0,
    }).format(converted);
  } catch {
    return `${cur.symbol}${converted.toLocaleString('en-US')}`;
  }
}

// ---------------------------------------------------------------------------
// CSV & vCard Parsers + Formula-Safe CSV Export
// ---------------------------------------------------------------------------

export interface ParsedContactRow {
  fullName: string;
  email: string;
  title: string;
  company: string;
  industry: string;
  region: string;
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function parseCsvContacts(rawCsv: string, maxRows = 500): {
  rows: ParsedContactRow[];
  skipped: number;
} {
  const lines = rawCsv
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return { rows: [], skipped: 0 };

  const headers = splitCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const idx = (names: string[]) => headers.findIndex((h) => names.includes(h));
  const iName = idx(['fullname', 'name', 'contactname', 'person']);
  const iFirst = idx(['firstname', 'givenname']);
  const iLast = idx(['lastname', 'surname', 'familyname']);
  const iEmail = idx(['email', 'emailaddress', 'workemail']);
  const iTitle = idx(['title', 'role', 'jobtitle', 'position']);
  const iCompany = idx(['company', 'organization', 'org', 'firm', 'employer']);
  const iIndustry = idx(['industry', 'sector', 'domain']);
  const iRegion = idx(['region', 'location', 'country', 'city']);

  const rows: ParsedContactRow[] = [];
  let skipped = 0;
  for (let r = 1; r < lines.length && rows.length < maxRows; r++) {
    const cols = splitCsvLine(lines[r]);
    const rawName =
      iName >= 0
        ? cols[iName] || ''
        : `${iFirst >= 0 ? cols[iFirst] || '' : ''} ${iLast >= 0 ? cols[iLast] || '' : ''}`.trim();
    const fullName = rawName.trim();
    if (fullName.length < 2) {
      skipped++;
      continue;
    }
    rows.push({
      fullName: fullName.slice(0, 120),
      email: (iEmail >= 0 ? cols[iEmail] || '' : '').trim().toLowerCase().slice(0, 160),
      title: ((iTitle >= 0 ? cols[iTitle] : '') || 'Contact').trim().slice(0, 120),
      company: (iCompany >= 0 ? cols[iCompany] || '' : '').trim().slice(0, 120),
      industry: ((iIndustry >= 0 ? cols[iIndustry] : '') || 'General').trim().slice(0, 80),
      region: ((iRegion >= 0 ? cols[iRegion] : '') || 'Global').trim().slice(0, 80),
    });
  }
  return { rows, skipped };
}

export function parseVCardContacts(rawVcf: string, maxRows = 250): ParsedContactRow[] {
  const blocks = rawVcf.split(/BEGIN:VCARD/i).slice(1);
  const rows: ParsedContactRow[] = [];
  for (const block of blocks) {
    if (rows.length >= maxRows) break;
    const getField = (prefix: string): string => {
      const re = new RegExp(`^${prefix}(?:;[^:]*)?:(.*)$`, 'im');
      const m = block.match(re);
      return m ? m[1].trim() : '';
    };
    const fn = getField('FN');
    if (fn.length < 2) continue;
    rows.push({
      fullName: fn.slice(0, 120),
      email: getField('EMAIL').toLowerCase().slice(0, 160),
      title: (getField('TITLE') || 'Contact').slice(0, 120),
      company: getField('ORG').replace(/;/g, ' ').trim().slice(0, 120),
      industry: 'General',
      region: 'Global',
    });
  }
  return rows;
}

export function escapeCsvCell(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  // Neutralize spreadsheet formula prefixes
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function serializeCsvSafe(headers: string[], rows: Array<Array<unknown>>): string {
  const head = headers.map(escapeCsvCell).join(',');
  const body = rows.map((r) => r.map(escapeCsvCell).join(','));
  return [head, ...body].join('\r\n');
}

// ---------------------------------------------------------------------------
// iCalendar (.ics) Generator
// ---------------------------------------------------------------------------

function formatIcsUtc(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}

function escapeIcsText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

export function generateIcsCalendar(event: {
  id: string;
  title: string;
  startsAt: Date;
  durationMinutes: number;
  location: string;
  description: string;
}): string {
  const end = new Date(event.startsAt.getTime() + Math.max(15, event.durationMinutes) * 60_000);
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Tessera by AI Azimara//Scheduling//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${escapeIcsText(event.id)}@tessera.azimara`,
    `DTSTAMP:${formatIcsUtc(new Date())}`,
    `DTSTART:${formatIcsUtc(event.startsAt)}`,
    `DTEND:${formatIcsUtc(end)}`,
    `SUMMARY:${escapeIcsText(event.title)}`,
    `LOCATION:${escapeIcsText(event.location)}`,
    `DESCRIPTION:${escapeIcsText(event.description)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

// ---------------------------------------------------------------------------
// Password Strength & Relationship Health
// ---------------------------------------------------------------------------

export function evaluatePasswordStrength(password: string): {
  score: number; // 0..4
  label: 'Too short' | 'Weak' | 'Fair' | 'Strong' | 'Very strong';
  checks: { length: boolean; upper: boolean; lower: boolean; number: boolean; symbol: boolean };
} {
  const checks = {
    length: password.length >= 8,
    upper: /[A-Z]/.test(password),
    lower: /[a-z]/.test(password),
    number: /[0-9]/.test(password),
    symbol: /[^A-Za-z0-9]/.test(password),
  };
  const passed = [checks.upper, checks.lower, checks.number, checks.symbol].filter(Boolean).length;
  if (!checks.length) return { score: 0, label: 'Too short', checks };
  if (passed <= 1) return { score: 1, label: 'Weak', checks };
  if (passed === 2) return { score: 2, label: 'Fair', checks };
  if (passed === 3) return { score: 3, label: 'Strong', checks };
  return { score: 4, label: 'Very strong', checks };
}

export function computeRelationshipHealth(params: {
  strength: number; // 0..1
  daysSinceLastConfirmed: number;
  recentNotesCount: number;
  status: string;
}): { score: number; band: 'warm' | 'steady' | 'cooling' | 'dormant' } {
  if (params.status === 'archived') return { score: 20, band: 'dormant' };
  const base = Math.max(0, Math.min(1, params.strength)) * 60;
  const decay = Math.min(35, Math.max(0, params.daysSinceLastConfirmed) * 0.45);
  const recencyBonus = Math.max(0, 30 - decay);
  const notesBonus = Math.min(10, Math.max(0, params.recentNotesCount) * 3.5);
  const score = Math.round(Math.max(5, Math.min(100, base + recencyBonus + notesBonus)));
  const band = score >= 78 ? 'warm' : score >= 58 ? 'steady' : score >= 38 ? 'cooling' : 'dormant';
  return { score, band };
}

// ---------------------------------------------------------------------------
// SAML 2.0 SP Metadata XML Builder (escaped non-secret public metadata)
// ---------------------------------------------------------------------------

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildSamlSpMetadataXml(params: { entityId: string; acsUrl: string }): string {
  const entity = escapeXml(params.entityId);
  const acs = escapeXml(params.acsUrl);
  return `<?xml version="1.0" encoding="UTF-8"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${entity}">
  <md:SPSSODescriptor AuthnRequestsSigned="false" WantAssertionsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>
    <md:AssertionConsumerService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${acs}" index="1" isDefault="true"/>
  </md:SPSSODescriptor>
</md:EntityDescriptor>`;
}

export const SUBPROCESSORS = [
  { name: 'Render PostgreSQL', purpose: 'Primary relational data persistence (managed PostgreSQL)', region: 'Provider-managed', status: 'Active' },
  { name: 'Better Auth Infrastructure (Sentinel / dash)', purpose: 'Authentication security telemetry, abuse protection and project-scoped identify ingestion', region: 'Global', status: 'Active' },
  { name: 'Resend', purpose: 'Transactional account verification, security and billing email delivery', region: 'Global', status: 'Active' },
  { name: 'Google Gemini API', purpose: 'Server-side intent structuring, briefs & meeting prep (store=false)', region: 'Global API', status: 'Active (when configured)' },
  { name: 'Paystack', purpose: 'Commercial subscription checkout, invoicing, payment verification and webhooks; card and bank credentials are entered on Paystack hosted checkout', region: 'Africa / Global', status: 'Active when payments are enabled' },
  { name: 'Customer-Connected OAuth Providers', purpose: 'Optional metadata-first email, calendar & CRM sync', region: 'Per customer IdP', status: 'Optional (customer-supplied)' },
];

// ---------------------------------------------------------------------------
// Opportunity Pipeline Value Aggregation (H9)
// ---------------------------------------------------------------------------

export const OPPORTUNITY_STAGES = [
  'exploring',
  'meeting_held',
  'diligence',
  'active_collaboration',
  'archived',
] as const;

export type OpportunityStageKey = (typeof OPPORTUNITY_STAGES)[number];

export interface OpportunityPipelineSummary {
  totalActiveValueUsd: number;
  totalActiveCount: number;
  archivedValueUsd: number;
  archivedCount: number;
  valuedCount: number;
  byStage: Record<OpportunityStageKey, { count: number; totalValueUsd: number }>;
}

export function summarizeOpportunityPipeline(
  items: Array<{ stage: string; estimatedValueUsd?: number | null }>,
): OpportunityPipelineSummary {
  const byStage: Record<OpportunityStageKey, { count: number; totalValueUsd: number }> = {
    exploring: { count: 0, totalValueUsd: 0 },
    meeting_held: { count: 0, totalValueUsd: 0 },
    diligence: { count: 0, totalValueUsd: 0 },
    active_collaboration: { count: 0, totalValueUsd: 0 },
    archived: { count: 0, totalValueUsd: 0 },
  };

  let totalActiveValueUsd = 0;
  let totalActiveCount = 0;
  let archivedValueUsd = 0;
  let archivedCount = 0;
  let valuedCount = 0;

  for (const item of items) {
    const raw = item.estimatedValueUsd;
    const hasValue = typeof raw === 'number' && Number.isFinite(raw) && raw > 0;
    const val = hasValue ? Math.round(raw) : 0;
    if (hasValue) valuedCount += 1;

    const stageKey: OpportunityStageKey = (OPPORTUNITY_STAGES as readonly string[]).includes(item.stage)
      ? (item.stage as OpportunityStageKey)
      : 'exploring';

    byStage[stageKey].count += 1;
    byStage[stageKey].totalValueUsd += val;

    if (stageKey === 'archived') {
      archivedCount += 1;
      archivedValueUsd += val;
    } else {
      totalActiveCount += 1;
      totalActiveValueUsd += val;
    }
  }

  return { totalActiveValueUsd, totalActiveCount, archivedValueUsd, archivedCount, valuedCount, byStage };
}

// ---------------------------------------------------------------------------
// Platform Ops Request Queue Status Helpers (I6)
// ---------------------------------------------------------------------------

export const CONTACT_REQUEST_STATUSES = ['received', 'qualified', 'scheduled', 'closed', 'archived'] as const;
export const COMPLIANCE_REQUEST_STATUSES = ['received', 'in_review', 'fulfilled', 'rejected'] as const;

export type ContactRequestStatus = (typeof CONTACT_REQUEST_STATUSES)[number];
export type ComplianceRequestStatus = (typeof COMPLIANCE_REQUEST_STATUSES)[number];

export function isOpenContactStatus(status: string): boolean {
  return status === 'received' || status === 'qualified' || status === 'scheduled';
}

export function isOpenComplianceStatus(status: string): boolean {
  return status === 'received' || status === 'in_review';
}
