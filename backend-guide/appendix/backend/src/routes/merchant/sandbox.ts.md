# backend/src/routes/merchant/sandbox.ts

Copy this file to `project/backend/src/routes/merchant/sandbox.ts`. 97 lines. Generated from the real code: do not edit here.

```ts
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db';
import { config } from '../../config';
import { can, merchantCtx, scope } from '../../middleware/auth';
import { AppError, badRequest } from '../../lib/errors';
import { rateLimit } from '../../lib/ratelimit';
import { minorUnits } from '../../lib/validate';
import { resolveForDashboard } from '../../services/widget-resolve';
import { recentActivity } from '../../services/merchant-data';
import { simulate, SIM_ACTIONS } from '../../services/sandbox-sim';

/**
 * The dashboard's Sandbox page (TEST mode only).
 *
 *   POST /v1/merchant/sandbox/checkout   { productId } or { name, priceKobo } → a test checkout to open
 *   GET  /v1/merchant/sandbox/events     what happened in test mode: payments, plans, emails
 *   POST /v1/merchant/sandbox/simulate   { planId, action } move a test plan through time (sandbox-sim.ts)
 */
export const merchantSandboxRouter = Router();
const r = merchantSandboxRouter;

const SESSION_MINUTES = 30;

const checkoutBody = z.union([
  z.object({ productId: z.string().trim().min(1).max(64) }),
  z.object({ name: z.string().trim().min(2, 'Enter the item name').max(160), priceKobo: minorUnits.refine((v) => v > 0n, 'Enter a price') }),
]);

r.post('/sandbox/checkout', can('read'), async (req, res) => {
  const { merchant, mode } = merchantCtx(req);
  if (mode !== 'TEST') throw badRequest('test_only', 'Test checkouts only work in test mode.');
  await rateLimit(`sandbox-checkout:${merchant.id}`, 30, 60);
  const body = checkoutBody.parse(req.body);
  const rules = await db.planRules.findUnique({ where: { merchantId: merchant.id } });
  if (!rules) throw badRequest('not_enabled', 'Set up your installment rules first.');

  const found = await resolveForDashboard({ merchant, rules, mode }, body);
  if (!found.ok) throw new AppError(422, found.reason, found.message);
  const back = `${config.MERCHANT_APP_URL}/dashboard/sandbox`;
  const session = await db.checkoutSession.create({
    data: {
      merchantId: merchant.id,
      mode,
      source: found.item.source,
      productId: found.item.productId,
      itemName: found.item.variantName ? `${found.item.name} (${found.item.variantName})` : found.item.name,
      itemImageUrl: found.item.imageUrl,
      priceKobo: found.item.priceKobo,
      currency: found.item.currency,
      priceFromPage: false,
      pageUrl: back, // the checkout's "back to the store" button returns here
      expiresAt: new Date(Date.now() + SESSION_MINUTES * 60_000),
    },
  });
  res.status(201).json({ sessionId: session.id, checkoutUrl: `${config.CHECKOUT_URL}/checkout/${session.id}`, expiresAt: session.expiresAt });
});

const simBody = z.object({ planId: z.string().trim().min(1).max(64), action: z.enum(SIM_ACTIONS) });

r.post('/sandbox/simulate', can('plans_write'), async (req, res) => {
  const { merchant } = merchantCtx(req);
  await rateLimit(`sandbox-simulate:${merchant.id}`, 30, 60);
  const body = simBody.parse(req.body);
  res.json(await simulate(scope(req), body.planId, body.action));
});

r.get('/sandbox/events', can('read'), async (req, res) => {
  const s = { ...scope(req), mode: 'TEST' as const };
  const currency = merchantCtx(req).merchant.currency;
  const plans = await db.plan.findMany({ where: { merchantId: s.merchantId, mode: 'TEST' }, orderBy: { createdAt: 'desc' }, take: 200, select: { id: true } });
  const [activity, emails] = await Promise.all([
    recentActivity(s, currency, { take: 50 }),
    db.notification.findMany({
      where: { mode: 'TEST', planId: { in: plans.map((p) => p.id) } },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { id: true, template: true, to: true, status: true, error: true, createdAt: true, sentAt: true, planId: true },
    }),
  ]);
  const events = [
    ...activity,
    ...emails.map((e) => ({
      id: e.id,
      type: `email.${e.status}`,
      ok: e.status !== 'failed',
      title: e.status === 'failed' ? 'Email failed' : e.status === 'sent' ? 'Email sent' : 'Email queued',
      text: `${e.template.replace(/_/g, ' ')} to ${e.to}${e.error ? `: ${e.error}` : ''}`,
      at: e.sentAt ?? e.createdAt,
      planId: e.planId,
    })),
  ]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, 60);
  res.json({ events });
});
```
