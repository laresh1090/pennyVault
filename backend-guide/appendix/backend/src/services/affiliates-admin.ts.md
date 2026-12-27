# backend/src/services/affiliates-admin.ts

Copy this file to `project/backend/src/services/affiliates-admin.ts`. 72 lines. Generated from the real code: do not edit here.

```ts
import type { Merchant, Mode } from '@prisma/client';
import { db } from '../db';
import { commissionText, uplineText } from './affiliates';
import { adminStoreSubscription, PRODUCT } from './billing';

/*
 * What the staff console shows about one store's Affiliates (A7): the program in words, its
 * people, and per mode the clicks, sales, commission and payouts. Read only; the store changes
 * its own program. Money is minor units of the store's currency, as strings.
 */

const DAY_MS = 86_400_000;
const PEOPLE = ['ACTIVE', 'PENDING', 'PAUSED', 'REMOVED', 'REJECTED'] as const;
const COMMISSION = ['HELD', 'AVAILABLE', 'IN_PAYOUT', 'PAID', 'CANCELLED'] as const;

async function modeNumbers(merchantId: string, mode: Mode, since: Date) {
  const [clicks, clicks30, sales, sales30, waiting, commission, payouts, paystack] = await Promise.all([
    db.affiliateClick.count({ where: { merchantId, mode } }),
    db.affiliateClick.count({ where: { merchantId, mode, createdAt: { gte: since } } }),
    db.referral.aggregate({ where: { merchantId, mode, status: 'APPROVED' }, _count: { _all: true }, _sum: { amountKobo: true, refundedKobo: true } }),
    db.referral.aggregate({ where: { merchantId, mode, status: 'APPROVED', occurredAt: { gte: since } }, _count: { _all: true }, _sum: { amountKobo: true, refundedKobo: true } }),
    db.referral.count({ where: { merchantId, mode, status: 'PENDING_REVIEW' } }),
    db.commission.groupBy({ by: ['status'], where: { merchantId, mode }, _sum: { amountKobo: true } }),
    db.affiliatePayout.aggregate({ where: { merchantId, mode, status: { in: ['PAID', 'PARTLY_PAID'] } }, _count: { _all: true }, _max: { paidAt: true } }),
    db.merchantPaystackLink.findUnique({ where: { merchantId_mode: { merchantId, mode } }, select: { last4: true, checkedAt: true } }),
  ]);
  // what partners were actually paid: commission lines marked PAID (a part-paid payout counts only its paid lines)
  const owed = (s: (typeof COMMISSION)[number]) => (commission.find((c) => c.status === s)?._sum.amountKobo ?? 0n).toString();
  const net = (a: typeof sales) => ((a._sum.amountKobo ?? 0n) - (a._sum.refundedKobo ?? 0n)).toString();
  return {
    clicks: { total: clicks, last30Days: clicks30 },
    sales: { count: sales._count._all, amountKobo: net(sales), last30Days: { count: sales30._count._all, amountKobo: net(sales30) }, waitingReview: waiting },
    commission: { heldKobo: owed('HELD'), availableKobo: owed('AVAILABLE'), inPayoutKobo: owed('IN_PAYOUT'), paidKobo: owed('PAID') },
    payouts: { paid: payouts._count._all, lastPaidAt: payouts._max.paidAt },
    paystack: paystack ? { last4: paystack.last4, checkedAt: paystack.checkedAt } : null,
  };
}

export async function storeAffiliates(m: Merchant) {
  const since = new Date(Date.now() - 30 * DAY_MS);
  const [program, people, test, live, subscription] = await Promise.all([
    db.affiliateProgram.findUnique({ where: { merchantId: m.id } }),
    db.affiliate.groupBy({ by: ['status'], where: { merchantId: m.id }, _count: { _all: true } }),
    modeNumbers(m.id, 'TEST', since),
    modeNumbers(m.id, 'LIVE', since),
    adminStoreSubscription(m.id),
  ]);
  return {
    enabled: m.enabledProducts.includes(PRODUCT),
    setUp: m.setupDone.includes(PRODUCT),
    program: program
      ? {
          name: program.programName,
          structure: program.structure,
          levels: program.levels,
          commission: commissionText(program, m.currency),
          upline: uplineText(program, m.currency),
          approval: program.approval,
          payoutSchedule: program.payoutSchedule,
          holdDays: program.holdDays,
          taxBps: program.taxBps,
          cookieDays: program.cookieDays,
          paused: program.paused,
        }
      : null,
    people: Object.fromEntries(PEOPLE.map((s) => [s.toLowerCase(), people.find((p) => p.status === s)?._count._all ?? 0])),
    test,
    live,
    subscription,
  };
}
```
