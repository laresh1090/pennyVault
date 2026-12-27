# backend/test/unit/review-rules.test.ts

Copy this file to `project/backend/test/unit/review-rules.test.ts`. 75 lines. Generated from the real code: do not edit here.

```ts
import { describe, expect, it } from 'vitest';
import type { MerchantStatus } from '@prisma/client';
import { missingForReview, nextMerchantStatus, reviewRefusal, type ReviewAction } from '../../src/services/review-rules';
import { compareSuccess, isAbandoned, ABANDON_AFTER_MS } from '../../src/services/reconcile-rules';
import { frameAncestors } from '../../src/lib/validate';

const ALL: MerchantStatus[] = ['ONBOARDING', 'PENDING_REVIEW', 'ACTIVE', 'SUSPENDED', 'REJECTED'];

describe('merchant review moves', () => {
  const table: Record<ReviewAction, Partial<Record<MerchantStatus, MerchantStatus>>> = {
    submit: { ONBOARDING: 'PENDING_REVIEW', REJECTED: 'PENDING_REVIEW' },
    approve: { PENDING_REVIEW: 'ACTIVE' },
    reject: { PENDING_REVIEW: 'REJECTED' },
    suspend: { ONBOARDING: 'SUSPENDED', PENDING_REVIEW: 'SUSPENDED', ACTIVE: 'SUSPENDED', REJECTED: 'SUSPENDED' },
    reactivate: { SUSPENDED: 'ONBOARDING' },
  };

  for (const [action, allowed] of Object.entries(table) as [ReviewAction, Partial<Record<MerchantStatus, MerchantStatus>>][]) {
    it(`${action}: only from the right statuses`, () => {
      for (const from of ALL) expect(nextMerchantStatus(from, action, { approvedBefore: false })).toBe(allowed[from] ?? null);
    });
  }

  it('reactivating a business that was approved before makes it active again', () => {
    expect(nextMerchantStatus('SUSPENDED', 'reactivate', { approvedBefore: true })).toBe('ACTIVE');
  });

  it('explains every refusal', () => {
    expect(reviewRefusal('PENDING_REVIEW', 'submit')).toMatch(/already waiting/);
    expect(reviewRefusal('ACTIVE', 'submit')).toMatch(/already approved/);
    expect(reviewRefusal('SUSPENDED', 'submit')).toMatch(/suspended/);
    expect(reviewRefusal('SUSPENDED', 'suspend')).toMatch(/already suspended/);
    expect(reviewRefusal('ACTIVE', 'reactivate')).toMatch(/Only a suspended/);
    expect(reviewRefusal('ACTIVE', 'approve')).toMatch(/it is active/);
    expect(reviewRefusal('ONBOARDING', 'reject')).toMatch(/onboarding/);
  });

  it('lists what is missing before review', () => {
    expect(missingForReview({ profile: true, bank: true, domain: true, testPlan: true })).toEqual([]);
    const missing = missingForReview({ profile: false, bank: true, domain: false, testPlan: true });
    expect(missing).toHaveLength(2);
    expect(missing[0]).toMatch(/profile/);
    expect(missing[1]).toMatch(/website/);
  });
});

describe('reconciliation checks', () => {
  it('a matching payment has no problems', () => {
    expect(compareSuccess({ amountKobo: 500000n, currency: 'NGN' }, { status: 'success', amount: 500000, currency: 'ngn' })).toEqual([]);
  });

  it('finds status, amount and currency differences', () => {
    const p = compareSuccess({ amountKobo: 500000n, currency: 'NGN' }, { status: 'reversed', amount: 400000, currency: 'GHS' });
    expect(p.map((x) => x.kind)).toEqual(['not_paid_at_paystack', 'amount_mismatch', 'currency_mismatch']);
  });

  it('a pending payment is abandoned after a day', () => {
    const now = new Date('2026-12-15T10:00:00Z');
    expect(isAbandoned(new Date(now.getTime() - ABANDON_AFTER_MS), now)).toBe(true);
    expect(isAbandoned(new Date(now.getTime() - ABANDON_AFTER_MS + 1), now)).toBe(false);
  });
});

describe('checkout framing', () => {
  it('allows the store websites and the starting page, once each', () => {
    expect(frameAncestors(['https://shop.com', 'www.shop.com'], 'https://shop.com/item/1', 'LIVE')).toEqual(['https://shop.com', 'https://www.shop.com']);
  });

  it('drops local addresses in live mode, and anything that is not a website', () => {
    expect(frameAncestors(['http://localhost:5500'], 'myapp://done', 'TEST')).toEqual(['http://localhost:5500']);
    expect(frameAncestors(['http://localhost:5500', 'https://shop.com'], null, 'LIVE')).toEqual(['https://shop.com']);
    expect(frameAncestors(['not a site'], 'javascript:alert(1)', 'TEST')).toEqual([]);
  });
});
```
