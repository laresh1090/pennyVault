# backend/src/services/collections-rules.ts

Copy this file to `project/backend/src/services/collections-rules.ts`. 117 lines. Generated from the real code: do not edit here.

```ts
/*
 * The rules of collecting money after the first payment, as pure functions (no database), so
 * they can be tested on their own and read in one place.
 *
 * Every rule a plan follows comes from the copy of the store's rules FROZEN in the plan when it
 * was bought (Plan.terms). A store changing its rules later never changes a plan already sold.
 */

import { addDays, daysBetween } from '../lib/dates';
import type { FeeSettings } from '../lib/money';
import { quoteFromJson, type Quote } from './quote';

export interface PlanTerms {
  currency: string;
  graceDays: number;
  lateFeeKobo: bigint;
  /** days after the due date to try the card again, e.g. [1, 3] */
  retryDays: number[];
  /** days before the due date to remind, e.g. [3, 1] */
  reminderDaysBefore: number[];
  /** off the remaining balance when the buyer pays everything early, in bps */
  earlyPayoffDiscountBps: number;
  feePaidBy: 'MERCHANT' | 'CUSTOMER';
  /** PennyVault's fee for this store when the plan was sold */
  fees: FeeSettings;
  quote: Quote;
}

const ints = (v: unknown, fallback: number[]): number[] =>
  Array.isArray(v) ? [...new Set(v.map(Number).filter((n) => Number.isInteger(n) && n > 0 && n <= 60))].sort((a, b) => a - b) : fallback;

/** Read Plan.terms (JSON, bigints stored as strings). Missing values fall back to the defaults. */
export function termsOf(terms: unknown): PlanTerms {
  const t = (terms ?? {}) as { currency?: string; rules?: Record<string, unknown>; fees?: Record<string, unknown>; quote?: unknown };
  const r = t.rules ?? {};
  const quote = quoteFromJson(t.quote);
  const grace = Number(r.graceDays);
  const discount = Number(r.earlyPayoffDiscountBps);
  const f = t.fees ?? {};
  const bps = Number(f.pvFeeBps);
  return {
    currency: t.currency ?? quote.currency,
    graceDays: Number.isInteger(grace) && grace >= 0 ? grace : 14,
    lateFeeKobo: r.lateFeeKobo != null && /^\d+$/.test(String(r.lateFeeKobo)) ? BigInt(String(r.lateFeeKobo)) : 0n,
    retryDays: ints(r.retryDays, [1, 3]),
    reminderDaysBefore: ints(r.reminderDaysBefore, [3, 1]),
    earlyPayoffDiscountBps: Number.isInteger(discount) && discount > 0 && discount <= 5_000 ? discount : 0,
    feePaidBy: quote.feePaidBy,
    fees: {
      pvFeeBps: Number.isInteger(bps) && bps >= 0 ? bps : 0,
      pvFeeCapKobo: f.pvFeeCapKobo != null && /^\d+$/.test(String(f.pvFeeCapKobo)) ? BigInt(String(f.pvFeeCapKobo)) : null,
    },
    quote,
  };
}

/** What installment `sequence` charges the card (convenience fee included) and PennyVault's cut of it. */
export function chargeFor(q: Quote, sequence: number, lateFeeKobo: bigint): { chargeKobo: bigint; pvFeeKobo: bigint } {
  const line = q.schedule.find((l) => l.sequence === sequence);
  if (!line) throw new RangeError(`The plan has no installment ${sequence}`);
  return { chargeKobo: line.chargeKobo + lateFeeKobo, pvFeeKobo: line.pvFeeKobo };
}

/** Retries run at 07:30 Lagos; a retry is "ready" from 07:00 Lagos (06:00 UTC) on its day. */
const RETRY_HOUR_UTC = 6;

/**
 * When to try a failed card again: the first retry day (counted from the due date) that is
 * after today. null = no retries left; the overdue reminders and the pay link take over.
 */
export function nextRetryAt(dueDate: Date, retryDays: readonly number[], today: Date): Date | null {
  for (const d of [...retryDays].sort((a, b) => a - b)) {
    const day = addDays(dueDate, d);
    if (day > today) return new Date(day.getTime() + RETRY_HOUR_UTC * 3_600_000);
  }
  return null;
}

/** Reminders after the due date, in days late. */
export const OVERDUE_REMINDER_DAYS = [1, 3, 7] as const;

export type ReminderKind = `before-${number}` | 'today' | `overdue-${number}`;

/**
 * Which reminder (if any) an unpaid installment gets today. Each kind is sent at most once per
 * installment (it is part of the dedupe key).
 *   - `before-N`: N days before the due date, N from the store's reminderDaysBefore
 *   - `today`:    due today and the card won't be charged automatically
 *   - `overdue-N`: 1, 3 and 7 days late
 */
export function reminderFor(input: { dueDate: Date; today: Date; reminderDaysBefore: readonly number[]; autopay: boolean }): ReminderKind | null {
  const d = daysBetween(input.today, input.dueDate);
  if (d > 0) return input.reminderDaysBefore.includes(d) ? `before-${d}` : null;
  if (d === 0) return input.autopay ? null : 'today';
  return (OVERDUE_REMINDER_DAYS as readonly number[]).includes(-d) ? `overdue-${-d}` : null;
}

/** Has the plan been late for longer than the store's grace days? */
export function graceExpired(oldestOverdueDue: Date, today: Date, graceDays: number): boolean {
  return daysBetween(oldestOverdueDue, today) >= graceDays;
}

/** The last day a card works: the end of its expiry month. */
export function cardLastDay(expMonth: string, expYear: string): Date | null {
  const m = Number(expMonth);
  let y = Number(expYear);
  if (!Number.isInteger(m) || m < 1 || m > 12 || !Number.isInteger(y)) return null;
  if (y < 100) y += 2000;
  return new Date(Date.UTC(y, m, 0)); // day 0 of the next month = last day of this one
}

/** Will the card expire before the plan's last payment? */
export function cardExpiresBefore(card: { expMonth: string; expYear: string }, lastDue: Date): boolean {
  const end = cardLastDay(card.expMonth, card.expYear);
  return end !== null && end < lastDue;
}
```
