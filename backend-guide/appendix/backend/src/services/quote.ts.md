# backend/src/services/quote.ts

Copy this file to `project/backend/src/services/quote.ts`. 241 lines. Generated from the real code: do not edit here.

```ts
/*
 * Installment quotes: from a price and the merchant's plan rules to the exact schedule a
 * customer agrees to. Pure functions; the checkout freezes the result into
 * CheckoutSession.quote and the plan is created from that frozen copy, never recalculated.
 *
 * Words used here:
 *   price            what the item costs
 *   markup           the merchant's rate for paying over time (per plan length)
 *   total            price + markup = the plan balance the installments pay off
 *   convenience fee  PennyVault's fee added on top of each installment, ONLY when the
 *                    merchant chose "the customer pays the fee"
 *   charge           what the customer's card is actually charged for one installment
 *                    (= amount + convenience fee)
 *   pvFee            PennyVault's cut of one charge, sent to Paystack as transaction_charge
 */

import { AppError } from '../lib/errors';
import { buildSchedule, feeIsAffordable, maxBig, minBig, percentOf, percentOfCeil, pvFee, splitEvenly, sum, type FeeSettings } from '../lib/money';
import { dueDates, formatDay, today } from '../lib/dates';

export type FeePaidBy = 'MERCHANT' | 'CUSTOMER';

/** The parts of PlanRules a quote needs (a Prisma PlanRules row fits). */
export interface QuoteRules {
  allowedTenures: number[];
  /** {"3": 500, "6": 1000}: Prisma gives this back as JSON */
  markupBpsByTenure: unknown;
  minFirstPaymentBps: number;
  minPriceKobo: bigint;
  maxPriceKobo: bigint | null;
  feePaidBy: FeePaidBy;
}

export interface QuoteContext {
  rules: QuoteRules;
  fees: FeeSettings;
  currency: string;
  /** first due date; defaults to today in Lagos */
  start?: Date;
}

export interface QuoteLine {
  sequence: number;
  /** YYYY-MM-DD */
  dueDate: string;
  /** goes toward the plan balance */
  amountKobo: bigint;
  /** convenience fee added for the customer (0 when the merchant pays our fee) */
  feeKobo: bigint;
  /** what the card is charged */
  chargeKobo: bigint;
  /** PennyVault's cut of this charge (Paystack transaction_charge) */
  pvFeeKobo: bigint;
}

export interface Quote {
  currency: string;
  tenure: number;
  priceKobo: bigint;
  markupBps: number;
  markupKobo: bigint;
  /** plan balance: price + markup */
  totalKobo: bigint;
  feePaidBy: FeePaidBy;
  /** all convenience fees added together (0 when the merchant pays our fee) */
  convenienceFeeKobo: bigint;
  /** everything the customer pays over the plan */
  customerTotalKobo: bigint;
  /** charge for installment 1 (paid at checkout) */
  firstChargeKobo: bigint;
  /** regular charge for installments 2..n (the biggest one, so we never under-promise) */
  monthlyChargeKobo: bigint;
  /** smallest first payment allowed (balance part, before any convenience fee) */
  minFirstKobo: bigint;
  /** biggest first payment allowed (balance part) */
  maxFirstKobo: bigint;
  pvFeeTotalKobo: bigint;
  schedule: QuoteLine[];
}

/** A rule the price or choice breaks. Status 400; `code` tells the checkout which message to show. */
export class QuoteError extends AppError {
  constructor(code: string, message: string, details?: unknown) {
    super(400, code, message, details);
  }
}

/** Markup for a plan length, from the JSON column. Missing = 0%. */
export function markupBpsFor(rules: Pick<QuoteRules, 'markupBpsByTenure'>, tenure: number): number {
  const map = rules.markupBpsByTenure;
  if (map == null || typeof map !== 'object' || Array.isArray(map)) return 0;
  const v = (map as Record<string, unknown>)[String(tenure)];
  if (v == null) return 0;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
    throw new Error(`markupBpsByTenure[${tenure}] must be a whole, non-negative number (got ${String(v)})`);
  }
  return v;
}

/** Throws a QuoteError if the price can't be put on any plan. */
export function assertPriceAllowed(rules: QuoteRules, priceKobo: bigint): void {
  if (priceKobo <= 0n) throw new QuoteError('invalid_price', 'The price must be more than zero.');
  if (priceKobo < rules.minPriceKobo) {
    throw new QuoteError('price_below_minimum', 'This item costs less than the smallest amount this store offers installments for.', {
      minPriceKobo: rules.minPriceKobo,
    });
  }
  if (rules.maxPriceKobo != null && priceKobo > rules.maxPriceKobo) {
    throw new QuoteError('price_above_maximum', 'This item costs more than the largest amount this store offers installments for.', {
      maxPriceKobo: rules.maxPriceKobo,
    });
  }
}

/** One plan length. `firstKobo` = a bigger first payment the customer chose (balance part). */
export function quote(ctx: QuoteContext, priceKobo: bigint, tenure: number, firstKobo?: bigint): Quote {
  const { rules, fees, currency } = ctx;
  assertPriceAllowed(rules, priceKobo);
  if (!rules.allowedTenures.includes(tenure)) {
    throw new QuoteError('tenure_not_offered', `This store doesn't offer ${tenure}-month plans.`, { allowedTenures: rules.allowedTenures });
  }

  const markupBps = markupBpsFor(rules, tenure);
  const markupKobo = percentOf(priceKobo, markupBps);
  const totalKobo = priceKobo + markupKobo;
  if (totalKobo < BigInt(tenure)) {
    throw new QuoteError('invalid_price', 'The price is too small to split into installments.');
  }

  // First payment: at least the store's minimum %, and never smaller than an even share.
  const evenFirst = splitEvenly(totalKobo, tenure)[0];
  const minFirstKobo = maxBig(evenFirst, percentOfCeil(totalKobo, rules.minFirstPaymentBps));
  const maxFirstKobo = totalKobo - BigInt(tenure - 1); // every later installment keeps at least 1 unit
  if (firstKobo !== undefined) {
    if (firstKobo < minFirstKobo) {
      throw new QuoteError('first_payment_too_low', 'The first payment is below the minimum for this plan.', { minFirstKobo });
    }
    if (firstKobo > maxFirstKobo) {
      throw new QuoteError('first_payment_too_high', 'The first payment leaves nothing for the other installments. Choose a shorter plan or pay in full.', {
        maxFirstKobo,
      });
    }
  }
  const first = firstKobo ?? minFirstKobo;
  const amounts = first === evenFirst ? splitEvenly(totalKobo, tenure) : buildSchedule(totalKobo, tenure, first);
  const dates = dueDates(ctx.start ?? today(), tenure);

  const schedule: QuoteLine[] = amounts.map((amountKobo, i) => {
    const customerPays = rules.feePaidBy === 'CUSTOMER';
    // When the customer pays, our fee is on the installment and added on top; otherwise it comes out of the installment.
    const fee = pvFee(amountKobo, fees);
    const feeKobo = customerPays ? fee : 0n;
    const chargeKobo = amountKobo + feeKobo;
    if (!feeIsAffordable(chargeKobo, fee, currency)) {
      // Only possible if PennyVault's fee for this merchant is misconfigured (close to 100%).
      throw new QuoteError('fee_exceeds_payment', "This plan isn't available right now. Please choose another plan or contact the store.", {
        sequence: i + 1,
      });
    }
    return { sequence: i + 1, dueDate: formatDay(dates[i]), amountKobo, feeKobo, chargeKobo, pvFeeKobo: fee };
  });

  const convenienceFeeKobo = sum(schedule.map((l) => l.feeKobo));
  const later = schedule.slice(1).map((l) => l.chargeKobo);
  return {
    currency,
    tenure,
    priceKobo,
    markupBps,
    markupKobo,
    totalKobo,
    feePaidBy: rules.feePaidBy,
    convenienceFeeKobo,
    customerTotalKobo: totalKobo + convenienceFeeKobo,
    firstChargeKobo: schedule[0].chargeKobo,
    monthlyChargeKobo: later.length ? later.reduce(maxBig) : schedule[0].chargeKobo,
    minFirstKobo,
    maxFirstKobo,
    pvFeeTotalKobo: sum(schedule.map((l) => l.pvFeeKobo)),
    schedule,
  };
}

