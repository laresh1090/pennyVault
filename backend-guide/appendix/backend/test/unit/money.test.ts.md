# backend/test/unit/money.test.ts

Copy this file to `project/backend/test/unit/money.test.ts`. 171 lines. Generated from the real code: do not edit here.

```ts
import { describe, expect, it } from 'vitest';
import {
  MoneyError,
  buildSchedule,
  estimatePaystackFee,
  feeIsAffordable,
  maxBig,
  minBig,
  percentOf,
  percentOfCeil,
  pvFee,
  splitEvenly,
  sum,
} from '../../src/lib/money';
import { mulberry32 } from './rng';

describe('percentOf', () => {
  it('works in basis points', () => {
    expect(percentOf(1_000_000_00n, 500)).toBe(50_000_00n); // 5% of ₦1m
    expect(percentOf(350_000_00n, 150)).toBe(5_250_00n); // 1.5% of ₦350k
    expect(percentOf(0n, 150)).toBe(0n);
    expect(percentOf(123n, 0)).toBe(0n);
  });

  it('rounds half up', () => {
    expect(percentOf(1n, 5_000)).toBe(1n); // 0.5 -> 1
    expect(percentOf(3n, 5_000)).toBe(2n); // 1.5 -> 2
    expect(percentOf(1n, 4_999)).toBe(0n); // 0.4999 -> 0
  });

  it('handles very large amounts without losing precision', () => {
    const fiftyBillionNaira = 50_000_000_000_00n;
    expect(percentOf(fiftyBillionNaira, 1)).toBe(5_000_000_00n); // 0.01% of ₦50bn = ₦5m
  });

  it('rejects negative amounts and bad bps', () => {
    expect(() => percentOf(-1n, 100)).toThrow(MoneyError);
    expect(() => percentOf(1n, -1)).toThrow(MoneyError);
    expect(() => percentOf(1n, 1.5)).toThrow(MoneyError);
  });
});

describe('percentOfCeil', () => {
  it('rounds any fraction up', () => {
    expect(percentOfCeil(1n, 1)).toBe(1n);
    expect(percentOfCeil(10_000n, 2_000)).toBe(2_000n); // exact stays exact
    expect(percentOfCeil(10_001n, 2_000)).toBe(2_001n);
    expect(percentOfCeil(0n, 2_000)).toBe(0n);
  });

  it('rejects negative amounts and bad bps', () => {
    expect(() => percentOfCeil(-5n, 100)).toThrow(MoneyError);
    expect(() => percentOfCeil(5n, -100)).toThrow(MoneyError);
  });
});

describe('splitEvenly', () => {
  it('splits exactly when it divides', () => {
    expect(splitEvenly(1_050_000_00n, 3)).toEqual([350_000_00n, 350_000_00n, 350_000_00n]);
  });

  it('gives leftover units to the earliest parts', () => {
    expect(splitEvenly(100n, 3)).toEqual([34n, 33n, 33n]);
    expect(splitEvenly(101n, 3)).toEqual([34n, 34n, 33n]);
    expect(splitEvenly(2n, 3)).toEqual([1n, 1n, 0n]);
  });

  it('handles one part and zero', () => {
    expect(splitEvenly(999n, 1)).toEqual([999n]);
    expect(splitEvenly(0n, 2)).toEqual([0n, 0n]);
  });

  it('rejects bad input', () => {
    expect(() => splitEvenly(10n, 0)).toThrow(MoneyError);
    expect(() => splitEvenly(10n, 2.5)).toThrow(MoneyError);
    expect(() => splitEvenly(-10n, 2)).toThrow(MoneyError);
  });
});

describe('buildSchedule', () => {
  it('is an even split without a first payment', () => {
    expect(buildSchedule(100n, 3)).toEqual([34n, 33n, 33n]);
  });

  it('uses the first payment and splits the rest', () => {
    expect(buildSchedule(1_000n, 4, 400n)).toEqual([400n, 200n, 200n, 200n]);
    expect(buildSchedule(1_000n, 3, 1_000n)).toEqual([1_000n, 0n, 0n]);
    expect(buildSchedule(1_001n, 3, 500n)).toEqual([500n, 251n, 250n]);
  });

  it('rejects impossible first payments', () => {
    expect(() => buildSchedule(1_000n, 3, 1_001n)).toThrow(MoneyError);
    expect(() => buildSchedule(1_000n, 1, 500n)).toThrow(MoneyError);
    expect(() => buildSchedule(1_000n, 3, -1n)).toThrow(MoneyError);
  });

  it('always adds up to the total (10,000 random cases)', () => {
    const rand = mulberry32(20261213);
    const bad: string[] = [];
    for (let i = 0; i < 10_000; i++) {
      const total = BigInt(Math.floor(rand() * 5_000_000_000_00));
      const tenure = 2 + Math.floor(rand() * 23);
      const useFirst = rand() < 0.5;
      const first = useFirst ? BigInt(Math.floor(rand() * Number(total))) : undefined;
      const parts = buildSchedule(total, tenure, first);
      const rest = useFirst ? parts.slice(1) : parts;
      const ok =
        parts.length === tenure &&
        sum(parts) === total &&
        maxBigOf(rest) - minBigOf(rest) <= 1n && // the even part never differs by more than 1 unit
        parts.every((p) => p >= 0n);
      if (!ok) bad.push(`total=${total} tenure=${tenure} first=${first}`);
    }
    expect(bad).toEqual([]);
  });
});

const maxBigOf = (xs: bigint[]) => xs.reduce(maxBig);
const minBigOf = (xs: bigint[]) => xs.reduce(minBig);

describe('helpers', () => {
  it('sum, minBig, maxBig', () => {
    expect(sum([])).toBe(0n);
    expect(sum([1n, 2n, 3n])).toBe(6n);
    expect(minBig(2n, 3n)).toBe(2n);
    expect(minBig(3n, 2n)).toBe(2n);
    expect(maxBig(2n, 3n)).toBe(3n);
    expect(maxBig(3n, 2n)).toBe(3n);
  });
});

describe('pvFee', () => {
  it('is the merchant rate', () => {
    expect(pvFee(350_000_00n, { pvFeeBps: 150 })).toBe(5_250_00n);
    expect(pvFee(350_000_00n, { pvFeeBps: 150, pvFeeCapKobo: null })).toBe(5_250_00n);
  });

  it('respects a cap', () => {
    expect(pvFee(350_000_00n, { pvFeeBps: 150, pvFeeCapKobo: 3_000_00n })).toBe(3_000_00n);
    expect(pvFee(10_000_00n, { pvFeeBps: 150, pvFeeCapKobo: 3_000_00n })).toBe(150_00n);
  });
});

describe('estimatePaystackFee (NGN)', () => {
  it('is 1.5% + ₦100, capped at ₦2,000', () => {
    expect(estimatePaystackFee(10_000_00n, 'NGN')).toBe(150_00n + 100_00n);
    expect(estimatePaystackFee(350_000_00n, 'NGN')).toBe(2_000_00n); // the worked example in the spec
  });

  it('waives the ₦100 under ₦2,500', () => {
    expect(estimatePaystackFee(2_000_00n, 'NGN')).toBe(30_00n);
    expect(estimatePaystackFee(2_500_00n, 'ngn')).toBe(37_50n + 100_00n);
  });

  it('uses a cautious estimate for other currencies', () => {
    expect(estimatePaystackFee(10_000n, 'GHS')).toBe(390n);
  });
});

describe('feeIsAffordable', () => {
  it('allows a normal fee', () => {
    expect(feeIsAffordable(350_000_00n, 5_250_00n, 'NGN')).toBe(true);
  });

  it('refuses a fee that eats the payment', () => {
    // ₦100 payment: Paystack ~₦1.50, so a ₦99 fee leaves less than nothing
    expect(feeIsAffordable(100_00n, 99_00n, 'NGN')).toBe(false);
    expect(feeIsAffordable(100_00n, 98_50n, 'NGN')).toBe(true); // exactly what's left
  });
});
```
