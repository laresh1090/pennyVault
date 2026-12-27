# backend/src/services/offline-rules.ts

Copy this file to `project/backend/src/services/offline-rules.ts`. 81 lines. Generated from the real code: do not edit here.

```ts
/*
 * Payments a store records by hand (pure rules, unit-tested). The buyer paid the store directly
 * (cash at the shop, a bank transfer, a POS terminal...) instead of through Paystack.
 *
 *   - The installment is marked PAID like any other payment, and the buyer gets a receipt.
 *   - The amount is what the card would have been charged for that installment (late fee included),
 *     so the plan's numbers stay the same whichever way it was paid.
 *   - The money never reached Paystack: it can't be refunded or reconciled there, and PennyVault's
 *     fee on it can't be split off. The store owes that fee; the staff console lists what is owed
 *     (Settlements) and marks it collected.
 *   - A payment recorded by mistake can be undone (void) while the plan is still running.
 */

import { addDays } from '../lib/dates';
import type { InstallmentStatus } from './plan-state';

export const OFFLINE_METHODS = ['cash', 'bank_transfer', 'pos', 'other'] as const;
export type OfflineMethod = (typeof OFFLINE_METHODS)[number];

export const OFFLINE_METHOD_LABEL: Record<OfflineMethod, string> = {
  cash: 'cash',
  bank_transfer: 'bank transfer',
  pos: 'POS',
  other: 'paid to the store',
};

/** Transaction.channel for a payment recorded by hand, e.g. "offline:cash". */
export const offlineChannel = (m: OfflineMethod) => `offline:${m}`;

/** The method back from Transaction.channel (null for a Paystack payment). */
export function offlineMethodOf(channel: string | null | undefined): OfflineMethod | null {
  if (!channel?.startsWith('offline:')) return null;
  const m = channel.slice(8);
  return (OFFLINE_METHODS as readonly string[]).includes(m) ? (m as OfflineMethod) : 'other';
}

/**
 * Ledger lines for a payment recorded by hand. They add up to 0:
 *   CUSTOMER_PAYMENT     +amount  the buyer paid
 *   MERCHANT_SETTLEMENT  -amount  ...straight to the store, which keeps all of it
 *   PV_FEE_DUE           +fee     the store owes PennyVault its fee
 *   PV_REVENUE           -fee     ...which is PennyVault's revenue
 */
export function offlineLedger(amountKobo: bigint, pvFeeKobo: bigint): { account: string; amountKobo: bigint }[] {
  const lines = [
    { account: 'CUSTOMER_PAYMENT', amountKobo },
    { account: 'MERCHANT_SETTLEMENT', amountKobo: -amountKobo },
  ];
  if (pvFeeKobo > 0n) lines.push({ account: 'PV_FEE_DUE', amountKobo: pvFeeKobo }, { account: 'PV_REVENUE', amountKobo: -pvFeeKobo });
  return lines;
}

/** The opposite lines: a payment recorded by mistake is undone. */
export const offlineReversal = (amountKobo: bigint, pvFeeKobo: bigint) => offlineLedger(amountKobo, pvFeeKobo).map((l) => ({ ...l, amountKobo: -l.amountKobo }));

/** Ledger lines when PennyVault collects the fees a store owes: the debt is cleared. */
export const feeCollectedLedger = (pvFeeKobo: bigint) => [
  { account: 'PV_FEE_DUE', amountKobo: -pvFeeKobo },
  { account: 'PV_FEE_COLLECTED', amountKobo: pvFeeKobo },
];

/**
 * The status an installment goes back to when the payment that paid it is undone: upcoming before
 * its due date, due on the day, overdue after it.
 */
export function reopenedStatus(dueDate: Date, today: Date): InstallmentStatus {
  if (dueDate > today) return 'UPCOMING';
  if (dueDate.getTime() === today.getTime()) return 'DUE';
  return 'OVERDUE';
}

/** A paid date the store may give (all days, see lib/dates): not in the future, not before the plan's first day. */
export const validPaidOn = (paidOn: Date, planFirstDay: Date, today: Date): boolean => paidOn <= today && paidOn >= planFirstDay;

/** Card payments for the same installment started this recently block recording it by hand. */
export const PENDING_CHARGE_WINDOW_MS = 30 * 60_000;

/** How long after recording a payment it can still be undone. */
export const VOID_WITHIN_DAYS = 30;
export const voidDeadline = (recordedAt: Date) => addDays(recordedAt, VOID_WITHIN_DAYS);
```
