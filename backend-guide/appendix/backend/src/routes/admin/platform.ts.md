# backend/src/routes/admin/platform.ts

Copy this file to `project/backend/src/routes/admin/platform.ts`. 272 lines. Generated from the real code: do not edit here.

```ts
/*
 * Platform settings in the staff console: PennyVault's fee, feature switches (for everyone and per
 * store), and merchant webhooks that are failing across all stores.
 *
 *   GET  /settings                          fee, currencies Paystack can take here, SMS provider
 *   PUT  /settings/fee  { defaultFeeBps, applyTo: 'new' | 'all' }     (finance)
 *   GET  /billing?status=                   Affiliates pricing + every store's subscription
 *   PUT  /billing/pricing  { mode: FREE | SUBSCRIPTION, prices: { NGN: kobo }, trialDays, graceDays }   (finance)
 *   POST /billing/subscriptions/:id/free-days { days }   longer trial / paid month; past due → fresh trial
 *   GET  /flags                             every switch: its global value and per-store overrides
 *   PUT  /flags/:key    { enabled }         the switch for everyone
 *   GET  /merchants/:id/flags               one store's switches (own value or the global one)
 *   PUT  /merchants/:id/flags/:key { enabled: true | false | null }   null = back to the global value
 *   GET  /webhooks?status=&merchantId=&event=&page=   deliveries to stores' servers
 *   GET  /webhooks/:id                      one delivery with the exact event sent
 *   POST /webhooks/:id/redeliver            send it again now
 */

import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { db } from '../../db';
import { config } from '../../config';
import { logger } from '../../logger';
import { audit } from '../../lib/audit';
import { badRequest, notFound } from '../../lib/errors';
import { clearFlagCache, FLAG_DEFS, flag, isFlagKey } from '../../lib/flags';
import { availableCurrencies, paystackAccounts, PAYSTACK_CURRENCIES } from '../../lib/paystack';
import { adminCan, adminCtx } from '../../middleware/admin';
import { affiliatesPricing, defaultFeeBps, MAX_FEE_BPS, MAX_GRACE_DAYS, MAX_PRICE_MINOR, MAX_TRIAL_DAYS, setAffiliatesPricing, setDefaultFeeBps } from '../../services/platform-settings';
import { adminSubscriptions, billingMode, giveFreeDays, pricingTurnedOn } from '../../services/billing';
import { upsertSubaccount } from '../../services/subaccounts';
import { deliveryView, redeliver } from '../../services/merchant-webhooks';

export const adminPlatformRouter = Router();
const r = adminPlatformRouter;

const TAKE = 50;

// ================================================================ settings

r.get('/settings', adminCan('read'), async (_req, res) => {
  const [fee, stores, onDefault] = await Promise.all([
    defaultFeeBps(),
    db.merchant.count(),
    defaultFeeBps().then((bps) => db.merchant.count({ where: { pvFeeBps: bps } })),
  ]);
  res.json({
    fee: { defaultFeeBps: fee, maxFeeBps: MAX_FEE_BPS, stores, storesOnDefault: onDefault },
    currencies: {
      paystack: PAYSTACK_CURRENCIES,
      test: availableCurrencies('TEST'),
      live: availableCurrencies('LIVE'),
      accounts: { test: paystackAccounts('TEST').map((a) => ({ account: a.account, currencies: a.currencies })), live: paystackAccounts('LIVE').map((a) => ({ account: a.account, currencies: a.currencies })) },
    },
    sms: { provider: 'Termii', configured: Boolean(config.TERMII_API_KEY), senderId: config.TERMII_SENDER_ID, enabled: await flag('sms_enabled') },
  });
});

const feeBody = z.object({
  defaultFeeBps: z.number().int().min(0, "Fee can't be negative").max(MAX_FEE_BPS, `Fee can be at most ${MAX_FEE_BPS / 100}%`),
  // new: only stores that sign up from now on; all: every store now (plans already sold keep their fee)
  applyTo: z.enum(['new', 'all']).default('new'),
});

r.put('/settings/fee', adminCan('fee'), async (req, res) => {
  const body = feeBody.parse(req.body);
  const admin = adminCtx(req);
  const before = await defaultFeeBps();
  await setDefaultFeeBps(body.defaultFeeBps, admin.id);
  let moved = 0;
  let subaccountErrors = 0;
  if (body.applyTo === 'all') {
    const stores = await db.merchant.findMany({ where: { pvFeeBps: { not: body.defaultFeeBps } } });
    for (const m of stores) {
      const updated = await db.merchant.update({ where: { id: m.id }, data: { pvFeeBps: body.defaultFeeBps } });
      moved++;
      // the subaccount's backup share follows (the real fee goes with each payment)
      for (const mode of ['TEST', 'LIVE'] as const) {
        if (!(mode === 'LIVE' ? updated.paystackSubaccountLive : updated.paystackSubaccountTest)) continue;
        await upsertSubaccount(updated, mode).catch((err: unknown) => {
          subaccountErrors++;
          logger.warn({ err, merchantId: m.id, mode }, 'subaccount share not updated');
        });
      }
    }
  }
  await audit({ actorType: 'ADMIN', actorId: admin.id, action: 'platform.fee', targetType: 'PlatformSetting', targetId: 'fee.default_bps', before: { defaultFeeBps: before }, after: { defaultFeeBps: body.defaultFeeBps, applyTo: body.applyTo, storesMoved: moved }, ip: req.ip });
  res.json({ defaultFeeBps: body.defaultFeeBps, storesMoved: moved, subaccountErrors });
});

// ================================================================ Affiliates pricing + subscriptions (A6)

r.get('/billing', adminCan('read'), async (req, res) => {
  const { status } = z.object({ status: z.enum(['trialing', 'active', 'past_due', 'cancelled']).optional() }).parse(req.query);
  const [pricing, subs] = await Promise.all([affiliatesPricing(), adminSubscriptions(status)]);
  res.json({ pricing, currencies: PAYSTACK_CURRENCIES, billingMode: billingMode().toLowerCase(), limits: { maxTrialDays: MAX_TRIAL_DAYS, maxGraceDays: MAX_GRACE_DAYS, maxPriceMinor: MAX_PRICE_MINOR }, ...subs });
});

const pricingBody = z
  .object({
    mode: z.enum(['FREE', 'SUBSCRIPTION']),
    // monthly price per currency, minor units; leave a currency out to keep it free
    prices: z.record(z.enum(PAYSTACK_CURRENCIES), z.number().int().min(100, 'At least 1.00').max(MAX_PRICE_MINOR, 'Too high')).default({}),
    trialDays: z.number().int().min(0).max(MAX_TRIAL_DAYS, `At most ${MAX_TRIAL_DAYS} days`),
    graceDays: z.number().int().min(0).max(MAX_GRACE_DAYS, `At most ${MAX_GRACE_DAYS} days`),
  })
  .refine((b) => b.mode === 'FREE' || Object.keys(b.prices).length > 0, { message: 'Set a monthly price for at least one currency', path: ['prices'] });

r.put('/billing/pricing', adminCan('fee'), async (req, res) => {
  const body = pricingBody.parse(req.body);
  const admin = adminCtx(req);
  // PennyVault's own Paystack account must take the currency, or the charge can't happen
  const takes = availableCurrencies(billingMode());
  const cannot = Object.keys(body.prices).filter((c) => !takes.includes(c));
  if (cannot.length) throw badRequest('currency_unavailable', `PennyVault's Paystack account can't take ${cannot.join(', ')} yet. Leave ${cannot.length === 1 ? 'it' : 'them'} out (free) or add the account's keys first.`, { prices: [`Not available: ${cannot.join(', ')}`] });
  const before = await affiliatesPricing();
  const next = { mode: body.mode, prices: body.prices as Record<string, number>, trialDays: body.trialDays, graceDays: body.graceDays };
  await setAffiliatesPricing(next, admin.id);
  // turned on: stores get a trial, never an instant charge; a price change just applies from the next charge
  const started = body.mode === 'SUBSCRIPTION' && before.mode !== 'SUBSCRIPTION' ? await pricingTurnedOn(next) : null;
  await audit({ actorType: 'ADMIN', actorId: admin.id, action: 'platform.affiliates_pricing', targetType: 'PlatformSetting', targetId: 'affiliates.pricing', before: { ...before }, after: { ...next, trialsStarted: started?.trials ?? 0 }, ip: req.ip });
  res.json({ pricing: next, trialsStarted: started?.trials ?? 0 });
});

