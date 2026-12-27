# backend/test/unit/billing-rules.test.ts

Copy this file to `project/backend/test/unit/billing-rules.test.ts`. 82 lines. Generated from the real code: do not edit here.

```ts
import { describe, expect, it } from 'vitest';
import { day } from '../../src/lib/dates';
import { billingStep, pausesOn, priceFor, salesPaused, TRIAL_REMINDER_DAYS, type SubState } from '../../src/services/billing-rules';

const D = (d: number) => day(2027, 1, d);
const sub = (s: Partial<SubState>): SubState => ({ status: 'TRIALING', trialEndsAt: null, currentPeriodEnd: null, pastDueSince: null, hasCard: false, ...s });

describe('billingStep: trial', () => {
  const t = (hasCard: boolean) => sub({ status: 'TRIALING', trialEndsAt: D(20), hasCard });
  it('does nothing early in the trial', () => {
    expect(billingStep(t(false), D(10), 7, false)).toEqual({ do: 'none' });
    expect(billingStep(t(true), D(19), 7, false)).toEqual({ do: 'none' });
  });
  it('reminds a store with no card in the last days', () => {
    expect(billingStep(t(false), D(20 - TRIAL_REMINDER_DAYS), 7, false)).toEqual({ do: 'remind_trial' });
    expect(billingStep(t(false), D(19), 7, false)).toEqual({ do: 'remind_trial' });
  });
  it('charges the card from the day the trial ends, once a day', () => {
    expect(billingStep(t(true), D(20), 7, false)).toEqual({ do: 'charge', from: D(20) });
    expect(billingStep(t(true), D(22), 7, false)).toEqual({ do: 'charge', from: D(20) });
    expect(billingStep(t(true), D(20), 7, true)).toEqual({ do: 'none' });
  });
  it('is past due from the trial end when there is no card', () => {
    expect(billingStep(t(false), D(21), 7, false)).toEqual({ do: 'past_due', since: D(20) });
  });
  it('ignores a trial with no end date', () => {
    expect(billingStep(sub({ status: 'TRIALING' }), D(1), 7, false)).toEqual({ do: 'none' });
  });
});

describe('billingStep: paid and past due', () => {
  it('charges a paid month when it ends, once a day', () => {
    const s = sub({ status: 'ACTIVE', currentPeriodEnd: D(15), hasCard: true });
    expect(billingStep(s, D(14), 7, false)).toEqual({ do: 'none' });
    expect(billingStep(s, D(15), 7, false)).toEqual({ do: 'charge', from: D(15) });
    expect(billingStep(s, D(15), 7, true)).toEqual({ do: 'none' });
    expect(billingStep(sub({ status: 'ACTIVE' }), D(15), 7, false)).toEqual({ do: 'none' });
  });
  it('retries the card daily in grace, from today', () => {
    const s = sub({ status: 'PAST_DUE', pastDueSince: D(10), hasCard: true });
    expect(billingStep(s, D(12), 7, false)).toEqual({ do: 'retry', from: D(12) });
    expect(billingStep(s, D(12), 7, true)).toEqual({ do: 'none' });
    expect(billingStep({ ...s, hasCard: false }, D(12), 7, false)).toEqual({ do: 'none' });
  });
  it('pauses once the grace days are over (and stops retrying)', () => {
    const s = sub({ status: 'PAST_DUE', pastDueSince: D(10), hasCard: true });
    expect(billingStep(s, D(16), 7, false)).toEqual({ do: 'retry', from: D(16) });
    expect(billingStep(s, D(17), 7, false)).toEqual({ do: 'paused' });
    expect(billingStep(s, D(30), 0, false)).toEqual({ do: 'paused' });
  });
  it('does nothing for a cancelled subscription', () => {
    expect(billingStep(sub({ status: 'CANCELLED', hasCard: true }), D(1), 7, false)).toEqual({ do: 'none' });
  });
});

describe('pausesOn / salesPaused', () => {
  const pastDue = { status: 'PAST_DUE' as const, pastDueSince: D(10) };
  it('pauses graceDays after the store fell behind', () => {
    expect(pausesOn(pastDue, 7)).toEqual(D(17));
    expect(pausesOn(pastDue, 0)).toEqual(D(10));
    expect(pausesOn({ status: 'ACTIVE', pastDueSince: null }, 7)).toBeNull();
    expect(pausesOn({ status: 'PAST_DUE', pastDueSince: null }, 7)).toBeNull();
  });
  it('holds sales back only on a subscription, past due beyond grace', () => {
    const on = { mode: 'SUBSCRIPTION' as const, graceDays: 7 };
    expect(salesPaused(on, pastDue, D(16))).toBe(false);
    expect(salesPaused(on, pastDue, D(17))).toBe(true);
    expect(salesPaused({ ...on, mode: 'FREE' }, pastDue, D(30))).toBe(false);
    expect(salesPaused(on, null, D(30))).toBe(false);
    expect(salesPaused(on, { status: 'ACTIVE', pastDueSince: null }, D(30))).toBe(false);
  });
});

describe('priceFor', () => {
  it('finds the price for a currency, any case; none means free', () => {
    const p = { prices: { NGN: 500_000, GHS: 0 } };
    expect(priceFor(p, 'ngn')).toBe(500_000n);
    expect(priceFor(p, 'GHS')).toBeNull();
    expect(priceFor(p, 'KES')).toBeNull();
  });
});
```
