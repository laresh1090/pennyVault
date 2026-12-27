# backend/src/services/api-views.ts

Copy this file to `project/backend/src/services/api-views.ts`. 89 lines. Generated from the real code: do not edit here.

```ts
/*
 * What developers see: the plan and payment objects of the merchant server API (/v1/plans) and of
 * the webhook events we send to merchants. One shape for both, so a plan in a webhook is the same
 * as GET /v1/plans/:id returns.
 *
 * Money is a string of minor units (kobo), like everywhere in the API. Statuses are the same
 * words as in the dashboard (ACTIVE, OVERDUE, PAID...). These objects are part of the public
 * contract: add fields, never rename or remove one.
 */

import type { Prisma, Transaction } from '@prisma/client';
import { formatDay } from '../lib/dates';
import { termsOf } from './collections-rules';
import { isInstallmentUnpaid } from './plan-state';
import { offlineMethodOf } from './offline-rules';

export const apiPlanInclude = {
  customer: true,
  installments: { orderBy: { sequence: 'asc' } },
} satisfies Prisma.PlanInclude;

export type ApiPlanRow = Prisma.PlanGetPayload<{ include: typeof apiPlanInclude }>;

const day = (d: Date | null) => (d ? formatDay(d) : null);

export function apiPlan(p: ApiPlanRow) {
  const t = termsOf(p.terms);
  return {
    id: p.id,
    object: 'plan' as const,
    mode: p.mode === 'LIVE' ? ('live' as const) : ('test' as const),
    status: p.status,
    merchantRef: p.merchantRef,
    sessionId: p.checkoutId,
    item: { name: p.itemName, productId: p.productId, priceKobo: p.priceKobo, priceFromPage: p.priceFromPage },
    currency: t.currency,
    tenure: p.tenure,
    /** item price + the store's markup: what the store gets over the plan, before fees */
    totalKobo: p.totalKobo,
    amountPaidKobo: p.amountPaidKobo,
    /** unpaid installments, late fees included */
    remainingKobo: p.installments.filter((i) => isInstallmentUnpaid(i.status)).reduce((n, i) => n + i.amountKobo + i.lateFeeKobo, 0n),
    paidCount: p.installments.filter((i) => i.status === 'PAID').length,
    nextDueDate: day(p.nextDueDate),
    autopay: p.autopay,
    release: { policy: p.releasePolicy, status: p.releaseStatus },
    customer: { id: p.customer.id, firstName: p.customer.firstName, lastName: p.customer.lastName, email: p.customer.email, phone: p.customer.phone },
    installments: p.installments.map((i) => ({
      sequence: i.sequence,
      dueDate: formatDay(i.dueDate),
      amountKobo: i.amountKobo,
      lateFeeKobo: i.lateFeeKobo,
      status: i.status,
      paidAt: i.paidAt,
    })),
    createdAt: p.createdAt,
    completedAt: p.completedAt,
    cancelledAt: p.cancelledAt,
    /** no automatic charges (the store, or its setting for defaulted plans, stopped them) */
    chargesStopped: p.chargesStopped,
    /** when a defaulted plan was sent to the store's collections partner */
    collectionsAt: p.collectionsAt,
    /** WRITTEN_OFF plans: when, and what was still unpaid */
    writtenOffAt: p.writtenOffAt,
    writtenOffKobo: p.writtenOffKobo,
  };
}

export type ApiPlan = ReturnType<typeof apiPlan>;

/** A payment on a plan, as webhook events carry it. */
export function apiPayment(x: Pick<Transaction, 'paystackRef' | 'kind' | 'status' | 'amountKobo' | 'paidAt' | 'failureReason' | 'createdAt' | 'manual' | 'channel'>, sequence: number | null, currency: string) {
  return {
    reference: x.paystackRef,
    object: 'payment' as const,
    kind: x.kind,
    // true: the store recorded it by hand (the buyer paid them directly); offlineMethod says how
    offline: x.manual,
    offlineMethod: offlineMethodOf(x.channel),
    status: x.status,
    amountKobo: x.amountKobo,
    currency,
    sequence,
    paidAt: x.paidAt,
    failureReason: x.status === 'FAILED' ? x.failureReason : null,
    createdAt: x.createdAt,
  };
}
```
