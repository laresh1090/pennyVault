# backend/src/lib/banks.ts

Copy this file to `project/backend/src/lib/banks.ts`. 55 lines. Generated from the real code: do not edit here.

```ts
import { z } from 'zod';
import { redis } from '../redis';
import { bankCountryFor, paystack, paystackSecret, type PaystackBank, type PaystackTarget } from './paystack';

/*
 * Bank accounts people get paid into: a store's payout account (Settings) and an affiliate's
 * (the partner portal). Paystack's bank list and its account-name lookup.
 */

/** Banks in the country of a currency (Paystack's list, cached for a day). */
export async function bankList(currency: string): Promise<{ name: string; code: string }[]> {
  const cacheKey = `paystack:banks:${currency}`;
  const cached = await redis.get(cacheKey);
  if (cached) return JSON.parse(cached) as { name: string; code: string }[];
  const banks = (await paystack.listBanks({ mode: 'TEST', currency }, bankCountryFor(currency)))
    .filter((b: PaystackBank) => b.active)
    .map((b) => ({ name: b.name, code: b.code }))
    .sort((a, b) => a.name.localeCompare(b.name));
  await redis.set(cacheKey, JSON.stringify(banks), 'EX', 24 * 3600);
  return banks;
}

/** Paystack can look up account names in Nigeria and Ghana; elsewhere the person types the name. */
export const canResolve = (currency: string): boolean => currency === 'NGN' || currency === 'GHS' || currency === 'USD';

export function bankSchema(currency: string) {
  return z.object({
    bankCode: z.string().trim().min(2).max(20),
    accountNumber:
      currency === 'NGN' || currency === 'USD'
        ? z.string().regex(/^\d{10}$/, 'Account numbers are 10 digits')
        : z.string().trim().regex(/^[0-9A-Za-z]{6,20}$/, 'Enter the account number (6 to 20 letters or digits)'),
    accountName: z.string().trim().min(2).max(120).optional(),
  });
}

/**
 * Where to look account names up. Paystack's test mode only resolves a few accounts per day, so
 * use the live key once the server has one for this currency.
 */
export function lookupTarget(currency: string): PaystackTarget {
  try {
    paystackSecret({ mode: 'LIVE', currency });
    return { mode: 'LIVE', currency };
  } catch {
    return { mode: 'TEST', currency };
  }
}

/** The account holder's name as the bank has it (null where Paystack can't look it up). */
export async function resolveAccountName(currency: string, accountNumber: string, bankCode: string): Promise<string | null> {
  if (!canResolve(currency)) return null;
  return (await paystack.resolveAccount(lookupTarget(currency), accountNumber, bankCode)).account_name;
}
```
