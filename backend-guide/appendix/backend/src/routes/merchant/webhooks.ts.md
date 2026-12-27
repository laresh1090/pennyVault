# backend/src/routes/merchant/webhooks.ts

Copy this file to `project/backend/src/routes/merchant/webhooks.ts`. 170 lines. Generated from the real code: do not edit here.

```ts
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db';
import { config } from '../../config';
import { can, merchantCtx, scope } from '../../middleware/auth';
import { audit } from '../../lib/audit';
import { decrypt, encrypt } from '../../lib/crypto';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { rateLimit } from '../../lib/ratelimit';
import { deliveryView, endpointView, newWebhookSecret, redeliver, sendTestEvent } from '../../services/merchant-webhooks';
import { isWebhookEvent, MAX_ENDPOINTS, WEBHOOK_EVENTS, webhookUrlProblem } from '../../services/webhook-rules';

/**
 * Webhook endpoints (Settings → Webhooks), per mode like everything in the dashboard.
 *
 *   GET    /v1/merchant/webhooks                       endpoints + the event list
 *   POST   /v1/merchant/webhooks                       {url, description?, events?} → {endpoint, secret}
 *   PATCH  /v1/merchant/webhooks/:id                   {url?, description?, events?, active?}
 *   DELETE /v1/merchant/webhooks/:id                   (its delivery log goes too)
 *   GET    /v1/merchant/webhooks/:id/secret            → {secret}
 *   POST   /v1/merchant/webhooks/:id/roll-secret       → {secret} (the old one stops at once)
 *   POST   /v1/merchant/webhooks/:id/test              send a webhook.test event now → the delivery
 *   GET    /v1/merchant/webhooks/:id/deliveries?status=  the last 50
 *   GET    /v1/merchant/webhooks/deliveries/:id        one delivery with the exact event sent
 *   POST   /v1/merchant/webhooks/deliveries/:id/redeliver
 *
 * Developer role or above (OWNER, ADMIN, DEVELOPER).
 */
export const merchantWebhooksRouter = Router();
const r = merchantWebhooksRouter;

const events = z
  .array(z.string())
  .max(WEBHOOK_EVENTS.length)
  .transform((list, ctx) => {
    const bad = list.filter((e) => !isWebhookEvent(e));
    if (bad.length) ctx.addIssue({ code: 'custom', message: `Unknown event: ${bad.join(', ')}` });
    return [...new Set(list)];
  });

const fields = z.object({
  url: z.string().trim().min(1, 'Enter the address').max(500),
  description: z.string().trim().max(200).nullable(),
  // empty = every event, including ones added later
  events,
  active: z.boolean(),
});

function checkUrl(url: string, live: boolean) {
  const problem = webhookUrlProblem(url, { live, allowLocal: config.WEBHOOKS_ALLOW_PRIVATE });
  if (problem) throw badRequest('invalid_input', problem, { url: [problem] });
}

async function loadEndpoint(req: Parameters<typeof scope>[0], id: string) {
  const ep = await db.webhookEndpoint.findFirst({ where: { id, ...scope(req) } });
  if (!ep) throw notFound('Webhook endpoint');
  return ep;
}

r.get('/webhooks', can('developer'), async (req, res) => {
  const s = scope(req);
  const list = await db.webhookEndpoint.findMany({ where: s, orderBy: { createdAt: 'asc' } });
  const ids = list.map((e) => e.id);
  const [last, failing] = await Promise.all([
    Promise.all(ids.map((id) => db.webhookDelivery.findFirst({ where: { endpointId: id, attempt: { gt: 0 } }, orderBy: { updatedAt: 'desc' }, select: { status: true, updatedAt: true } }))),
    db.webhookDelivery.groupBy({ by: ['endpointId'], where: { endpointId: { in: ids }, status: 'failed', createdAt: { gt: new Date(Date.now() - 7 * 86_400_000) } }, _count: true }),
  ]);
  const failed = new Map(failing.map((f) => [f.endpointId, f._count]));
  res.json({
    endpoints: list.map((ep, i) => endpointView(ep, { lastStatus: last[i]?.status ?? null, lastAt: last[i]?.updatedAt ?? null, failing: failed.get(ep.id) ?? 0 })),
    events: WEBHOOK_EVENTS,
    max: MAX_ENDPOINTS,
  });
});

r.post('/webhooks', can('developer'), async (req, res) => {
  const { merchant, mode, user } = merchantCtx(req);
  const body = fields.pick({ url: true, description: true, events: true }).partial({ description: true, events: true }).parse(req.body);
  checkUrl(body.url, mode === 'LIVE');
  if ((await db.webhookEndpoint.count({ where: scope(req) })) >= MAX_ENDPOINTS) {
    throw conflict('too_many_endpoints', `You can add up to ${MAX_ENDPOINTS} webhook endpoints per mode.`);
  }
  const secret = newWebhookSecret();
  const ep = await db.webhookEndpoint.create({
    data: { merchantId: merchant.id, mode, url: body.url, description: body.description || null, events: body.events ?? [], secretEnc: encrypt(secret) },
  });
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'webhook.created', targetType: 'webhook_endpoint', targetId: ep.id, after: { url: ep.url, events: ep.events, mode }, ip: req.ip });
  res.status(201).json({ endpoint: endpointView(ep), secret });
});

r.patch('/webhooks/:id', can('developer'), async (req, res) => {
  const { merchant, mode, user } = merchantCtx(req);
  const ep = await loadEndpoint(req, req.params.id);
  const body = fields.partial().parse(req.body);
  if (body.url !== undefined) checkUrl(body.url, mode === 'LIVE');
  const updated = await db.webhookEndpoint.update({
    where: { id: ep.id },
    data: { ...body, ...(body.description !== undefined ? { description: body.description || null } : {}) },
  });
  if (body.active === false) {
    // nothing more goes to a turned-off endpoint
    await db.webhookDelivery.updateMany({ where: { endpointId: ep.id, status: 'pending' }, data: { status: 'failed', nextAttemptAt: null, lastError: 'The endpoint is turned off.' } });
  }
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'webhook.updated', targetType: 'webhook_endpoint', targetId: ep.id, before: { url: ep.url, events: ep.events, active: ep.active }, after: body, ip: req.ip });
  res.json({ endpoint: endpointView(updated) });
});

r.delete('/webhooks/:id', can('developer'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const ep = await loadEndpoint(req, req.params.id);
  await db.webhookEndpoint.delete({ where: { id: ep.id } });
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'webhook.deleted', targetType: 'webhook_endpoint', targetId: ep.id, before: { url: ep.url }, ip: req.ip });
  res.json({ ok: true });
});

r.get('/webhooks/:id/secret', can('developer'), async (req, res) => {
  const ep = await loadEndpoint(req, req.params.id);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ secret: decrypt(ep.secretEnc) });
});

r.post('/webhooks/:id/roll-secret', can('developer'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const ep = await loadEndpoint(req, req.params.id);
  const secret = newWebhookSecret();
  await db.webhookEndpoint.update({ where: { id: ep.id }, data: { secretEnc: encrypt(secret) } });
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'webhook.secret_rolled', targetType: 'webhook_endpoint', targetId: ep.id, ip: req.ip });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ secret });
});

r.post('/webhooks/:id/test', can('developer'), async (req, res) => {
  const { merchant } = merchantCtx(req);
  await rateLimit(`webhook-test:${merchant.id}`, 10, 60);
  const ep = await loadEndpoint(req, req.params.id);
  res.json({ delivery: deliveryView(await sendTestEvent(ep), true) });
});

const DELIVERY_STATUS = z.enum(['all', 'pending', 'delivered', 'failed']).default('all');

r.get('/webhooks/:id/deliveries', can('developer'), async (req, res) => {
  const ep = await loadEndpoint(req, req.params.id);
  const status = DELIVERY_STATUS.parse(req.query.status ?? 'all');
  const rows = await db.webhookDelivery.findMany({
    where: { endpointId: ep.id, ...(status === 'all' ? {} : { status }) },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json({ deliveries: rows.map((d) => deliveryView(d)) });
});

async function loadDelivery(req: Parameters<typeof scope>[0], id: string) {
  const d = await db.webhookDelivery.findFirst({ where: { id, endpoint: scope(req) } });
  if (!d) throw notFound('Delivery');
  return d;
}

r.get('/webhooks/deliveries/:id', can('developer'), async (req, res) => {
  res.json({ delivery: deliveryView(await loadDelivery(req, req.params.id), true) });
});

r.post('/webhooks/deliveries/:id/redeliver', can('developer'), async (req, res) => {
  const { merchant } = merchantCtx(req);
  await rateLimit(`webhook-test:${merchant.id}`, 10, 60);
  // Sent now, whatever its state. If a retry happens to be going out at the same moment the
  // merchant may get it twice, with the same event id, which they ignore the second time.
  const d = await loadDelivery(req, req.params.id);
  res.json({ delivery: deliveryView(await redeliver(d), true) });
});
```
