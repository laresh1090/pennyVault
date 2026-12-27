# backend/src/services/review-rules.ts

Copy this file to `project/backend/src/services/review-rules.ts`. 63 lines. Generated from the real code: do not edit here.

```ts
/*
 * Merchant review: which status each action moves a business to (pure, unit-tested).
 *
 *   ONBOARDING / REJECTED --submit-->  PENDING_REVIEW
 *   PENDING_REVIEW        --approve--> ACTIVE (live mode on)
 *   PENDING_REVIEW        --reject-->  REJECTED (the business fixes things and submits again)
 *   anything but SUSPENDED --suspend--> SUSPENDED (dashboard, widget, checkout and API blocked)
 *   SUSPENDED             --reactivate--> ACTIVE if it was approved before, else ONBOARDING
 */

import type { MerchantStatus } from '@prisma/client';

export type ReviewAction = 'submit' | 'approve' | 'reject' | 'suspend' | 'reactivate';

/** The new status, or null when the action isn't allowed from this status. */
export function nextMerchantStatus(status: MerchantStatus, action: ReviewAction, opts: { approvedBefore: boolean }): MerchantStatus | null {
  switch (action) {
    case 'submit':
      return status === 'ONBOARDING' || status === 'REJECTED' ? 'PENDING_REVIEW' : null;
    case 'approve':
      return status === 'PENDING_REVIEW' ? 'ACTIVE' : null;
    case 'reject':
      return status === 'PENDING_REVIEW' ? 'REJECTED' : null;
    case 'suspend':
      return status === 'SUSPENDED' ? null : 'SUSPENDED';
    case 'reactivate':
      if (status !== 'SUSPENDED') return null;
      return opts.approvedBefore ? 'ACTIVE' : 'ONBOARDING';
  }
}

/** Why an action can't happen, in words for the person who tried. */
export function reviewRefusal(status: MerchantStatus, action: ReviewAction): string {
  if (action === 'submit') {
    if (status === 'PENDING_REVIEW') return 'Your business is already waiting for review.';
    if (status === 'ACTIVE') return 'Your business is already approved.';
    return 'This business is suspended. Please contact PennyVault support.';
  }
  if (action === 'suspend') return 'This business is already suspended.';
  if (action === 'reactivate') return 'Only a suspended business can be reactivated.';
  return `This business is not waiting for review (it is ${status.toLowerCase().replace('_', ' ')}).`;
}

/** The items a business must finish before it can ask for live mode. */
export interface ChecklistItems {
  profile: boolean;
  bank: boolean;
  domain: boolean;
  testPlan: boolean;
}

export const CHECKLIST_LABELS: Record<keyof ChecklistItems, string> = {
  profile: 'Complete your business profile (industry, phone, RC number)',
  bank: 'Add your payout bank account',
  domain: 'Add your website under Settings → Integration',
  testPlan: 'Complete one test checkout',
};

/** What is still missing, as sentences (empty when ready). */
export function missingForReview(items: ChecklistItems): string[] {
  return (Object.keys(CHECKLIST_LABELS) as (keyof ChecklistItems)[]).filter((k) => !items[k]).map((k) => CHECKLIST_LABELS[k]);
}
```
