# backend/src/routes/public/pay.ts

Copy this file to `project/backend/src/routes/public/pay.ts`. 94 lines. Generated from the real code: do not edit here.

```ts
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db';
import { config } from '../../config';
import { AppError, notFound } from '../../lib/errors';
import { formatDay } from '../../lib/dates';
import { rateLimit } from '../../lib/ratelimit';
import { readPayToken } from '../../lib/paylink';
import { redis } from '../../redis';
import { confirmPayment } from '../../services/payments';
import { startInstallmentPayment } from '../../services/portal';
import { chargeFor, termsOf } from '../../services/collections-rules';
import { isInstallmentUnpaid, isPlanOpen } from '../../services/plan-state';

/**
 * Pay links (the "Pay" button in reminder, overdue and failed-payment emails).
 *
 *   GET  /v1/pay/:token                    what is due on this plan, for the pay page
 *   POST /v1/pay/:token                    start paying the next unpaid installment (Paystack page)
 *   GET  /v1/pay/:token/status?reference=  after Paystack: confirm and say how it went
 *
 * The token is signed (lib/paylink.ts): it names one plan and expires. The buyer pays with any
 * card on Paystack's page; the payment is an INSTALLMENT like our automatic charge, confirmed the
 * same way (verify). It does NOT replace the saved card: the customer portal (/account) does that.
 * New emails link to the portal instead; pay links already sent keep working until they expire.
 */
export const payRouter = Router();

const refQuery = z.object({ reference: z.string().regex(/^pv_[a-z]{2}_[A-Za-z0-9]{6,40}$/) });

async function planFor(token: string) {
  const check = readPayToken(token);
  if (!check.ok) {
    if (check.reason === 'expired') throw new AppError(410, 'link_expired', 'This payment link has expired. Use the link in your latest email, or contact the store.');
    throw notFound('Payment link');
  }
  const p = await db.plan.findUnique({
    where: { id: check.planId },
    include: { merchant: true, customer: true, installments: { orderBy: { sequence: 'asc' } } },
  });
  if (!p) throw notFound('Payment link');
  return p;
}

payRouter.get('/:token', async (req, res) => {
  await rateLimit(`pay-view:${req.ip}`, 60, 60);
  const p = await planFor(req.params.token);
  const t = termsOf(p.terms);
  const unpaid = p.installments.filter((i) => isInstallmentUnpaid(i.status));
  const next = isPlanOpen(p.status) ? unpaid[0] : undefined;
  const charge = (i: (typeof unpaid)[number]) => chargeFor(t.quote, i.sequence, i.lateFeeKobo).chargeKobo;
  res.json({
    mode: p.mode,
    store: { name: p.merchant.businessName, logoUrl: p.merchant.logoUrl, contact: p.merchant.supportEmail ?? p.merchant.email },
    customer: { firstName: p.customer.firstName },
    item: p.itemName,
    currency: t.currency,
    tenure: p.tenure,
    status: p.status,
    paidCount: p.installments.filter((i) => i.status === 'PAID').length,
    remainingKobo: isPlanOpen(p.status) ? unpaid.reduce((n, i) => n + charge(i), 0n) : 0n,
    next: next
      ? { sequence: next.sequence, dueDate: formatDay(next.dueDate), status: next.status, amountKobo: charge(next), lateFeeKobo: next.lateFeeKobo }
      : null,
  });
});

payRouter.post('/:token', async (req, res) => {
  await rateLimit(`pay-start:${req.ip}`, 10, 60);
  const p = await planFor(req.params.token);
  res.json(await startInstallmentPayment(p, { via: 'pay_link', back: `${config.CHECKOUT_URL}/pay/${req.params.token}` }));
});

payRouter.get('/:token/status', async (req, res) => {
  await rateLimit(`pay-status:${req.ip}`, 120, 60);
  const { reference } = refQuery.parse(req.query);
  const p = await planFor(req.params.token);
  const txn = await db.transaction.findUnique({ where: { paystackRef: reference }, select: { planId: true, status: true } });
  if (!txn || txn.planId !== p.id) throw notFound('Payment');
  if (txn.status === 'PENDING' && (await redis.set(`confirm:${reference}`, '1', 'EX', 5, 'NX')) === 'OK') {
    try {
      await confirmPayment(p.mode, reference);
    } catch (err) {
      req.log.warn({ err, reference }, 'pay link status: confirming failed, will try again');
    }
  }
  const t = await db.transaction.findUniqueOrThrow({ where: { paystackRef: reference }, select: { status: true, failureReason: true, needsReview: true } });
  res.json({
    reference,
    status: t.needsReview ? 'REVIEW' : t.status,
    message: t.status === 'FAILED' ? `Your payment didn't go through (${t.failureReason ?? 'declined'}). No money was taken. You can try again.` : null,
  });
});
```
