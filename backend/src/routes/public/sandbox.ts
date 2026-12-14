import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db';
import { config } from '../../config';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { rateLimit } from '../../lib/ratelimit';
import { mockPayment, signWebhook } from '../../lib/paystack';
import { subaccountFor } from '../../services/subaccounts';
import { receivePaystackWebhook } from '../../services/paystack-events';
import { termsOf } from '../../services/collections-rules';

/**
 * Development only (PAYSTACK_MOCK=true; the route doesn't exist otherwise).
 *
 *   POST /v1/sandbox/mock-pay/:reference   { outcome: "success" | "failed" }
 *
 * Called by the mock pay page. It does what Paystack would do: records the payment (so verify
 * answers the same), and for a success sends a SIGNED charge.success webhook through the real
 * webhook code, so the whole path (signature, dedupe, queue, verify, plan) runs locally.
 */
export const sandboxRouter = Router();

sandboxRouter.post('/mock-pay/:reference', async (req, res) => {
  if (!config.PAYSTACK_MOCK) throw notFound('Endpoint');
  await rateLimit(`mock-pay:${req.ip}`, 30, 60);
  const { outcome } = z.object({ outcome: z.enum(['success', 'failed']) }).parse(req.body);

  const txn = await db.transaction.findUnique({
    where: { paystackRef: req.params.reference },
    include: { customer: true, merchant: true, plan: { select: { terms: true } } },
  });
  if (!txn) throw notFound('Payment');
  if (txn.status !== 'PENDING') throw conflict('not_pending', 'This payment is already finished.');
  // a first payment belongs to a checkout; a monthly one, a payoff or a card check to a plan
  const session = txn.checkoutId ? await db.checkoutSession.findUnique({ where: { id: txn.checkoutId } }) : null;
  const metaCurrency = (txn.meta as { currency?: string } | null)?.currency;
  const currency = session?.currency ?? (txn.plan ? termsOf(txn.plan.terms).currency : (metaCurrency ?? null));
  if (!currency) throw badRequest('no_checkout', 'This payment has no checkout or plan.');

  const verified = await mockPayment({
    reference: txn.paystackRef,
    outcome,
    amount: txn.amountKobo,
    currency,
    email: txn.customer.email,
    pvFee: txn.pvFeeKobo,
    // a card check is paid to PennyVault itself, not to the store
    subaccount: txn.kind === 'CARD_CHECK' ? null : subaccountFor(txn.merchant, txn.mode),
  });

  if (outcome === 'success') {
    const raw = Buffer.from(JSON.stringify({ event: 'charge.success', data: verified }));
    await receivePaystackWebhook(txn.mode, raw, signWebhook(txn.mode, raw));
  }
  res.json({ ok: true, outcome });
});
