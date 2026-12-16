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
