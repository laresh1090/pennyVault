import { Router } from 'express';
import { z } from 'zod';
import { db, toJson } from '../../db';
import { config } from '../../config';
import { AppError, conflict, notFound } from '../../lib/errors';
import { newReference } from '../../lib/crypto';
import { formatDay } from '../../lib/dates';
import { rateLimit } from '../../lib/ratelimit';
import { paystack } from '../../lib/paystack';
import { readPayToken } from '../../lib/paylink';
import { redis } from '../../redis';
import { confirmPayment } from '../../services/payments';
import { subaccountFor } from '../../services/subaccounts';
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
 * same way (verify). It does NOT replace the saved card: that comes with the portal (M8).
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

/** A charge of the saved card still waiting on Paystack: paying now could pay twice. */
const chargeRunning = (installmentId: string) =>
  db.transaction.findFirst({
    where: { installmentId, kind: 'INSTALLMENT', status: 'PENDING', createdAt: { gt: new Date(Date.now() - 48 * 3_600_000) }, meta: { path: ['auto'], equals: true } },
    select: { id: true },
  });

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
  if (!isPlanOpen(p.status)) throw conflict('plan_closed', 'This plan is finished or cancelled: there is nothing to pay.');
  const next = p.installments.find((i) => isInstallmentUnpaid(i.status));
  if (!next) throw conflict('nothing_due', 'Every payment on this plan is already made.');
  if (await chargeRunning(next.id)) {
    throw conflict('charge_in_progress', 'We are charging your saved card for this payment right now. Check again in a few minutes.');
  }
  const subaccount = subaccountFor(p.merchant, p.mode);
  if (!subaccount) throw new AppError(409, 'store_not_ready', "This store can't take payments right now.");

  const t = termsOf(p.terms);
  const { chargeKobo, pvFeeKobo } = chargeFor(t.quote, next.sequence, next.lateFeeKobo);
  const reference = newReference('in');
  await db.transaction.create({
    data: {
      mode: p.mode,
      merchantId: p.merchantId,
      customerId: p.customerId,
      planId: p.id,
      installmentId: next.id,
      kind: 'INSTALLMENT',
      paystackRef: reference,
      amountKobo: chargeKobo,
      pvFeeKobo,
      meta: toJson({ auto: false, sequence: next.sequence, via: 'pay_link' }),
    },
  });
  const back = `${config.CHECKOUT_URL}/pay/${req.params.token}`;
  const started = await paystack.initialize(p.mode, {
    email: p.customer.email,
    amount: chargeKobo,
    currency: t.currency,
    reference,
    callback_url: back,
    cancel_url: `${back}?payment=cancelled`,
    subaccount,
    transaction_charge: pvFeeKobo,
    metadata: { planId: p.id, installmentId: next.id, kind: 'INSTALLMENT', sequence: next.sequence },
  });
  res.json({ reference, authorizationUrl: started.authorization_url, mock: config.PAYSTACK_MOCK });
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
