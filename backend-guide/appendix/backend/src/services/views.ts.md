# backend/src/services/views.ts

Copy this file to `project/backend/src/services/views.ts`. 82 lines. Generated from the real code: do not edit here.

```ts
import type { Merchant, MerchantUser } from '@prisma/client';
import { db } from '../db';

// We never send raw database rows to the browser. These functions pick the safe fields.

export function publicUser(u: MerchantUser) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    emailVerified: u.emailVerified,
    twoFactorEnabled: Boolean(u.totpSecretEnc),
    active: u.active,
    invitePending: !u.passwordHash,
    lastLoginAt: u.lastLoginAt,
  };
}

/** Bank details are only needed when money moves (Installments, Affiliates), not for Harjota alone. */
export function needsPayoutAccount(m: Merchant): boolean {
  return m.enabledProducts.some((p) => p !== 'harjota');
}

/** Products in the order the onboarding wizard sets them up. */
export const PRODUCT_ORDER = ['installments', 'affiliates', 'harjota'] as const;

/** What's left of the sign-up wizard: payout account first, then one setup step per product. */
export function onboardingStatus(m: Merchant) {
  const needsBank = needsPayoutAccount(m);
  const bankDone = Boolean(m.paystackSubaccountTest);
  const pendingSetup = PRODUCT_ORDER.filter((p) => m.enabledProducts.includes(p) && !m.setupDone.includes(p));
  return { needsBank, bankDone, setupDone: m.setupDone, pendingSetup, complete: (!needsBank || bankDone) && pendingSetup.length === 0 };
}

export function publicMerchant(m: Merchant) {
  return {
    id: m.id,
    businessName: m.businessName,
    slug: m.slug,
    industry: m.industry,
    country: m.country,
    currency: m.currency,
    email: m.email,
    phone: m.phone,
    rcNumber: m.rcNumber,
    logoUrl: m.logoUrl,
    supportEmail: m.supportEmail,
    status: m.status,
    liveEnabled: m.liveEnabled,
    reviewNote: m.reviewNote,
    pvFeeBps: m.pvFeeBps,
    allowedDomains: m.allowedDomains,
    enabledProducts: m.enabledProducts,
    bank: m.settlementAccountNo
      ? {
          bankCode: m.settlementBankCode,
          bankName: m.settlementBankName,
          accountName: m.settlementAccountName,
          accountNumberLast4: m.settlementAccountNo.slice(-4),
        }
      : null,
    // Where the sign-up wizard should resume, so the frontend can route after login.
    onboarding: onboardingStatus(m),
    createdAt: m.createdAt,
  };
}

/** The "Get started" checklist on the dashboard, and the rules for "Submit for review". */
export async function merchantChecklist(m: Merchant) {
  const testPlans = await db.plan.count({ where: { merchantId: m.id, mode: 'TEST' } });
  const items = {
    profile: Boolean(m.industry && m.phone && m.rcNumber),
    bank: Boolean(m.paystackSubaccountTest),
    domain: m.allowedDomains.length > 0,
    testPlan: testPlans > 0,
    submitted: m.status === 'PENDING_REVIEW' || m.status === 'ACTIVE',
    live: m.liveEnabled,
  };
  return { ...items, readyToSubmit: items.profile && items.bank && items.domain && items.testPlan };
}
```
