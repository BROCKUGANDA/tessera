/**
 * Escape a CSV cell and neutralize spreadsheet formula injection (R3-A-13).
 * Plain numeric negatives stay numeric; other cells beginning with a formula
 * trigger are prefixed with a single quote so Excel/Sheets treats them as text.
 */
export function csvEscape(value) {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) {
    s = `'${s}`;
  }
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