/** Every plan length the store offers, shortest first (default first payments). */
export function quoteAll(ctx: QuoteContext, priceKobo: bigint): Quote[] {
  assertPriceAllowed(ctx.rules, priceKobo);
  const out: Quote[] = [];
  for (const tenure of [...new Set(ctx.rules.allowedTenures)].sort((a, b) => a - b)) {
    try {
      out.push(quote(ctx, priceKobo, tenure));
    } catch (e) {
      // A plan length that can't work for this price is left out; other errors are real.
      if (e instanceof QuoteError && (e.code === 'fee_exceeds_payment' || e.code === 'invalid_price')) continue;
      throw e;
    }
  }
  return out;
}

// ---------------------------------------------------------------- storing a quote

/** JSON form of a Quote: every BigInt as a string of minor units (also the API format). */
export type QuoteJson = {
  [K in keyof Quote]: Quote[K] extends bigint ? string : K extends 'schedule' ? { [L in keyof QuoteLine]: QuoteLine[L] extends bigint ? string : QuoteLine[L] }[] : Quote[K];
};

const QUOTE_MONEY = ['priceKobo', 'markupKobo', 'totalKobo', 'convenienceFeeKobo', 'customerTotalKobo', 'firstChargeKobo', 'monthlyChargeKobo', 'minFirstKobo', 'maxFirstKobo', 'pvFeeTotalKobo'] as const;
const LINE_MONEY = ['amountKobo', 'feeKobo', 'chargeKobo', 'pvFeeKobo'] as const;

