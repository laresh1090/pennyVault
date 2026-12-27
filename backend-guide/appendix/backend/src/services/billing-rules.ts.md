# backend/src/services/billing-rules.ts

Copy this file to `project/backend/src/services/billing-rules.ts`. 84 lines. Generated from the real code: do not edit here.

```ts
import type { SubscriptionStatus } from '@prisma/client';
import { addDays, startOfDay } from '../lib/dates';
import type { AffiliatesPricing } from './platform-settings';

/*
 * The rules of a store's Affiliates subscription (A6), with no database: billing.ts applies them.
 * Every date here is a calendar day (Africa/Lagos, see lib/dates `today`).
 *
 *   TRIALING   free until trialEndsAt. On that day: card saved → first month charged;
 *              no card → PAST_DUE from that day. A reminder goes out 3 days before if there's no card.
 *   ACTIVE     paid up to currentPeriodEnd. On that day the saved card is charged for the next month.
 *   PAST_DUE   a charge failed (or the trial ended without a card). The saved card is tried again
 *              once a day while in grace. Once graceDays have passed since pastDueSince, live sales
 *              stop being credited (links still count clicks) until the store pays.
 *   CANCELLED  not billed: the store's currency has no price. Back to a fresh trial if one is set.
 */

/** Days before the trial ends to remind a store that hasn't added a card. */
export const TRIAL_REMINDER_DAYS = 3;

export interface SubState {
  status: SubscriptionStatus;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  pastDueSince: Date | null;
  hasCard: boolean;
}

export type BillingStep =
  | { do: 'none' }
  | { do: 'remind_trial' }
  /** charge the saved card for the month starting `from` */
  | { do: 'charge'; from: Date }
  /** the trial ended without a card: past due from `since` */
  | { do: 'past_due'; since: Date }
  /** past due and still in grace: try the saved card again (at most once a day) */
  | { do: 'retry'; from: Date }
  /** past due, grace over: sales are paused (tell the store once) */
  | { do: 'paused' };

const onOrAfter = (day: Date, d: Date | null) => Boolean(d && startOfDay(day).getTime() >= startOfDay(d).getTime());

/** The first day live sales stop being credited, for a store that is past due. */
export function pausesOn(sub: Pick<SubState, 'status' | 'pastDueSince'>, graceDays: number): Date | null {
  return sub.status === 'PAST_DUE' && sub.pastDueSince ? addDays(sub.pastDueSince, graceDays) : null;
}

/** Are this store's live sales held back for an unpaid subscription? Never while Affiliates is free. */
export function salesPaused(pricing: Pick<AffiliatesPricing, 'mode' | 'graceDays'>, sub: Pick<SubState, 'status' | 'pastDueSince'> | null, day: Date): boolean {
  if (pricing.mode !== 'SUBSCRIPTION' || !sub) return false;
  return onOrAfter(day, pausesOn(sub, pricing.graceDays));
}

/**
 * What the daily billing job does for one subscription today. `triedToday`: an automatic charge
 * was already made today (so a re-run never charges twice in a day).
 */
export function billingStep(sub: SubState, day: Date, graceDays: number, triedToday: boolean): BillingStep {
  switch (sub.status) {
    case 'TRIALING': {
      if (!sub.trialEndsAt) return { do: 'none' };
      if (onOrAfter(day, sub.trialEndsAt)) return sub.hasCard ? (triedToday ? { do: 'none' } : { do: 'charge', from: startOfDay(sub.trialEndsAt) }) : { do: 'past_due', since: startOfDay(sub.trialEndsAt) };
      if (!sub.hasCard && onOrAfter(day, addDays(sub.trialEndsAt, -TRIAL_REMINDER_DAYS))) return { do: 'remind_trial' };
      return { do: 'none' };
    }
    case 'ACTIVE':
      if (!sub.currentPeriodEnd || !onOrAfter(day, sub.currentPeriodEnd)) return { do: 'none' };
      return triedToday ? { do: 'none' } : { do: 'charge', from: startOfDay(sub.currentPeriodEnd) };
    case 'PAST_DUE': {
      if (onOrAfter(day, pausesOn(sub, graceDays))) return { do: 'paused' };
      // a retry pays from today: the days spent past due aren't charged
      return sub.hasCard && !triedToday ? { do: 'retry', from: startOfDay(day) } : { do: 'none' };
    }
    default:
      return { do: 'none' };
  }
}

/** The monthly price for a currency, or null when that currency is free. */
export function priceFor(pricing: Pick<AffiliatesPricing, 'prices'>, currency: string): bigint | null {
  const n = pricing.prices[currency.toUpperCase()];
  return typeof n === 'number' && n > 0 ? BigInt(n) : null;
}
```
