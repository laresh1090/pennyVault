# backend/test/unit/dashboard-pure.test.ts

Copy this file to `project/backend/test/unit/dashboard-pure.test.ts`. 101 lines. Generated from the real code: do not edit here.

```ts
import { describe, expect, it } from 'vitest';
import { allocateRefund, refundLedger } from '../../src/services/plan-actions';
import { csvCell, csvMoney, refundableOf } from '../../src/services/merchant-data';

const pay = (id: string, amount: bigint, opts: { refunded?: bigint; status?: string; review?: boolean; day?: number } = {}) => ({
  id,
  paystackRef: `pv_fi_${id}`,
  status: opts.status ?? 'SUCCESS',
  amountKobo: amount,
  refundedKobo: opts.refunded ?? 0n,
  needsReview: opts.review ?? false,
  createdAt: new Date(Date.UTC(2026, 0, opts.day ?? 1)),
});

describe('allocateRefund', () => {
  it('takes from the newest payment first, never more than is left of each', () => {
    const p = [pay('a', 100n, { day: 1 }), pay('b', 50n, { day: 3 }), pay('c', 80n, { day: 2, refunded: 30n, status: 'PARTIALLY_REFUNDED' })];
    expect(allocateRefund(p, 120n)).toEqual([
      { transactionId: 'b', reference: 'pv_fi_b', amountKobo: 50n },
      { transactionId: 'c', reference: 'pv_fi_c', amountKobo: 50n },
      { transactionId: 'a', reference: 'pv_fi_a', amountKobo: 20n },
    ]);
    expect(allocateRefund(p, 30n)).toEqual([{ transactionId: 'b', reference: 'pv_fi_b', amountKobo: 30n }]);
  });

  it('skips failed, fully refunded and flagged payments', () => {
    const p = [pay('a', 100n, { status: 'FAILED' }), pay('b', 50n, { status: 'REFUNDED', refunded: 50n }), pay('c', 40n, { review: true }), pay('d', 10n)];
    expect(allocateRefund(p, 10n)).toEqual([{ transactionId: 'd', reference: 'pv_fi_d', amountKobo: 10n }]);
    expect(() => allocateRefund(p, 11n)).toThrow(RangeError);
  });

  it('returns nothing for a zero refund', () => {
    expect(allocateRefund([pay('a', 100n)], 0n)).toEqual([]);
  });

  it('always adds up to the amount asked (random cases)', () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    for (let k = 0; k < 500; k++) {
      const p = Array.from({ length: 1 + rnd(6) }, (_, i) => {
        const amount = BigInt(1 + rnd(100_000));
        return pay(String(i), amount, { refunded: BigInt(rnd(Number(amount))), day: 1 + rnd(28) });
      });
      const max = refundableOf(p);
      const ask = max === 0n ? 0n : BigInt(rnd(Number(max)) + 1);
      const slices = allocateRefund(p, ask);
      expect(slices.reduce((t, s) => t + s.amountKobo, 0n)).toBe(ask);
      for (const s of slices) {
        const t = p.find((x) => x.id === s.transactionId)!;
        expect(s.amountKobo).toBeLessThanOrEqual(t.amountKobo - t.refundedKobo);
        expect(s.amountKobo).toBeGreaterThan(0n);
      }
    }
  });
});

describe('refundableOf', () => {
  it('adds what is left of usable payments', () => {
    expect(refundableOf([pay('a', 100n), pay('b', 80n, { refunded: 30n, status: 'PARTIALLY_REFUNDED' }), pay('c', 9n, { status: 'FAILED' }), pay('d', 7n, { review: true })])).toBe(150n);
  });
});

describe('refundLedger', () => {
  it('moves the money from the store out to the buyer and adds up to zero', () => {
    const lines = refundLedger(12_345n);
    expect(lines).toEqual([
      { account: 'MERCHANT_SETTLEMENT', amountKobo: 12_345n },
      { account: 'REFUND', amountKobo: -12_345n },
    ]);
    expect(lines.reduce((t, l) => t + l.amountKobo, 0n)).toBe(0n);
  });
});

describe('CSV helpers', () => {
  it('writes money as plain numbers with two decimals', () => {
    expect(csvMoney(14_300_000n)).toBe('143000.00');
    expect(csvMoney(5n)).toBe('0.05');
    expect(csvMoney(0n)).toBe('0.00');
    expect(csvMoney(-250n)).toBe('-2.50');
  });

  it('quotes cells that need it', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a, b')).toBe('"a, b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(12)).toBe('12');
    expect(csvCell(12n)).toBe('12');
  });

  it("stops a spreadsheet running a cell as a formula, but leaves numbers alone", () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"');
    expect(csvCell('+234')).toBe("'+234");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('-cmd')).toBe("'-cmd");
    expect(csvCell('-2.50')).toBe('-2.50');
  });
});
```