r.post('/billing/subscriptions/:id/free-days', adminCan('fee'), async (req, res) => {
  const { days } = z.object({ days: z.number().int().min(1).max(365) }).parse(req.body);
  const admin = adminCtx(req);
  await giveFreeDays(String(req.params.id), days, admin.id, req.ip);
  res.json(await adminSubscriptions());
});

// ================================================================ feature switches

const flagList = async () => {
  const [rows, overrides] = await Promise.all([db.featureFlag.findMany(), db.merchantFlag.groupBy({ by: ['key', 'enabled'], _count: { _all: true } })]);
  const keys = [...new Set([...Object.keys(FLAG_DEFS), ...rows.map((x) => x.key)])].sort();
  return keys.map((key) => {
    const def = isFlagKey(key) ? FLAG_DEFS[key] : null;
    const row = rows.find((x) => x.key === key);
    return {
      key,
      enabled: row ? row.enabled : (def?.fallback ?? false),
      description: def?.description ?? row?.description ?? '',
      perStore: def?.perStore ?? false,
      storesOn: overrides.find((o) => o.key === key && o.enabled)?._count._all ?? 0,
      storesOff: overrides.find((o) => o.key === key && !o.enabled)?._count._all ?? 0,
      updatedAt: row?.updatedAt ?? null,
    };
  });
};

