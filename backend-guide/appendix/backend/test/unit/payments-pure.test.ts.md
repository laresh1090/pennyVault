# backend/test/unit/payments-pure.test.ts

Copy this file to `project/backend/test/unit/payments-pure.test.ts`. 84 lines. Generated from the real code: do not edit here.

```ts
import { describe, expect, it } from 'vitest';
import { ledgerLines, paymentProblems, splitOf, withoutSecrets } from '../../src/services/payments';
import { signWebhook, validWebhookSignature, type Verified } from '../../src/lib/paystack';

const verified = (over: Partial<Verified> = {}): Verified => ({
  id: 1,
  status: 'success',
  reference: 'pv_fi_x',
  amount: 14_300_000,
  currency: 'NGN',
  channel: 'card',
  fees: 200_000,
  fees_split: { paystack: 200_000, integration: 214_500, subaccount: 13_885_500 },
  paid_at: '2026-12-14T10:00:00.000Z',
  gateway_response: 'Approved',
  subaccount: { subaccount_code: 'ACCT_a' },
  ...over,
});

describe('splitOf', () => {
  it('takes the fees from Paystack and gives the store the rest', () => {
    expect(splitOf(verified(), 1n)).toEqual({ amountKobo: 14_300_000n, paystackFeeKobo: 200_000n, pvFeeKobo: 214_500n, merchantNetKobo: 13_885_500n });
  });
  it('falls back to the fee we asked for when Paystack gives no split', () => {
    expect(splitOf(verified({ fees_split: null }), 214_500n).pvFeeKobo).toBe(214_500n);
    expect(splitOf(verified({ fees: null, fees_split: null }), 0n)).toMatchObject({ paystackFeeKobo: 0n, merchantNetKobo: 14_300_000n });
  });
});

describe('ledgerLines', () => {
  it('always adds up to zero', () => {
    for (const [amount, fee, pv] of [[14_300_000n, 200_000n, 214_500n], [10_000n, 150n, 0n], [1n, 0n, 0n]]) {
      const lines = ledgerLines({ amountKobo: amount, paystackFeeKobo: fee, pvFeeKobo: pv, merchantNetKobo: amount - fee - pv });
      expect(lines.reduce((a, l) => a + l.amountKobo, 0n)).toBe(0n);
      expect(lines[0]).toEqual({ account: 'CUSTOMER_PAYMENT', amountKobo: amount });
    }
  });
  it('leaves out lines of zero', () => {
    expect(ledgerLines({ amountKobo: 10_000n, paystackFeeKobo: 150n, pvFeeKobo: 0n, merchantNetKobo: 9_850n }).map((l) => l.account)).toEqual([
      'CUSTOMER_PAYMENT',
      'PAYSTACK_FEE',
      'MERCHANT_SETTLEMENT',
    ]);
  });
});

describe('withoutSecrets', () => {
  it('removes the reusable card code and keeps the rest', () => {
    const v = verified({ authorization: { authorization_code: 'AUTH_secret', last4: '4081', exp_month: '12', exp_year: '2030', channel: 'card', reusable: true, signature: 'SIG' } });
    const clean = withoutSecrets(v);
    expect(JSON.stringify(clean)).not.toContain('AUTH_secret');
    expect(clean.authorization).toMatchObject({ last4: '4081', signature: 'SIG' });
    expect(v.authorization?.authorization_code).toBe('AUTH_secret'); // the original is untouched
    expect(withoutSecrets({ a: 1 })).toEqual({ a: 1 });
  });
});

describe('paymentProblems', () => {
  const expected = { amountKobo: 14_300_000n, currency: 'NGN', subaccount: 'ACCT_a' };
  it('accepts a payment that matches', () => {
    expect(paymentProblems(verified(), expected)).toEqual([]);
    expect(paymentProblems(verified({ subaccount: null }), expected)).toEqual([]);
  });
  it('names every mismatch', () => {
    const p = paymentProblems(verified({ amount: 1, currency: 'USD', subaccount: { subaccount_code: 'ACCT_b' } }), expected);
    expect(p.join(' ')).toMatch(/amount.*currency.*subaccount/);
  });
  it('refuses fees bigger than the payment', () => {
    expect(paymentProblems(verified({ fees: 20_000_000, fees_split: null }), expected).join()).toContain('fees');
  });
});

describe('webhook signatures', () => {
  const body = Buffer.from('{"event":"charge.success","data":{"id":1}}');
  it('accepts only the exact body, signed with the same mode', () => {
    const sig = signWebhook('TEST', body);
    expect(sig).toMatch(/^[a-f0-9]{128}$/);
    expect(validWebhookSignature('TEST', body, sig)).toBe(true);
    expect(validWebhookSignature('TEST', Buffer.from(body.toString().replace('1', '2')), sig)).toBe(false);
    expect(validWebhookSignature('TEST', body, sig.slice(0, -1))).toBe(false);
    expect(validWebhookSignature('TEST', body, '')).toBe(false);
  });
});
```
