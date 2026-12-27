# backend/src/routes/public/sandbox.ts

Copy this file to `project/backend/src/routes/public/sandbox.ts`. 71 lines. Generated from the real code: do not edit here.

```ts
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
import { billingMode } from '../../services/billing';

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

  // PennyVault's own billing of a store (Affiliates subscription): paid to PennyVault, no subaccount
  if (req.params.reference.startsWith('pvsub_')) {
    const inv = await db.subscriptionInvoice.findUnique({ where: { reference: req.params.reference }, include: { subscription: { include: { merchant: true } } } });
    if (!inv) throw notFound('Payment');
    if (inv.status !== 'PENDING') throw conflict('not_pending', 'This payment is already finished.');
    const verified = await mockPayment({ reference: inv.reference, outcome, amount: inv.amountKobo, currency: inv.currency, email: inv.subscription.billingEmail ?? inv.subscription.merchant.email, pvFee: 0n, subaccount: null });
    const mode = billingMode();
    const raw = Buffer.from(JSON.stringify({ event: outcome === 'success' ? 'charge.success' : 'charge.failed', data: verified }));
    await receivePaystackWebhook(mode, raw, signWebhook(mode, raw));
    res.json({ ok: true, outcome });
    return;
  }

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
```