r.get('/flags', adminCan('read'), async (_req, res) => {
  res.json(await flagList());
});

r.put('/flags/:key', adminCan('flags'), async (req, res) => {
  const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
  const key = String(req.params.key);
  if (!isFlagKey(key) && !(await db.featureFlag.findUnique({ where: { key } }))) throw notFound('Flag');
  const admin = adminCtx(req);
  const before = await flag(key);
  const description = isFlagKey(key) ? FLAG_DEFS[key].description : undefined;
  await db.featureFlag.upsert({ where: { key }, create: { key, enabled, description }, update: { enabled } });
  clearFlagCache();
  await audit({ actorType: 'ADMIN', actorId: admin.id, action: 'flag.update', targetType: 'FeatureFlag', targetId: key, before: { enabled: before }, after: { enabled }, ip: req.ip });
  res.json((await flagList()).find((f) => f.key === key));
});

async function storeFlags(merchantId: string) {
  const own = await db.merchantFlag.findMany({ where: { merchantId } });
  const out = [];
  for (const [key, def] of Object.entries(FLAG_DEFS)) {
    if (!def.perStore) continue;
    const o = own.find((x) => x.key === key);
    out.push({ key, description: def.description, global: await flag(key), override: o ? o.enabled : null, enabled: o ? o.enabled : await flag(key) });
  }
  return out;
}

r.get('/merchants/:id/flags', adminCan('read'), async (req, res) => {
  const m = await db.merchant.findUnique({ where: { id: String(req.params.id) }, select: { id: true } });
  if (!m) throw notFound('Merchant');
  res.json(await storeFlags(m.id));
});

r.put('/merchants/:id/flags/:key', adminCan('flags'), async (req, res) => {
  const { enabled } = z.object({ enabled: z.boolean().nullable() }).parse(req.body);
  const key = String(req.params.key);
  if (!isFlagKey(key) || !FLAG_DEFS[key].perStore) throw badRequest('not_per_store', 'This switch is the same for every store.');
  const m = await db.merchant.findUnique({ where: { id: String(req.params.id) }, select: { id: true } });
  if (!m) throw notFound('Merchant');
  const admin = adminCtx(req);
  const before = await db.merchantFlag.findUnique({ where: { merchantId_key: { merchantId: m.id, key } } });
  if (enabled === null) await db.merchantFlag.deleteMany({ where: { merchantId: m.id, key } });
  else await db.merchantFlag.upsert({ where: { merchantId_key: { merchantId: m.id, key } }, create: { merchantId: m.id, key, enabled }, update: { enabled } });
  clearFlagCache();
  await audit({ actorType: 'ADMIN', actorId: admin.id, merchantId: m.id, action: 'flag.store_update', targetType: 'MerchantFlag', targetId: key, before: { override: before?.enabled ?? null }, after: { override: enabled }, ip: req.ip });
  res.json(await storeFlags(m.id));
});

// ================================================================ webhooks to stores (all stores)

