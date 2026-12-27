# backend/test/unit/agreement.test.ts

Copy this file to `project/backend/test/unit/agreement.test.ts`. 96 lines. Generated from the real code: do not edit here.

```ts
import { describe, expect, it } from 'vitest';
import { AGREEMENT_VERSION, buildAgreement, hashAgreement, type AgreementRules } from '../../src/services/agreement';
import { quote } from '../../src/services/quote';
import { day } from '../../src/lib/dates';

const store = { businessName: 'Lagos Solar Hub', supportEmail: 'help@solarhub.ng', email: 'owner@solarhub.ng' };
const quoteRules = {
  allowedTenures: [3, 6],
  markupBpsByTenure: { '3': 500, '6': 1000 },
  minFirstPaymentBps: 0,
  minPriceKobo: 0n,
  maxPriceKobo: null,
  feePaidBy: 'MERCHANT' as const,
};
const ctx = { rules: quoteRules, fees: { pvFeeBps: 150 }, currency: 'NGN', start: day(2027, 1, 13) };
const rules: AgreementRules = {
  graceDays: 14,
  lateFeeKobo: 200000n,
  earlyPayoffDiscountBps: 250,
  releasePolicy: 'ON_FULL_PAYMENT',
  retryDays: [1, 3],
  reminderDaysBefore: [3, 1],
  termsText: 'Items are collected from our Ikeja store.\n\nNo returns on installed units.',
};

const all = (a: ReturnType<typeof buildAgreement>) => a.text;

describe('buyer agreement', () => {
  const q = quote(ctx, 100000000n, 3); // ₦1,000,000 over 3 months at 5%
  const a = buildAgreement({ store, rules, itemName: 'Solar Inverter 5kVA', quote: q });

  it('states who the agreement is with and the plan numbers', () => {
    expect(a.version).toBe(AGREEMENT_VERSION);
    expect(a.title).toBe('Installment agreement: Solar Inverter 5kVA');
    expect(all(a)).toContain('from Lagos Solar Hub ("the store")');
    expect(all(a)).toContain('is not lending you money');
    expect(all(a)).toContain('Item price: ₦1,000,000.');
    expect(all(a)).toContain('₦50,000 (5% of the price)');
    expect(all(a)).toContain('Total you will pay: ₦1,050,000.');
    expect(a.sections[1].table).toEqual([
      ['Today', '₦350,000'],
      ['13 February 2027', '₦350,000'],
      ['13 March 2027', '₦350,000'],
    ]);
  });

  it('includes the store rules: autopay, reminders, retries, late fee, grace, release, payoff, own terms', () => {
    const t = all(a);
    expect(t).toContain('remind you by email 3 days and 1 day before');
    expect(t).toContain('try again 3 days and 1 day after');
    expect(t).toContain('late fee of ₦2,000');
    expect(t).toContain('still unpaid 14 days after');
    expect(t).toContain('gives it to you once every installment has been paid');
    expect(t).toContain('takes 2.5% off the remaining balance');
    expect(t).toContain("9. Lagos Solar Hub's own terms");
    expect(a.sections.at(-1)!.paragraphs).toEqual(['Items are collected from our Ikeja store.', 'No returns on installed units.']);
    expect(a.consent).toContain('I agree to this installment plan with Lagos Solar Hub');
  });

  it('hash is stable for the same text and changes with any number', () => {
    const again = buildAgreement({ store, rules, itemName: 'Solar Inverter 5kVA', quote: q });
    expect(again.hash).toBe(a.hash);
    expect(a.hash).toBe(hashAgreement(a.text));
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    const other = buildAgreement({ store, rules: { ...rules, lateFeeKobo: 300000n }, itemName: 'Solar Inverter 5kVA', quote: q });
    expect(other.hash).not.toBe(a.hash);
  });

  it('covers the other choices: no markup, customer pays fee, no late fee, no grace, other release policies, sample', () => {
    const free = quote({ ...ctx, rules: { ...quoteRules, markupBpsByTenure: {}, feePaidBy: 'CUSTOMER' } }, 100000000n, 6);
    const b = buildAgreement({
      store: { ...store, supportEmail: null },
      rules: { ...rules, lateFeeKobo: 0n, graceDays: 0, earlyPayoffDiscountBps: 0, releasePolicy: 'ON_FIRST_PAYMENT', retryDays: [], reminderDaysBefore: [], termsText: '  ' },
      itemName: 'Fan',
      quote: free,
      sample: true,
    });
    const t = all(b);
    expect(t).toContain('SAMPLE: example numbers only');
    expect(t).toContain('charges nothing extra for paying over 6 months');
    expect(t).toContain('PennyVault service fee:');
    expect(t).toContain('does not charge late fees');
    expect(t).toContain('is not made on its due date, the plan is in default');
    expect(t).toContain('after your first payment today');
    expect(t).toContain('at no extra cost');
    expect(t).toContain('owner@solarhub.ng');
    expect(t).not.toContain('remind you');
    expect(t).not.toContain("'s own terms");
    expect(t).not.toContain('section 9');
    const decide = buildAgreement({ store, rules: { ...rules, releasePolicy: 'MERCHANT_DECIDES' }, itemName: 'Fan', quote: quote(ctx, 1000n, 3) });
    expect(all(decide)).toContain('The store will tell you when you can collect the item');
    const one = quote({ ...ctx, rules: { ...quoteRules, allowedTenures: [1] } } as never, 1000n, 1);
    expect(all(buildAgreement({ store, rules, itemName: 'Pen', quote: one }))).toContain('You pay ₦10 today.');
  });
});
```
