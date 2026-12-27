# backend/test/unit/currency-sms-defaults.test.ts

Copy this file to `project/backend/test/unit/currency-sms-defaults.test.ts`. 88 lines. Generated from the real code: do not edit here.

```ts
import { describe, expect, it } from 'vitest';
import { canPlan, isPlanOpen, nextPlanStatus } from '../../src/services/plan-state';
import { callingCodeFor, normalizeNgPhone, normalizePhone } from '../../src/lib/validate';
import { accountOf, bankCountryFor, isPaystackCurrency, modeOf } from '../../src/lib/paystack';
import { hasSms, renderSms } from '../../src/services/templates';
import { buildAgreement, type AgreementRules } from '../../src/services/agreement';
import { quote } from '../../src/services/quote';
import { day } from '../../src/lib/dates';

describe('written off plans', () => {
  it('only a defaulted plan can be written off, and then it is closed', () => {
    expect(nextPlanStatus('DEFAULTED', 'WRITE_OFF')).toBe('WRITTEN_OFF');
    for (const s of ['ACTIVE', 'OVERDUE', 'COMPLETED', 'PAID_OFF', 'CANCELLED', 'WRITTEN_OFF'] as const) expect(canPlan(s, 'WRITE_OFF')).toBe(false);
    expect(isPlanOpen('WRITTEN_OFF')).toBe(false);
    for (const e of ['CANCELLED', 'ALL_PAID', 'OVERDUE_CLEARED', 'GRACE_EXPIRED'] as const) expect(canPlan('WRITTEN_OFF', e)).toBe(false);
  });
});

describe('phone numbers', () => {
  it('local numbers take the store country, + numbers come from anywhere', () => {
    expect(normalizePhone('0803 123 4567')).toBe('2348031234567');
    expect(normalizeNgPhone('+234 803 123 4567')).toBe('2348031234567');
    expect(normalizePhone('024 412 3456', '233')).toBe('233244123456');
    expect(normalizePhone('0712 345678', callingCodeFor('KES'))).toBe('254712345678');
    expect(normalizePhone('082 123 4567', callingCodeFor('ZAR'))).toBe('27821234567');
    expect(normalizePhone('+44 7700 900123')).toBe('447700900123');
    expect(normalizePhone('0044 7700 900123', '233')).toBe('447700900123');
    expect(normalizePhone('0803 123 4567', '233')).toBeNull(); // a Nigerian length in Ghana
    expect(normalizePhone('12345')).toBeNull();
    expect(normalizePhone('0123456789', '999')).toBeNull();
    expect(callingCodeFor('usd')).toBe('234');
    expect(callingCodeFor('EUR')).toBe('234');
  });
});

describe('Paystack accounts per currency', () => {
  it('knows the currencies Paystack takes', () => {
    expect(isPaystackCurrency('GHS')).toBe(true);
    expect(isPaystackCurrency('GBP')).toBe(false);
    expect(bankCountryFor('KES')).toBe('kenya');
    expect(bankCountryFor('XYZ')).toBe('nigeria');
  });

  it('the main account takes NGN; other currencies have their own', () => {
    expect(accountOf('TEST')).toBe('main');
    expect(accountOf({ mode: 'TEST', currency: 'ngn' })).toBe('main');
    expect(accountOf({ mode: 'LIVE', currency: 'GHS' })).toBe('GHS');
    expect(modeOf({ mode: 'LIVE', currency: 'GHS' })).toBe('LIVE');
  });
});

describe('SMS', () => {
  const d = { store: 'Kasa Home', item: 'Fridge', amount: '₦45,000', sequence: '2', tenure: '3', when: 'on 3 March 2027', card: '', overdue: '', link: 'https://pay.example/m/abc', days: '3 days', retry: '' };

  it('short plain texts with the pay link, money with the currency code', () => {
    const t = renderSms('customer_payment_reminder', d)!;
    expect(t).toBe('Kasa Home: payment 2/3 (NGN 45,000) for Fridge is due on 3 March 2027. Pay here: https://pay.example/m/abc');
    expect(renderSms('customer_payment_reminder', { ...d, card: 'Visa ending 4081' })).toMatch(/We will charge your card\.$/);
    expect(renderSms('customer_payment_reminder', { ...d, overdue: 'yes' })).toMatch(/is unpaid/);
    expect(renderSms('customer_payment_overdue', { ...d, amount: 'GH₵120' })).toBe('Kasa Home: GHS 120 for Fridge is 3 days overdue. Please pay now: https://pay.example/m/abc');
    expect(renderSms('customer_charge_failed', { ...d, retry: '5 March 2027' })).toMatch(/We'll retry on 5 March 2027, or pay now: https/);
    expect(renderSms('customer_charge_failed', d)).toMatch(/Pay now: https/);
    for (const t of ['customer_payment_reminder', 'customer_payment_overdue', 'customer_charge_failed'] as const) expect(renderSms(t, d)!.length).toBeLessThanOrEqual(306);
  });

  it('other messages are email only', () => {
    expect(renderSms('customer_otp', { code: '123456' })).toBeNull();
    expect(hasSms('customer_otp')).toBe(false);
    expect(hasSms('customer_charge_failed')).toBe(true);
  });
});

describe('agreement: what happens on default', () => {
  const store = { businessName: 'Kasa Home', supportEmail: null, email: 'owner@kasa.example' };
  const rules: AgreementRules = { graceDays: 14, lateFeeKobo: 0n, earlyPayoffDiscountBps: 0, releasePolicy: 'ON_FULL_PAYMENT', retryDays: [1], reminderDaysBefore: [3], termsText: null };
  const q = quote({ rules: { allowedTenures: [3], markupBpsByTenure: {}, minFirstPaymentBps: 0, minPriceKobo: 0n, maxPriceKobo: null, feePaidBy: 'MERCHANT' }, fees: { pvFeeBps: 500 }, currency: 'GHS', start: day(2027, 1, 13) }, 300000n, 3);
  const text = (r: Partial<AgreementRules>) => buildAgreement({ store, rules: { ...rules, ...r }, itemName: 'Fridge', quote: q }).text;

  it('tells buyers when the store uses a collections agency, and when charges stop', () => {
    expect(text({})).not.toMatch(/debt collection/);
    expect(text({ defaultAction: 'STOP_CHARGING' })).toMatch(/automatic payments stop/);
    expect(text({ defaultAction: 'STOP_CHARGING' })).not.toMatch(/debt collection/);
    expect(text({ defaultAction: 'COLLECTIONS' })).toMatch(/debt collection agency/);
    expect(text({ defaultAction: 'WRITE_OFF' })).not.toMatch(/automatic payments stop/);
    expect(text({})).toContain('GH₵');
  });
});
```
