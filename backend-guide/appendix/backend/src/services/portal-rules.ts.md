# backend/src/services/portal-rules.ts

Copy this file to `project/backend/src/services/portal-rules.ts`. 77 lines. Generated from the real code: do not edit here.

```ts
/*
 * Customer portal rules, as pure functions (no database), so they are tested on their own.
 *
 * Paying off a plan early: the buyer pays what is left of the plan balance in one payment, minus
 * the store's early payoff discount (frozen in the plan's terms when it was sold), plus any late
 * fees already added. PennyVault's fee is worked out on that one payment, and added on top only
 * when the plan's convenience fee is paid by the customer, exactly like a monthly payment.
 */

import { percentOf, pvFee, sum } from '../lib/money';
import type { PlanTerms } from './collections-rules';
import { isInstallmentUnpaid, type InstallmentStatus } from './plan-state';

/** The small charge that checks a new card can be saved. Refunded straight after. */
export const CARD_CHECK_KOBO = 50_00n;

export interface PayoffInstallment {
  sequence: number;
  status: InstallmentStatus;
  amountKobo: bigint;
  lateFeeKobo: bigint;
}

export interface PayoffQuote {
  /** sequences that this payment pays */
  sequences: number[];
  /** what is left of the plan balance (no fees) */
  balanceKobo: bigint;
  /** the store's early payoff discount, off the balance */
  discountKobo: bigint;
  lateFeesKobo: bigint;
  /** convenience fee added for the customer (0 when the store pays PennyVault's fee) */
  feeKobo: bigint;
  /** what the card is charged */
  chargeKobo: bigint;
  /** PennyVault's cut of the charge (Paystack transaction_charge) */
  pvFeeKobo: bigint;
  /** what the remaining monthly payments would have cost together */
  scheduledKobo: bigint;
  /** scheduledKobo - chargeKobo (never negative) */
  savingKobo: bigint;
}

/** What paying everything now costs. null when nothing is left to pay. */
export function payoffQuote(t: Pick<PlanTerms, 'earlyPayoffDiscountBps' | 'feePaidBy' | 'fees' | 'quote'>, installments: readonly PayoffInstallment[]): PayoffQuote | null {
  const unpaid = installments.filter((i) => isInstallmentUnpaid(i.status)).sort((a, b) => a.sequence - b.sequence);
  if (!unpaid.length) return null;
  const balanceKobo = sum(unpaid.map((i) => i.amountKobo));
  const lateFeesKobo = sum(unpaid.map((i) => i.lateFeeKobo));
  const discountKobo = percentOf(balanceKobo, t.earlyPayoffDiscountBps);
  const base = balanceKobo - discountKobo + lateFeesKobo;
  const fee = pvFee(base, t.fees);
  const feeKobo = t.feePaidBy === 'CUSTOMER' ? fee : 0n;
  const chargeKobo = base + feeKobo;
  const scheduledKobo = sum(unpaid.map((i) => (t.quote.schedule.find((l) => l.sequence === i.sequence)?.chargeKobo ?? i.amountKobo) + i.lateFeeKobo));
  return {
    sequences: unpaid.map((i) => i.sequence),
    balanceKobo,
    discountKobo,
    lateFeesKobo,
    feeKobo,
    chargeKobo,
    pvFeeKobo: fee,
    scheduledKobo,
    savingKobo: scheduledKobo > chargeKobo ? scheduledKobo - chargeKobo : 0n,
  };
}

/** A saved card can still be charged on `on` (cards work to the end of their expiry month). */
export function cardUsable(card: { expMonth: string; expYear: string; revokedAt?: Date | null; reusable?: boolean } | null | undefined, on: Date): boolean {
  if (!card || card.revokedAt || card.reusable === false) return false;
  const year = Number(card.expYear.length === 2 ? `20${card.expYear}` : card.expYear);
  const month = Number(card.expMonth);
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return false;
  return Date.UTC(year, month, 1) > on.getTime();
}
```
