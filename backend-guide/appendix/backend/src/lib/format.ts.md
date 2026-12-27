# backend/src/lib/format.ts

Copy this file to `project/backend/src/lib/format.ts`. 36 lines. Generated from the real code: do not edit here.

```ts
/** Money and dates as words for customers (agreements, emails). Pure. */

const SYMBOLS: Record<string, string> = { NGN: '₦', GHS: 'GH₵', KES: 'KSh ', ZAR: 'R', USD: '$', GBP: '£', EUR: '€' };

const group = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** 125000050n, "NGN" → "₦1,250,000.50"; whole amounts drop the ".00". */
export function formatMoney(minor: bigint, currency: string): string {
  const negative = minor < 0n;
  const abs = negative ? -minor : minor;
  const whole = group((abs / 100n).toString());
  const cents = (abs % 100n).toString().padStart(2, '0');
  const symbol = SYMBOLS[currency] ?? `${currency} `;
  return `${negative ? '-' : ''}${symbol}${whole}${cents === '00' ? '' : `.${cents}`}`;
}

/** 250 → "2.5%" */
export function formatBps(bps: number): string {
  return `${Number((bps / 100).toFixed(2))}%`;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2027-01-13" → "13 January 2027" */
export function formatLongDate(isoDay: string): string {
  const [y, m, d] = isoDay.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** [3, 1] → "3 days and 1 day" */
export function listDays(days: number[]): string {
  const parts = [...days].sort((a, b) => b - a).map((d) => `${d} day${d === 1 ? '' : 's'}`);
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}
```
