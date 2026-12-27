# backend/src/lib/validate.ts

Copy this file to `project/backend/src/lib/validate.ts`. 95 lines. Generated from the real code: do not edit here.

```ts
import { z } from 'zod';

export const emailSchema = z.string().trim().toLowerCase().email('Enter a valid email address').max(200);
export const passwordSchema = z.string().min(10, 'Use at least 10 characters').max(200);
export const nameSchema = z.string().trim().min(1, 'Enter your name').max(100);
export const modeParam = z.enum(['test', 'live']).transform((v) => (v === 'live' ? 'LIVE' : 'TEST') as 'TEST' | 'LIVE');

export const PRODUCTS = ['installments', 'affiliates', 'harjota'] as const;
export type ProductKey = (typeof PRODUCTS)[number];

/** Every country we accept, its default currency, and the currencies a merchant can choose (lib/geo.ts). */
export { COUNTRY_CURRENCY, CURRENCIES } from './geo';

/** Country calling code for a store's currency (buyers type local numbers like 0801...). */
const CALLING_CODE: Record<string, string> = { NGN: '234', USD: '234', GHS: '233', KES: '254', ZAR: '27' };
export const callingCodeFor = (currency: string): string => CALLING_CODE[currency.toUpperCase()] ?? '234';

/** Digits after the leading 0 of a local number, per calling code. */
const LOCAL_DIGITS: Record<string, number> = { '234': 10, '233': 9, '254': 9, '27': 9 };

/**
 * A phone number in international form without "+" (2348012345678), or null if not valid.
 * Local numbers (0801..., 024...) take the store country's calling code; numbers written with
 * "+" or "00" are accepted from anywhere.
 */
export function normalizePhone(input: string, callingCode = '234'): string | null {
  const raw = input.trim();
  const digits = raw.replace(/\D/g, '');
  if (callingCode === '234') {
    if (/^0\d{10}$/.test(digits)) return '234' + digits.slice(1);
    if (/^234\d{10}$/.test(digits)) return digits;
    if (/^[789]\d{9}$/.test(digits)) return '234' + digits;
  }
  if (raw.startsWith('+') || raw.startsWith('00')) {
    const d = raw.startsWith('00') ? digits.slice(2) : digits;
    return /^[1-9]\d{7,14}$/.test(d) ? d : null;
  }
  const len = LOCAL_DIGITS[callingCode];
  if (!len) return null;
  if (digits.length === len + 1 && digits.startsWith('0')) return callingCode + digits.slice(1);
  if (digits.length === callingCode.length + len && digits.startsWith(callingCode)) return digits;
  return null;
}

/** Turn Nigerian numbers into 2348012345678 format, or null if not valid. */
export const normalizeNgPhone = (input: string): string | null => normalizePhone(input, '234');

/**
 * Money from a request, in minor units (kobo, cents). Accepts a whole-number string ("35000000",
 * the API's money format) or a safe integer. Becomes a BigInt.
 */
export const minorUnits = z
  .union([z.string().trim().regex(/^\d{1,15}$/, 'Enter a whole amount'), z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)])
  .transform((v) => BigInt(v));

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
export const isLocalOrigin = (origin: string): boolean => LOCAL_HOSTS.has(new URL(origin).hostname);

/**
 * A merchant website as an origin ("https://shop.com", "http://localhost:5500"), the exact
 * form browsers send in the Origin header. Accepts "shop.com", "www.shop.com/products" etc.
 * Plain http is only allowed for local testing addresses. Returns null if it isn't a website.
 */
export function normalizeOrigin(input: string): string | null {
  const raw = input.trim();
  if (!raw || /\s/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password) return null;
  const host = url.hostname;
  const local = LOCAL_HOSTS.has(host);
  if (!local && !/^([a-z0-9-]+\.)+[a-z]{2,}$/i.test(host)) return null; // needs a real domain name
  if (url.protocol === 'http:' && !local) return null;
  return url.origin;
}

/**
 * Which websites may show a checkout inside a frame (the widget overlay): the store's allowed
 * websites plus the page the checkout started from. Local test addresses only in test mode.
 */
export function frameAncestors(allowedDomains: string[], pageUrl: string | null, mode: 'TEST' | 'LIVE'): string[] {
  const out = new Set<string>();
  for (const d of [...allowedDomains, pageUrl ?? '']) {
    const origin = d ? normalizeOrigin(d) : null;
    if (!origin || (mode === 'LIVE' && isLocalOrigin(origin))) continue;
    out.add(origin);
  }
  return [...out];
}
```