const webhookQuery = z.object({
  status: z.enum(['failed', 'pending', 'delivered', 'all']).default('failed'),
  merchantId: z.string().max(40).optional(),
  event: z.string().max(60).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

r.get('/webhooks', adminCan('read'), async (req, res) => {
  const q = webhookQuery.parse(req.query);
  const where: Prisma.WebhookDeliveryWhereInput = {
    ...(q.status === 'all' ? {} : q.status === 'pending' ? { status: 'pending', attempt: { gt: 0 } } : { status: q.status }),
    ...(q.event ? { event: q.event } : {}),
    ...(q.merchantId ? { endpoint: { merchantId: q.merchantId } } : {}),
  };
  const week = new Date(Date.now() - 7 * 24 * 3_600_000);
  const [rows, total, failedWeek, retrying, byStore] = await Promise.all([
    db.webhookDelivery.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (q.page - 1) * TAKE,
      take: TAKE,
      include: { endpoint: { select: { id: true, url: true, mode: true, active: true, merchant: { select: { id: true, businessName: true } } } } },
    }),
    db.webhookDelivery.count({ where }),
    db.webhookDelivery.count({ where: { status: 'failed', createdAt: { gte: week } } }),
    db.webhookDelivery.count({ where: { status: 'pending', attempt: { gt: 0 } } }),
    db.webhookDelivery.groupBy({ by: ['endpointId'], where: { status: 'failed', createdAt: { gte: week } }, _count: { _all: true } }),
  ]);
  // stores with the most failures this week
  const endpoints = await db.webhookEndpoint.findMany({ where: { id: { in: byStore.map((b) => b.endpointId) } }, select: { id: true, url: true, merchant: { select: { id: true, businessName: true } } } });
  const worst = new Map<string, { merchantId: string; merchant: string; failed: number; urls: string[] }>();
  for (const b of byStore) {
    const ep = endpoints.find((e) => e.id === b.endpointId);
    if (!ep) continue;
    const w = worst.get(ep.merchant.id) ?? { merchantId: ep.merchant.id, merchant: ep.merchant.businessName, failed: 0, urls: [] };
    w.failed += b._count._all;
    if (!w.urls.includes(ep.url)) w.urls.push(ep.url);
    worst.set(ep.merchant.id, w);
  }
  res.json({
    stats: { failedLast7Days: failedWeek, retrying },
    stores: [...worst.values()].sort((a, b) => b.failed - a.failed).slice(0, 10),
    deliveries: rows.map((d) => ({
      ...deliveryView(d),
      endpoint: { id: d.endpoint.id, url: d.endpoint.url, mode: d.endpoint.mode.toLowerCase(), active: d.endpoint.active },
      merchant: { id: d.endpoint.merchant.id, name: d.endpoint.merchant.businessName },
    })),
    page: q.page,
    pages: Math.max(1, Math.ceil(total / TAKE)),
    total,
  });
});

r.get('/webhooks/:id', adminCan('read'), async (req, res) => {
  const d = await db.webhookDelivery.findUnique({ where: { id: String(req.params.id) }, include: { endpoint: { include: { merchant: { select: { id: true, businessName: true } } } } } });
  if (!d) throw notFound('Delivery');
  res.json({ ...deliveryView(d, true), endpoint: { id: d.endpoint.id, url: d.endpoint.url, mode: d.endpoint.mode.toLowerCase(), active: d.endpoint.active }, merchant: { id: d.endpoint.merchant.id, name: d.endpoint.merchant.businessName } });
});

r.post('/webhooks/:id/redeliver', adminCan('ops'), async (req, res) => {
  const d = await db.webhookDelivery.findUnique({ where: { id: String(req.params.id) }, include: { endpoint: true } });
  if (!d) throw notFound('Delivery');
  if (!d.endpoint.active) throw badRequest('endpoint_off', 'The store turned this endpoint off. Ask them to turn it on first.');
  const admin = adminCtx(req);
  const after = await redeliver(d);
  await audit({ actorType: 'ADMIN', actorId: admin.id, merchantId: d.endpoint.merchantId, action: 'webhook.redeliver', targetType: 'WebhookDelivery', targetId: d.id, after: { status: after.status, responseCode: after.responseCode }, ip: req.ip });
  res.json(deliveryView(after));
});
```
