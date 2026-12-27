# backend/src/lib/money.ts

Copy this file to `project/backend/src/lib/money.ts`. 114 lines. Generated from the real code: do not edit here.

```ts
/*
 * Money maths. Pure functions, no I/O.
 *
 * Rules:
 *  - Amounts are whole minor units (kobo, pesewas, cents) as BigInt, the same type Prisma
 *    uses for the BigInt columns. Never floats.
 *  - Percentages are basis points (bps): 100 bps = 1%, 150 bps = 1.5%.
 *  - Splitting never loses or invents a minor unit: the parts always add up to the total.
 */

export const BPS = 10_000n;

/** Thrown for programming mistakes (negative amounts, zero parts...). Not shown to customers. */
export class MoneyError extends Error {}

function assertAmount(name: string, v: bigint): void {
  if (v < 0n) throw new MoneyError(`${name} must not be negative (got ${v})`);
}

function assertBps(name: string, bps: number): void {
  if (!Number.isInteger(bps) || bps < 0) throw new MoneyError(`${name} must be a whole, non-negative number of bps (got ${bps})`);
}

/** `amount * bps / 10_000`, rounded half up. */
export function percentOf(amount: bigint, bps: number): bigint {
  assertAmount('amount', amount);
  assertBps('bps', bps);
  return (amount * BigInt(bps) + BPS / 2n) / BPS;
}

/** `amount * bps / 10_000`, rounded up. Used for minimums ("at least 20%"), so we never ask for less than the rule. */
export function percentOfCeil(amount: bigint, bps: number): bigint {
  assertAmount('amount', amount);
  assertBps('bps', bps);
  return (amount * BigInt(bps) + BPS - 1n) / BPS;
}

/**
 * Split `total` into `parts` near-equal amounts. Leftover minor units go to the earliest parts,
 * so the first payments are at most 1 unit bigger and the sum is always exactly `total`.
 */
export function splitEvenly(total: bigint, parts: number): bigint[] {
  assertAmount('total', total);
  if (!Number.isInteger(parts) || parts < 1) throw new MoneyError(`parts must be a whole number >= 1 (got ${parts})`);
  const n = BigInt(parts);
  const base = total / n;
  const remainder = total - base * n; // 0 .. parts-1
  return Array.from({ length: parts }, (_, i) => base + (BigInt(i) < remainder ? 1n : 0n));
}

/**
 * Amounts for each installment. Without `first`, an even split. With `first`, installment 1 is
 * exactly `first` and the rest of the total is split evenly over the remaining installments.
 */
export function buildSchedule(total: bigint, tenure: number, first?: bigint): bigint[] {
  if (first === undefined) return splitEvenly(total, tenure);
  assertAmount('first', first);
  if (tenure < 2) throw new MoneyError('A custom first payment needs at least 2 installments');
  if (first > total) throw new MoneyError(`first (${first}) is bigger than total (${total})`);
  return [first, ...splitEvenly(total - first, tenure - 1)];
}

export const sum = (values: readonly bigint[]): bigint => values.reduce((a, b) => a + b, 0n);
export const minBig = (a: bigint, b: bigint): bigint => (a < b ? a : b);
export const maxBig = (a: bigint, b: bigint): bigint => (a > b ? a : b);

// ---------------------------------------------------------------- fees

export interface FeeSettings {
  /** PennyVault's rate for this merchant, in bps */
  pvFeeBps: number;
  /** optional ceiling per payment, in minor units */
  pvFeeCapKobo?: bigint | null;
}

/** PennyVault's fee on one payment: the merchant's rate, capped if they have a cap. */
export function pvFee(amount: bigint, fees: FeeSettings): bigint {
  const fee = percentOf(amount, fees.pvFeeBps);
  return fees.pvFeeCapKobo != null ? minBig(fee, fees.pvFeeCapKobo) : fee;
}

/*
 * Paystack's local card pricing, for ESTIMATES shown to merchants only. Accounting always
 * uses the real fee from Paystack's verify response (data.fees). Check paystack.com/pricing
 * before launch and when Paystack changes prices.
 */
interface PaystackPricing {
  bps: number;
  flat: bigint; // added per payment
  flatWaivedBelow: bigint; // flat part not charged below this amount
  cap: bigint | null;
}

const PAYSTACK_PRICING: Record<string, PaystackPricing> = {
  NGN: { bps: 150, flat: 100_00n, flatWaivedBelow: 2_500_00n, cap: 2_000_00n }, // 1.5% + ₦100 (waived under ₦2,500), capped at ₦2,000
};
// Currencies without a local entry: a deliberately high estimate so fee checks stay safe.
const PAYSTACK_FALLBACK: PaystackPricing = { bps: 390, flat: 0n, flatWaivedBelow: 0n, cap: null };

/** Rough Paystack fee for one payment (display and safety checks only). */
export function estimatePaystackFee(amount: bigint, currency: string): bigint {
  const p = PAYSTACK_PRICING[currency.toUpperCase()] ?? PAYSTACK_FALLBACK;
  const fee = percentOf(amount, p.bps) + (amount >= p.flatWaivedBelow ? p.flat : 0n);
  return p.cap != null ? minBig(fee, p.cap) : fee;
}

/**
 * Our fee must never be more than what is left after Paystack's fee, or the split would fail
 * or leave the merchant with nothing. True if `fee` is safe to take from `amount`.
 */
export function feeIsAffordable(amount: bigint, fee: bigint, currency: string): boolean {
  return fee <= amount - estimatePaystackFee(amount, currency);
}
```
