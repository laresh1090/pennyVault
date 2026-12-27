# backend/src/services/reconcile-rules.ts

Copy this file to `project/backend/src/services/reconcile-rules.ts`. 59 lines. Generated from the real code: do not edit here.

```ts
/*
 * Daily reconciliation rules (pure, unit-tested): how a payment we recorded compares with what
 * Paystack says about it, and when an unfinished payment counts as abandoned.
 */

/** One problem found by a reconciliation run. Stored in ReconciliationRun.mismatches. */
export interface Mismatch {
  kind:
    | 'missed_webhook' // Paystack had it as paid, we still had it pending (now applied)
    | 'amount_mismatch' // paid, but not the amount we recorded
    | 'currency_mismatch'
    | 'not_paid_at_paystack' // we recorded SUCCESS, Paystack says otherwise
    | 'needs_review' // the payment is waiting for a person (amount differs, plan changed...)
    | 'charge_stuck' // an automatic monthly charge still pending after a day
    | 'verify_error'; // Paystack could not be asked
  reference: string;
  transactionId: string;
  merchantId: string;
  detail: string;
}

export interface RecordedPayment {
  amountKobo: bigint;
  currency: string;
}

export interface PaystackView {
  status: string;
  amount: number;
  currency: string;
}

/** Problems with a payment we recorded as SUCCESS, compared with Paystack's answer. */
export function compareSuccess(ours: RecordedPayment, theirs: PaystackView): Pick<Mismatch, 'kind' | 'detail'>[] {
  const out: Pick<Mismatch, 'kind' | 'detail'>[] = [];
  if (theirs.status !== 'success') out.push({ kind: 'not_paid_at_paystack', detail: `Paystack status is "${theirs.status}"` });
  if (BigInt(theirs.amount) !== ours.amountKobo) out.push({ kind: 'amount_mismatch', detail: `Paystack amount ${theirs.amount}, ours ${ours.amountKobo}` });
  if (theirs.currency.toUpperCase() !== ours.currency.toUpperCase()) out.push({ kind: 'currency_mismatch', detail: `Paystack ${theirs.currency}, ours ${ours.currency}` });
  return out;
}

/** A pending payment older than this was never finished: mark it failed. */
export const ABANDON_AFTER_MS = 24 * 3_600_000;
/** Pending payments younger than this are left alone (the buyer may still be paying). */
export const STALE_AFTER_MS = 2 * 3_600_000;

export function isAbandoned(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() >= ABANDON_AFTER_MS;
}

/** Run fn over items, at most `limit` at a time (Paystack calls in parallel, but not too many). */
export async function eachLimit<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
```
