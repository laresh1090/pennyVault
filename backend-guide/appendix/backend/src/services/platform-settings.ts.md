# backend/src/services/platform-settings.ts

Copy this file to `project/backend/src/services/platform-settings.ts`. 85 lines. Generated from the real code: do not edit here.

```ts
/*
 * Settings PennyVault staff change in the console (PlatformSetting rows), read with a short cache.
 *
 *   fee.default_bps   PennyVault's fee for NEW stores, in basis points (500 = 5%). Staff can also
 *                     move existing stores to it. A store's own fee is Merchant.pvFeeBps; a plan
 *                     keeps the fee it was sold with (frozen in Plan.terms).
 */

import { db, toJson } from '../db';
import { config } from '../config';

/** The most a fee can be, in bps: PennyVault's share must leave the store something after Paystack. */
export const MAX_FEE_BPS = 1_000;

const cache = new Map<string, { value: unknown; at: number }>();
const CACHE_MS = 30_000;

async function read<T>(key: string, fallback: T, valid: (v: unknown) => v is T): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value as T;
  const row = await db.platformSetting.findUnique({ where: { key } });
  const value = row && valid(row.value) ? row.value : fallback;
  cache.set(key, { value, at: Date.now() });
  return value;
}

async function write(key: string, value: unknown, adminId: string | null): Promise<void> {
  await db.platformSetting.upsert({ where: { key }, create: { key, value: toJson(value), updatedById: adminId }, update: { value: toJson(value), updatedById: adminId } });
  cache.delete(key);
}

export const isFeeBps = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_FEE_BPS;

/** PennyVault's fee for new stores (bps). Falls back to DEFAULT_PV_FEE_BPS in .env. */
export const defaultFeeBps = (): Promise<number> => read('fee.default_bps', config.DEFAULT_PV_FEE_BPS, isFeeBps);

export async function setDefaultFeeBps(bps: number, adminId: string): Promise<void> {
  if (!isFeeBps(bps)) throw new RangeError(`fee must be 0..${MAX_FEE_BPS} bps`);
  await write('fee.default_bps', bps, adminId);
}

export function clearSettingsCache(): void {
  cache.clear();
}

// ---------------------------------------------------------------- Affiliates pricing (A6)

/**
 *   affiliates.pricing   what stores pay PennyVault for Affiliates. FREE: nothing. SUBSCRIPTION: a
 *                        monthly price per currency (minor units; a currency with no price stays
 *                        free), a trial before the first charge, and grace days after a failed
 *                        charge before live sales stop being credited. services/billing.ts bills it.
 */
export interface AffiliatesPricing {
  mode: 'FREE' | 'SUBSCRIPTION';
  /** monthly price in minor units (kobo, pesewas, cents), per currency */
  prices: Record<string, number>;
  trialDays: number;
  graceDays: number;
}

export const FREE_PRICING: AffiliatesPricing = { mode: 'FREE', prices: {}, trialDays: 14, graceDays: 7 };
export const MAX_TRIAL_DAYS = 90;
export const MAX_GRACE_DAYS = 30;
/** 100 million minor units (₦1,000,000): a typo guard, not a business rule */
export const MAX_PRICE_MINOR = 100_000_000;

const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

export function isPricing(v: unknown): v is AffiliatesPricing {
  if (!v || typeof v !== 'object') return false;
  const p = v as Record<string, unknown>;
  if (p.mode !== 'FREE' && p.mode !== 'SUBSCRIPTION') return false;
  if (!p.prices || typeof p.prices !== 'object' || Array.isArray(p.prices)) return false;
  if (!Object.entries(p.prices).every(([c, n]) => /^[A-Z]{3}$/.test(c) && isInt(n, 1, MAX_PRICE_MINOR))) return false;
  return isInt(p.trialDays, 0, MAX_TRIAL_DAYS) && isInt(p.graceDays, 0, MAX_GRACE_DAYS);
}

export const affiliatesPricing = (): Promise<AffiliatesPricing> => read('affiliates.pricing', FREE_PRICING, isPricing);

export async function setAffiliatesPricing(p: AffiliatesPricing, adminId: string): Promise<void> {
  if (!isPricing(p)) throw new RangeError('invalid pricing');
  await write('affiliates.pricing', p, adminId);
}
```
