# backend/test/unit/quote.test.ts

Copy this file to `project/backend/test/unit/quote.test.ts`. 279 lines. Generated from the real code: do not edit here.

```ts
import { describe, expect, it } from 'vitest';
import { day, formatDay, today } from '../../src/lib/dates';
import { sum } from '../../src/lib/money';
import { QuoteError, lowestMonthly, markupBpsFor, quote, quoteAll, quoteFromJson, quoteToJson, type QuoteContext, type QuoteRules } from '../../src/services/quote';
import { mulberry32 } from './rng';

const NAIRA = 100n;
const ngn = (naira: number) => BigInt(naira) * NAIRA;

function ctx(over: Partial<QuoteRules> = {}, fees: QuoteContext['fees'] = { pvFeeBps: 150 }): QuoteContext {
  return {
    rules: {
      allowedTenures: [3, 6],
      markupBpsByTenure: { '3': 500, '6': 1000 },
      minFirstPaymentBps: 0,
      minPriceKobo: 0n,
      maxPriceKobo: null,
      feePaidBy: 'MERCHANT',
      ...over,
    },
    fees,
    currency: 'NGN',
    start: day(2026, 12, 13),
  };
}

function expectQuoteError(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(QuoteError);
    expect((e as QuoteError).code).toBe(code);
    expect((e as QuoteError).status).toBe(400);
    return e as QuoteError;
  }
  throw new Error(`expected QuoteError ${code}`);
}

describe('quote: the worked example (₦1,000,000, 3 months at 5%, PennyVault 1.5%)', () => {
  const q = quote(ctx(), ngn(1_000_000), 3);

  it('adds the merchant markup', () => {
    expect(q.markupBps).toBe(500);
    expect(q.markupKobo).toBe(ngn(50_000));
    expect(q.totalKobo).toBe(ngn(1_050_000));
  });

  it('splits into three ₦350,000 installments a month apart', () => {
    expect(q.schedule.map((l) => l.amountKobo)).toEqual([ngn(350_000), ngn(350_000), ngn(350_000)]);
    expect(q.schedule.map((l) => l.dueDate)).toEqual(['2026-12-13', '2027-01-13', '2027-02-13']);
    expect(q.schedule.map((l) => l.sequence)).toEqual([1, 2, 3]);
    expect(q.firstChargeKobo).toBe(ngn(350_000));
    expect(q.monthlyChargeKobo).toBe(ngn(350_000));
  });

  it('takes our 1.5% out of each installment when the merchant pays the fee', () => {
    for (const l of q.schedule) {
      expect(l.pvFeeKobo).toBe(ngn(5_250));
      expect(l.feeKobo).toBe(0n);
      expect(l.chargeKobo).toBe(l.amountKobo);
    }
    expect(q.feePaidBy).toBe('MERCHANT');
    expect(q.convenienceFeeKobo).toBe(0n);
    expect(q.customerTotalKobo).toBe(ngn(1_050_000));
    expect(q.pvFeeTotalKobo).toBe(ngn(15_750));
  });

  it('reports the allowed first-payment range', () => {
    expect(q.minFirstKobo).toBe(ngn(350_000));
    expect(q.maxFirstKobo).toBe(ngn(1_050_000) - 2n);
  });
});

describe('quote: the customer pays the PennyVault fee', () => {
  const q = quote(ctx({ feePaidBy: 'CUSTOMER' }), ngn(1_000_000), 3);

  it('adds the fee on top of each installment', () => {
    for (const l of q.schedule) {
      expect(l.feeKobo).toBe(ngn(5_250));
      expect(l.chargeKobo).toBe(ngn(355_250));
      expect(l.pvFeeKobo).toBe(ngn(5_250));
    }
    expect(q.convenienceFeeKobo).toBe(ngn(15_750));
    expect(q.customerTotalKobo).toBe(ngn(1_065_750));
    expect(q.totalKobo).toBe(ngn(1_050_000)); // the plan balance itself doesn't change
    expect(q.firstChargeKobo).toBe(ngn(355_250));
  });

  it('respects a fee cap', () => {
    const capped = quote(ctx({ feePaidBy: 'CUSTOMER' }, { pvFeeBps: 150, pvFeeCapKobo: ngn(2_000) }), ngn(1_000_000), 3);
    expect(capped.schedule[0].feeKobo).toBe(ngn(2_000));
  });
});

describe('quote: rounding', () => {
  it('rounds the markup and gives leftover kobo to installment 1', () => {
    const q = quote(ctx(), 1001n, 3); // 5% of 1001 = 50.05 -> 50
    expect(q.markupKobo).toBe(50n);
    expect(q.schedule.map((l) => l.amountKobo)).toEqual([351n, 350n, 350n]);
    expect(sum(q.schedule.map((l) => l.amountKobo))).toBe(q.totalKobo);
  });

  it('uses 0% when a plan length has no markup set', () => {
    const q = quote(ctx({ markupBpsByTenure: { '3': 500 } }), ngn(60_000), 6);
    expect(q.markupBps).toBe(0);
    expect(q.totalKobo).toBe(ngn(60_000));
    expect(q.schedule.every((l) => l.amountKobo === ngn(10_000))).toBe(true);
  });

  it('schedule always adds up to the total (2,000 random cases)', () => {
    const rand = mulberry32(42);
    for (let i = 0; i < 2_000; i++) {
      const tenure = 2 + Math.floor(rand() * 11);
      const c = ctx({
        allowedTenures: [tenure],
        markupBpsByTenure: { [tenure]: Math.floor(rand() * 3_000) },
        minFirstPaymentBps: Math.floor(rand() * 6_000),
        feePaidBy: rand() < 0.5 ? 'MERCHANT' : 'CUSTOMER',
      });
      const price = ngn(10_000 + Math.floor(rand() * 50_000_000));
      const q = quote(c, price, tenure);
      expect(sum(q.schedule.map((l) => l.amountKobo))).toBe(q.totalKobo);
      expect(sum(q.schedule.map((l) => l.chargeKobo))).toBe(q.customerTotalKobo);
      expect(q.schedule[0].amountKobo).toBe(q.minFirstKobo);
      for (const l of q.schedule.slice(1)) expect(l.amountKobo <= q.schedule[0].amountKobo).toBe(true);
    }
  });
});

describe('quote: first payment', () => {
  it('raises the first payment to the store minimum', () => {
    const q = quote(ctx({ minFirstPaymentBps: 4_000 }), ngn(1_000_000), 3); // 40% of ₦1.05m
    expect(q.minFirstKobo).toBe(ngn(420_000));
    expect(q.schedule.map((l) => l.amountKobo)).toEqual([ngn(420_000), ngn(315_000), ngn(315_000)]);
  });

  it('keeps an even split when the minimum is below an even share', () => {
    const q = quote(ctx({ minFirstPaymentBps: 2_000 }), ngn(1_000_000), 3); // 20% < 33%
    expect(q.minFirstKobo).toBe(ngn(350_000));
  });

  it('accepts a bigger first payment chosen by the customer', () => {
    const q = quote(ctx(), ngn(1_000_000), 3, ngn(500_000));
    expect(q.schedule.map((l) => l.amountKobo)).toEqual([ngn(500_000), ngn(275_000), ngn(275_000)]);
    expect(q.firstChargeKobo).toBe(ngn(500_000));
    expect(q.monthlyChargeKobo).toBe(ngn(275_000));
  });

  it('treats a chosen first payment equal to the even share as an even split', () => {
    const q = quote(ctx(), 1001n, 3, 351n);
    expect(q.schedule.map((l) => l.amountKobo)).toEqual([351n, 350n, 350n]);
  });

  it('rejects a first payment below the minimum', () => {
    const e = expectQuoteError(() => quote(ctx(), ngn(1_000_000), 3, ngn(300_000)), 'first_payment_too_low');
    expect(e.details).toEqual({ minFirstKobo: ngn(350_000) });
  });

  it('rejects a first payment that leaves nothing for later', () => {
    expectQuoteError(() => quote(ctx(), ngn(1_000_000), 3, ngn(1_050_000) - 1n), 'first_payment_too_high');
    expect(() => quote(ctx(), ngn(1_000_000), 3, ngn(1_050_000) - 2n)).not.toThrow();
  });
});

describe('quote: store rules', () => {
  it('rejects zero or negative prices', () => {
    expectQuoteError(() => quote(ctx(), 0n, 3), 'invalid_price');
    expectQuoteError(() => quote(ctx(), -5n, 3), 'invalid_price');
  });

  it('enforces the price range', () => {
    const c = ctx({ minPriceKobo: ngn(50_000), maxPriceKobo: ngn(5_000_000) });
    expect(expectQuoteError(() => quote(c, ngn(49_999), 3), 'price_below_minimum').details).toEqual({ minPriceKobo: ngn(50_000) });
    expect(expectQuoteError(() => quote(c, ngn(5_000_001), 3), 'price_above_maximum').details).toEqual({ maxPriceKobo: ngn(5_000_000) });
    expect(() => quote(c, ngn(50_000), 3)).not.toThrow();
    expect(() => quote(c, ngn(5_000_000), 3)).not.toThrow();
  });

  it('only offers the store’s plan lengths', () => {
    expectQuoteError(() => quote(ctx(), ngn(100_000), 4), 'tenure_not_offered');
  });

  it('refuses a price too small to split', () => {
    expectQuoteError(() => quote(ctx({ allowedTenures: [6], markupBpsByTenure: {} }), 5n, 6), 'invalid_price');
  });

  it('refuses a plan when a misconfigured PennyVault fee would leave nothing after Paystack', () => {
    expectQuoteError(() => quote(ctx({}, { pvFeeBps: 9_900 }), ngn(100), 3), 'fee_exceeds_payment');
  });

  it('handles a single-payment plan', () => {
    const q = quote(ctx({ allowedTenures: [1], markupBpsByTenure: {} }), ngn(5_000), 1);
    expect(q.schedule).toHaveLength(1);
    expect(q.monthlyChargeKobo).toBe(ngn(5_000));
  });

  it('starts today in Lagos by default', () => {
    const c = ctx();
    delete c.start;
    expect(quote(c, ngn(10_000), 3).schedule[0].dueDate).toBe(formatDay(today()));
  });
});

describe('markupBpsFor', () => {
  it('reads the JSON column safely', () => {
    expect(markupBpsFor({ markupBpsByTenure: { '3': 500 } }, 3)).toBe(500);
    expect(markupBpsFor({ markupBpsByTenure: { '3': 500 } }, 6)).toBe(0);
    expect(markupBpsFor({ markupBpsByTenure: null }, 3)).toBe(0);
    expect(markupBpsFor({ markupBpsByTenure: [500] }, 3)).toBe(0);
    expect(markupBpsFor({ markupBpsByTenure: 'x' }, 3)).toBe(0);
  });

  it('throws on corrupt values', () => {
    expect(() => markupBpsFor({ markupBpsByTenure: { '3': '500' } }, 3)).toThrow();
    expect(() => markupBpsFor({ markupBpsByTenure: { '3': -1 } }, 3)).toThrow();
    expect(() => markupBpsFor({ markupBpsByTenure: { '3': 1.5 } }, 3)).toThrow();
  });
});

describe('quoteAll', () => {
  it('returns every offered plan, shortest first, without duplicates', () => {
    const qs = quoteAll(ctx({ allowedTenures: [6, 3, 6] }), ngn(1_000_000));
    expect(qs.map((q) => q.tenure)).toEqual([3, 6]);
    expect(qs[1].totalKobo).toBe(ngn(1_100_000));
  });

  it('leaves out plan lengths that can’t work for a tiny price', () => {
    const qs = quoteAll(ctx({ allowedTenures: [2, 12], markupBpsByTenure: {} }), 5n);
    expect(qs.map((q) => q.tenure)).toEqual([2]);
  });

  it('leaves out plan lengths where the fees would eat the installment', () => {
    // 96% fee: a ₦9,000 single payment still clears Paystack's 1.5% + ₦100, three ₦3,000 payments don't
    const qs = quoteAll(ctx({ allowedTenures: [1, 3], markupBpsByTenure: {} }, { pvFeeBps: 9_600 }), ngn(9_000));
    expect(qs.map((q) => q.tenure)).toEqual([1]);
  });

  it('still fails for price-range errors and corrupt settings', () => {
    expectQuoteError(() => quoteAll(ctx({ maxPriceKobo: ngn(1) }), ngn(2)), 'price_above_maximum');
    expect(() => quoteAll(ctx({ markupBpsByTenure: { '3': 'bad' } }), ngn(10_000))).toThrow(/markupBpsByTenure/);
  });
});

describe('lowestMonthly', () => {
  it('finds the cheapest monthly charge, or null', () => {
    // 6 months: ₦1.1m / 6 leaves 2 kobo over, so installments 1 and 2 are 1 kobo bigger; "monthly" is the biggest later one
    expect(lowestMonthly(quoteAll(ctx(), ngn(1_000_000)))).toBe(ngn(1_100_000) / 6n + 1n);
    expect(lowestMonthly([])).toBeNull();
  });
});

describe('quoteToJson / quoteFromJson', () => {
  const q = quote(ctx({ feePaidBy: 'CUSTOMER', minFirstPaymentBps: 4_000 }), ngn(1_234_567), 6);

  it('stores money as strings and reads it back exactly', () => {
    const json = quoteToJson(q);
    expect(json.totalKobo).toBe(q.totalKobo.toString());
    expect(json.schedule[2].chargeKobo).toBe(q.schedule[2].chargeKobo.toString());
    const back = quoteFromJson(JSON.parse(JSON.stringify(json)));
    expect(back).toEqual(q);
  });

  it('does not change the original quote', () => {
    quoteToJson(q);
    expect(typeof q.totalKobo).toBe('bigint');
    expect(typeof q.schedule[0].amountKobo).toBe('bigint');
  });

  it('rejects broken stored quotes', () => {
    const json = JSON.parse(JSON.stringify(quoteToJson(q)));
    expect(() => quoteFromJson(null)).toThrow(/malformed/);
    expect(() => quoteFromJson({ totalKobo: '1' })).toThrow(/malformed/);
    expect(() => quoteFromJson({ ...json, totalKobo: '12.5' })).toThrow(/totalKobo/);
    expect(() => quoteFromJson({ ...json, priceKobo: 5 })).toThrow(/priceKobo/);
    const badLine = { ...json, schedule: [{ ...json.schedule[0], feeKobo: '-1' }] };
    expect(() => quoteFromJson(badLine)).toThrow(/schedule\[0\]\.feeKobo/);
  });
});
```
