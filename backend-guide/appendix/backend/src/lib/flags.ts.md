# backend/src/lib/flags.ts

Copy this file to `project/backend/src/lib/flags.ts`. 48 lines. Generated from the real code: do not edit here.

```ts
import { db } from '../db';

/*
 * Feature switches. A FeatureFlag row is the switch for everyone; a MerchantFlag row overrides it
 * for one store (staff set both in the console). Cached for 1 minute.
 */

/** Every switch the code reads, with what it does and its value when there is no row. */
export const FLAG_DEFS = {
  signups_enabled: { fallback: true, perStore: false, description: 'Allow new businesses to sign up' },
  sms_enabled: { fallback: false, perStore: true, description: 'Text buyers (reminders, failed charges) as well as email them. Needs an SMS provider key.' },
  offline_payments: { fallback: true, perStore: true, description: 'Stores can record payments buyers made to them directly (cash, transfer, POS)' },
  autopay_enabled: { fallback: true, perStore: true, description: 'Charge saved cards automatically on due dates' },
} as const;

export type FlagKey = keyof typeof FLAG_DEFS;
export const isFlagKey = (v: string): v is FlagKey => Object.hasOwn(FLAG_DEFS, v);

const cache = new Map<string, { value: boolean; at: number }>();
const CACHE_MS = 60_000;

async function cached(k: string, load: () => Promise<boolean>): Promise<boolean> {
  const hit = cache.get(k);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = await load();
  cache.set(k, { value, at: Date.now() });
  return value;
}

/** Is a feature on (for this store, if given)? A store's own setting wins over the global one. */
export async function flag(key: FlagKey | string, fallback?: boolean, merchantId?: string | null): Promise<boolean> {
  const def = isFlagKey(key) ? FLAG_DEFS[key] : null;
  const base = fallback ?? def?.fallback ?? false;
  const global = await cached(`g:${key}`, async () => {
    const row = await db.featureFlag.findUnique({ where: { key } });
    return row ? row.enabled : base;
  });
  if (!merchantId) return global;
  return cached(`m:${merchantId}:${key}`, async () => {
    const row = await db.merchantFlag.findUnique({ where: { merchantId_key: { merchantId, key } } });
    return row ? row.enabled : global;
  });
}

export function clearFlagCache(): void {
  cache.clear();
}
```
