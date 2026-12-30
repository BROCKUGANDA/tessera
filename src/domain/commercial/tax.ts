export interface TaxConfiguration {
  countryCode: string;
  region?: string;
  taxName: string;
  ratePercent: number;
  inclusive: boolean;
}

export interface TaxCalculation {
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  taxName: string;
  ratePercent: number;
}

/** Calculates tax in minor units. Inclusive tax is extracted from the subtotal. */
export function calculateTax(subtotalMinor: number, config: TaxConfiguration | null): TaxCalculation {
  const subtotal = Math.max(0, Math.round(subtotalMinor));
  if (!config || config.ratePercent <= 0) {
    return { subtotalMinor: subtotal, taxMinor: 0, totalMinor: subtotal, taxName: config?.taxName ?? 'Tax', ratePercent: config?.ratePercent ?? 0 };
  }
  const rate = Math.max(0, config.ratePercent);
  if (config.inclusive) {
    const taxMinor = Math.round(subtotal - subtotal / (1 + rate / 100));
    return { subtotalMinor: subtotal, taxMinor, totalMinor: subtotal, taxName: config.taxName, ratePercent: rate };
  }
  const taxMinor = Math.round((subtotal * rate) / 100);
  return { subtotalMinor: subtotal, taxMinor, totalMinor: subtotal + taxMinor, taxName: config.taxName, ratePercent: rate };
}
