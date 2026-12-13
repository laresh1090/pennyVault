import { z } from 'zod';

export const emailSchema = z.string().trim().toLowerCase().email('Enter a valid email address').max(200);
export const passwordSchema = z.string().min(10, 'Use at least 10 characters').max(200);
export const nameSchema = z.string().trim().min(1, 'Enter your name').max(100);
export const modeParam = z.enum(['test', 'live']).transform((v) => (v === 'live' ? 'LIVE' : 'TEST') as 'TEST' | 'LIVE');

export const PRODUCTS = ['installments', 'affiliates', 'harjota'] as const;
export type ProductKey = (typeof PRODUCTS)[number];

/** Every country we accept, its default currency, and the currencies a merchant can choose (lib/geo.ts). */
export { COUNTRY_CURRENCY, CURRENCIES } from './geo';

/** Turn Nigerian numbers into 2348012345678 format, or null if not valid. */
export function normalizeNgPhone(input: string): string | null {
  const digits = input.replace(/\D/g, '');
  if (/^0\d{10}$/.test(digits)) return '234' + digits.slice(1);
  if (/^234\d{10}$/.test(digits)) return digits;
  if (/^[789]\d{9}$/.test(digits)) return '234' + digits;
  return null;
}