export function quoteToJson(q: Quote): QuoteJson {
  const out = { ...q, schedule: q.schedule.map((l) => ({ ...l })) } as Record<string, unknown> & { schedule: Record<string, unknown>[] };
  for (const k of QUOTE_MONEY) out[k] = q[k].toString();
  out.schedule.forEach((l, i) => LINE_MONEY.forEach((k) => (l[k] = q.schedule[i][k].toString())));
  return out as unknown as QuoteJson;
}

/** Read a quote back from JSON (CheckoutSession.quote). Throws if anything is missing or not a whole number. */
export function quoteFromJson(json: unknown): Quote {
  const big = (v: unknown, name: string): bigint => {
    if (typeof v !== 'string' || !/^\d+$/.test(v)) throw new Error(`Stored quote: ${name} is not a whole number`);
    return BigInt(v);
  };
  if (json == null || typeof json !== 'object' || !Array.isArray((json as { schedule?: unknown }).schedule)) {
    throw new Error('Stored quote is missing or malformed');
  }
  const j = json as Record<string, unknown> & { schedule: Record<string, unknown>[] };
  const q = { ...j } as Record<string, unknown>;
  for (const k of QUOTE_MONEY) q[k] = big(j[k], k);
  q.schedule = j.schedule.map((l, i) => {
    const line = { ...l } as Record<string, unknown>;
    for (const k of LINE_MONEY) line[k] = big(l[k], `schedule[${i}].${k}`);
    return line;
  });
  return q as unknown as Quote;
}

/** The lowest monthly charge across all offered plans: for "From ₦X/month" on the widget button. */
export function lowestMonthly(quotes: readonly Quote[]): bigint | null {
  return quotes.length ? quotes.map((q) => q.monthlyChargeKobo).reduce(minBig) : null;
}
```
