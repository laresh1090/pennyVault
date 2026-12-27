# backend/test/unit/collections-rules.test.ts

Copy this file to `project/backend/test/unit/collections-rules.test.ts`. 106 lines. Generated from the real code: do not edit here.

```ts
import { describe, expect, it } from 'vitest';
import { day } from '../../src/lib/dates';
import { cardExpiresBefore, cardLastDay, chargeFor, graceExpired, nextRetryAt, reminderFor, termsOf } from '../../src/services/collections-rules';
import { quote, quoteToJson } from '../../src/services/quote';
import { payLink, payToken, readPayToken } from '../../src/lib/paylink';

const ctx = {
  rules: { allowedTenures: [3], markupBpsByTenure: { '3': 0 }, minFirstPaymentBps: 0, minPriceKobo: 0n, maxPriceKobo: null, feePaidBy: 'CUSTOMER' as const },
  fees: { pvFeeBps: 150, pvFeeCapKobo: null },
  currency: 'NGN',
  start: day(2026, 1, 31),
};

describe('termsOf', () => {
  const q = quote(ctx, 30_000_00n, 3);
  it('reads the frozen rules, bigints included', () => {
    const t = termsOf({ currency: 'NGN', rules: { graceDays: 10, lateFeeKobo: '250000', retryDays: [3, 1, 1], reminderDaysBefore: [1, 3] }, quote: quoteToJson(q) });
    expect(t).toMatchObject({ currency: 'NGN', graceDays: 10, lateFeeKobo: 250000n, retryDays: [1, 3], reminderDaysBefore: [1, 3] });
    expect(t.quote.totalKobo).toBe(q.totalKobo);
  });
  it('works for a plan stored without rules', () => {
    expect(termsOf({ quote: quoteToJson(q) })).toMatchObject({ currency: 'NGN', graceDays: 14, retryDays: [1, 3] });
    expect(() => termsOf(null)).toThrow();
  });
  it('falls back to the defaults for missing or broken values', () => {
    const t = termsOf({ rules: { graceDays: -2, lateFeeKobo: 'lots', retryDays: 'x' }, quote: quoteToJson(q) });
    expect(t).toMatchObject({ currency: 'NGN', graceDays: 14, lateFeeKobo: 0n, retryDays: [1, 3], reminderDaysBefore: [3, 1] });
  });
  it('charges the frozen charge (with the customer fee) plus any late fee', () => {
    const line = q.schedule[1];
    expect(chargeFor(q, 2, 0n)).toEqual({ chargeKobo: line.chargeKobo, pvFeeKobo: line.pvFeeKobo });
    expect(chargeFor(q, 2, 500n).chargeKobo).toBe(line.chargeKobo + 500n);
    expect(line.chargeKobo).toBeGreaterThan(line.amountKobo); // the buyer pays the fee here
    expect(() => chargeFor(q, 9, 0n)).toThrow(RangeError);
  });
});

describe('nextRetryAt', () => {
  const due = day(2027, 1, 14);
  it('takes the first retry day after today, at 07:00 Lagos', () => {
    expect(nextRetryAt(due, [1, 3], due)?.toISOString()).toBe('2027-01-15T06:00:00.000Z');
    expect(nextRetryAt(due, [3, 1], day(2027, 1, 15))?.toISOString()).toBe('2027-01-17T06:00:00.000Z');
  });
  it('stops when the retry days are used up', () => {
    expect(nextRetryAt(due, [1, 3], day(2027, 1, 17))).toBeNull();
    expect(nextRetryAt(due, [], due)).toBeNull();
  });
});

describe('reminderFor', () => {
  const due = day(2027, 1, 14);
  const at = (d: number, autopay = true) => reminderFor({ dueDate: due, today: day(2027, 1, d), reminderDaysBefore: [3, 1], autopay });
  it('reminds on the store’s days before, and not on others', () => {
    expect(at(11)).toBe('before-3');
    expect(at(13)).toBe('before-1');
    expect(at(12)).toBeNull();
    expect(at(1)).toBeNull();
  });
  it('on the day only when nothing is charged automatically', () => {
    expect(at(14, true)).toBeNull();
    expect(at(14, false)).toBe('today');
  });
  it('1, 3 and 7 days late', () => {
    expect([15, 16, 17, 18, 21, 22].map((d) => at(d))).toEqual(['overdue-1', null, 'overdue-3', null, 'overdue-7', null]);
  });
});

describe('graceExpired', () => {
  it('after exactly the grace days', () => {
    expect(graceExpired(day(2027, 1, 1), day(2027, 1, 14), 14)).toBe(false);
    expect(graceExpired(day(2027, 1, 1), day(2027, 1, 15), 14)).toBe(true);
    expect(graceExpired(day(2027, 1, 1), day(2027, 1, 1), 0)).toBe(true);
  });
});

describe('cards', () => {
  it('works until the end of the expiry month (2- or 4-digit years)', () => {
    expect(cardLastDay('02', '28')?.toISOString().slice(0, 10)).toBe('2028-02-29');
    expect(cardLastDay('12', '2030')?.toISOString().slice(0, 10)).toBe('2030-12-31');
    expect(cardLastDay('13', '2030')).toBeNull();
  });
  it('warns only when it expires before the last payment', () => {
    expect(cardExpiresBefore({ expMonth: '03', expYear: '2027' }, day(2027, 3, 31))).toBe(false);
    expect(cardExpiresBefore({ expMonth: '03', expYear: '2027' }, day(2027, 4, 1))).toBe(true);
  });
});

describe('pay links', () => {
  const now = new Date('2026-12-14T10:00:00Z');
  it('round-trip, and expire after 30 days', () => {
    const t = payToken('cmxplan0000abc', now);
    expect(readPayToken(t, now)).toEqual({ ok: true, planId: 'cmxplan0000abc' });
    expect(readPayToken(t, new Date('2027-01-13T09:59:00Z'))).toEqual({ ok: true, planId: 'cmxplan0000abc' });
    expect(readPayToken(t, new Date('2027-01-13T10:01:00Z'))).toEqual({ ok: false, reason: 'expired' });
  });
  it('point at the checkout site', () => {
    expect(payLink('cmxplan0000abc', now)).toMatch(/^https?:\/\/[^/]+\/pay\/cmxplan0000abc\.[a-z0-9]+\.[a-f0-9]{32}$/);
  });
  it('refuse another plan, a longer life or garbage', () => {
    const [, exp, sig] = payToken('cmxplan0000abc', now).split('.');
    expect(readPayToken(`cmxplan0000xyz.${exp}.${sig}`, now)).toEqual({ ok: false, reason: 'invalid' });
    expect(readPayToken(`cmxplan0000abc.zzzzzz.${sig}`, now)).toEqual({ ok: false, reason: 'invalid' });
    expect(readPayToken('../../etc', now)).toEqual({ ok: false, reason: 'invalid' });
  });
});
```
