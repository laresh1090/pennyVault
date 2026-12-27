# backend/src/routes/api/server.ts

Copy this file to `project/backend/src/routes/api/server.ts`. 293 lines. Generated from the real code: do not edit here.

```ts
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { ApiKey, Merchant, PlanRules, Prisma } from '@prisma/client';
import { db } from '../../db';
import { config } from '../../config';
import { sha256 } from '../../lib/crypto';
import { AppError, badRequest, notFound } from '../../lib/errors';
import { rateLimit } from '../../lib/ratelimit';
import { apiPlan, apiPlanInclude } from '../../services/api-views';
import { releaseItem } from '../../services/plan-actions';
import { recordOfflinePayment, voidOfflinePayment } from '../../services/offline-payments';
import { OFFLINE_METHODS } from '../../services/offline-rules';
import { resumeCharges, sendToCollections, stopCharges, writeOffPlan } from '../../services/plan-defaults';
import { parseDay } from '../../lib/dates';
import { callingCodeFor, emailSchema, nameSchema, normalizePhone } from '../../lib/validate';
import { resolveForDashboard } from '../../services/widget-resolve';
import { publicQuote } from '../public/widget';

/**
 * The merchant server API: called from the store's own server with its SECRET key.
 *
 *   POST /v1/sessions                    create a checkout with a price the store's server sets
 *   GET  /v1/sessions/:id                its status (and the plan, once paid)
 *   GET  /v1/plans?merchantRef=&status=&limit=&startingAfter=
 *   GET  /v1/plans/:id
 *   POST /v1/plans/:id/release           the store handed the item over
 *   POST /v1/plans/:id/offline-payments  the buyer paid the store directly (cash, transfer, POS)
 *   POST /v1/plans/:id/offline-payments/:reference/void   undo one recorded by mistake
 *   POST /v1/plans/:id/charges/stop | /charges/resume      automatic charges off / on
 *   POST /v1/plans/:id/collections | /write-off            a defaulted plan (plan-defaults.ts)
 *
 * Auth: "Authorization: Bearer sk_test_..." (or sk_live_...). The key decides the store and the
 * mode. There are no CORS headers: a browser can't call these, and the secret key must never be
 * in a web page or an app.
 */
export const serverApiRouter = Router();

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      apiKey?: ApiKey;
      apiRules?: PlanRules | null;
    }
  }
}

const SECRET = /^Bearer (sk_(?:test|live)_[A-Za-z0-9]{20,64})$/;

export const requireSecretKey: RequestHandler = async (req, _res, next) => {
  const m = SECRET.exec(req.get('authorization') ?? '');
  if (!m) throw new AppError(401, 'invalid_key', 'Send your secret key: "Authorization: Bearer sk_test_..."');
  const key = await db.apiKey.findUnique({ where: { secretKeyHash: sha256(m[1]) }, include: { merchant: { include: { rules: true } } } });
  if (!key || key.revokedAt) throw new AppError(401, 'invalid_key', 'This secret key is not valid. Find your current keys in the dashboard (Settings → Integration).');
  const { merchant, ...apiKey } = key;
  if (merchant.status === 'SUSPENDED') throw new AppError(403, 'forbidden', 'This business account is not active.');
  if (key.mode === 'LIVE' && !merchant.liveEnabled) throw new AppError(403, 'forbidden', 'Live mode is not enabled for this business yet.');
  await rateLimit(`api:${key.id}`, 300, 60);
  const { rules, ...plain } = merchant;
  req.apiKey = apiKey;
  req.merchant = plain as Merchant;
  req.apiRules = rules;
  req.mode = key.mode;
  next();
};

const ctx = (req: Parameters<RequestHandler>[0]) => ({ merchant: req.merchant!, mode: req.mode!, key: req.apiKey!, rules: req.apiRules ?? null });

// ---------------------------------------------------------------- sessions

/** Where the buyer goes back to: a web page, or an app (myapp://...). Never javascript: or data:. */
const returnUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => {
    const scheme = /^([a-z][a-z0-9+.-]{1,30}):/i.exec(v)?.[1]?.toLowerCase();
    if (!scheme || ['javascript', 'data', 'vbscript', 'file', 'blob', 'about'].includes(scheme)) return false;
    if (scheme === 'http' || scheme === 'https') return URL.canParse(v);
    return true;
  }, 'Use an https:// address, or your app\'s own link (myapp://...)');

const kobo = z
  .union([z.string().trim().regex(/^\d{1,15}$/, 'Whole kobo, as digits'), z.number().int().positive().max(Number.MAX_SAFE_INTEGER)])
  .transform((v) => BigInt(v))
  .refine((v) => v > 0n, 'Must be more than 0');

const sessionBody = z
  .object({
    /** a catalog item: its id or SKU */
    product: z.string().trim().min(1).max(64).optional(),
    /** or any item, with the price the store's server decides */
    item: z.object({ name: z.string().trim().min(1).max(160), priceKobo: kobo, imageUrl: z.string().trim().url().max(500).optional() }).optional(),
    merchantRef: z.string().trim().min(1).max(100).optional(),
    returnUrl: returnUrl.optional(),
    /** the buyer, if the store knows them: the checkout form starts filled in (they can still change it) */
    customer: z
      .object({
        firstName: nameSchema.optional(),
        lastName: nameSchema.optional(),
        email: emailSchema.optional(),
        phone: z.string().trim().max(25).optional(),
      })
      .optional(),
    expiresInMinutes: z.number().int().min(5).max(1440).default(60),
  })
  .refine((b) => Boolean(b.product) !== Boolean(b.item), { message: 'Send either product or item, not both', path: ['product'] });

const sessionStatus = (s: { status: string; expiresAt: Date }) => ((s.status === 'OPEN' || s.status === 'VERIFIED') && s.expiresAt < new Date() ? 'EXPIRED' : s.status);

serverApiRouter.post('/sessions', requireSecretKey, async (req, res) => {
  const { merchant, mode, rules } = ctx(req);
  if (!rules) throw new AppError(422, 'not_enabled', "Set up installments in the dashboard first.");
  const body = sessionBody.parse(req.body);

  let resolveInput: { productId: string } | { name: string; priceKobo: bigint };
  if (body.product) {
    const p = await db.product.findFirst({ where: { merchantId: merchant.id, OR: [{ id: body.product }, { sku: body.product }] }, select: { id: true } });
    if (!p) throw new AppError(422, 'unknown_product', "This item isn't in your installment catalog.");
    resolveInput = { productId: p.id };
  } else {
    resolveInput = { name: body.item!.name, priceKobo: body.item!.priceKobo };
  }
  // The same checks as checkout from a web page (store set up, limits, plan lengths), except that
  // "server sessions only" is exactly what this is.
  const r = await resolveForDashboard({ merchant, rules, mode }, resolveInput);
  if (!r.ok) throw new AppError(422, r.reason, r.message);
  let prefill: Record<string, string> | null = null;
  if (body.customer) {
    const c = body.customer;
    const phone = c.phone ? normalizePhone(c.phone, callingCodeFor(r.item.currency)) : null;
    if (c.phone && !phone) throw new AppError(400, 'invalid_input', 'Some fields are missing or invalid.', { 'customer.phone': ['Not a valid phone number'] });
    prefill = Object.fromEntries(Object.entries({ firstName: c.firstName, lastName: c.lastName, email: c.email, phone }).filter(([, v]) => v)) as Record<string, string>;
  }

  const s = await db.checkoutSession.create({
    data: {
      merchantId: merchant.id,
      mode,
      source: 'server',
      productId: r.item.productId,
      itemName: r.item.variantName ? `${r.item.name} (${r.item.variantName})` : r.item.name,
      itemImageUrl: body.item?.imageUrl ?? r.item.imageUrl,
      priceKobo: r.item.priceKobo,
      currency: r.item.currency,
      priceFromPage: false,
      merchantRef: body.merchantRef ?? null,
      returnUrl: body.returnUrl ?? null,
      prefill: prefill ?? undefined,
      expiresAt: new Date(Date.now() + body.expiresInMinutes * 60_000),
    },
  });
  res.status(201).json({
    id: s.id,
    object: 'checkout_session',
    status: s.status,
    mode: mode === 'LIVE' ? 'live' : 'test',
    checkoutUrl: `${config.CHECKOUT_URL}/checkout/${s.id}`,
    expiresAt: s.expiresAt,
    merchantRef: s.merchantRef,
    returnUrl: s.returnUrl,
    item: { name: s.itemName, productId: s.productId, priceKobo: s.priceKobo, currency: s.currency, imageUrl: s.itemImageUrl },
    plans: r.quotes.map(publicQuote),
  });
});

serverApiRouter.get('/sessions/:id', requireSecretKey, async (req, res) => {
  const { merchant, mode } = ctx(req);
  const s = await db.checkoutSession.findFirst({ where: { id: req.params.id, merchantId: merchant.id, mode }, include: { plan: { select: { id: true } } } });
  if (!s) throw notFound('Checkout session');
  res.json({
    id: s.id,
    object: 'checkout_session',
    status: sessionStatus(s),
    mode: mode === 'LIVE' ? 'live' : 'test',
    checkoutUrl: `${config.CHECKOUT_URL}/checkout/${s.id}`,
    expiresAt: s.expiresAt,
    merchantRef: s.merchantRef,
    returnUrl: s.returnUrl,
    item: { name: s.itemName, productId: s.productId, priceKobo: s.priceKobo, currency: s.currency, imageUrl: s.itemImageUrl },
    tenure: s.tenure,
    planId: s.plan?.id ?? null,
  });
});

// ---------------------------------------------------------------- plans

const listQuery = z.object({
  merchantRef: z.string().trim().min(1).max(100).optional(),
  status: z.enum(['ACTIVE', 'OVERDUE', 'DEFAULTED', 'COMPLETED', 'PAID_OFF', 'CANCELLED', 'WRITTEN_OFF']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  startingAfter: z.string().trim().min(1).max(40).optional(),
});

serverApiRouter.get('/plans', requireSecretKey, async (req, res) => {
  const { merchant, mode } = ctx(req);
  const q = listQuery.parse(req.query);
  const where: Prisma.PlanWhereInput = { merchantId: merchant.id, mode, ...(q.merchantRef ? { merchantRef: q.merchantRef } : {}), ...(q.status ? { status: q.status } : {}) };
  if (q.startingAfter) {
    const after = await db.plan.findFirst({ where: { id: q.startingAfter, merchantId: merchant.id, mode }, select: { id: true } });
    if (!after) throw new AppError(400, 'invalid_input', 'startingAfter is not one of your plans.');
  }
  const rows = await db.plan.findMany({
    where,
    include: apiPlanInclude,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: q.limit + 1,
    ...(q.startingAfter ? { cursor: { id: q.startingAfter }, skip: 1 } : {}),
  });
  res.json({ object: 'list', data: rows.slice(0, q.limit).map(apiPlan), hasMore: rows.length > q.limit });
});

async function loadPlan(req: Parameters<RequestHandler>[0], id: string) {
  const { merchant, mode } = ctx(req);
  const p = await db.plan.findFirst({ where: { id, merchantId: merchant.id, mode }, include: apiPlanInclude });
  if (!p) throw notFound('Plan');
  return p;
}

serverApiRouter.get('/plans/:id', requireSecretKey, async (req, res) => {
  res.json(apiPlan(await loadPlan(req, req.params.id)));
});

serverApiRouter.post('/plans/:id/release', requireSecretKey, async (req, res) => {
  const { merchant, mode, key } = ctx(req);
  await releaseItem({ merchantId: merchant.id, mode }, req.params.id, { userId: key.id, type: 'API_KEY', ip: req.ip });
  res.json(apiPlan(await loadPlan(req, req.params.id)));
});

// ---------------------------------------------------------------- offline payments

const offlineBody = z.object({
  sequence: z.number().int().min(1).max(60),
  method: z.enum(OFFLINE_METHODS),
  /** the day the buyer paid, YYYY-MM-DD (today or earlier) */
  paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD'),
  reference: z.string().trim().max(100).optional(),
  note: z.string().trim().max(500).optional(),
});

const apiActor = (req: Parameters<RequestHandler>[0]) => ({ userId: ctx(req).key.id, ip: req.ip, type: 'API_KEY' as const });

/** The buyer paid the store directly: that installment is paid. Same rules as the dashboard. */
serverApiRouter.post('/plans/:id/offline-payments', requireSecretKey, async (req, res) => {
  const { merchant, mode } = ctx(req);
  const body = offlineBody.parse(req.body);
  let paidOn: Date;
  try {
    paidOn = parseDay(body.paidOn);
  } catch {
    throw badRequest('bad_date', 'paidOn is not a real date.');
  }
  const r = await recordOfflinePayment({ merchantId: merchant.id, mode }, req.params.id, { ...body, paidOn, reference: body.reference || undefined, note: body.note || undefined }, apiActor(req));
  res.status(201).json({ reference: r.reference, sequence: r.sequence, amountKobo: r.amountKobo, currency: r.currency, planStatus: r.planStatus, plan: apiPlan(await loadPlan(req, req.params.id)) });
});

/** Undo an offline payment recorded by mistake (by its reference, pv_off_...). */
serverApiRouter.post('/plans/:id/offline-payments/:reference/void', requireSecretKey, async (req, res) => {
  const { merchant, mode } = ctx(req);
  const { reason } = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body);
  const txn = await db.transaction.findFirst({ where: { paystackRef: req.params.reference, planId: req.params.id, merchantId: merchant.id, mode, manual: true }, select: { id: true } });
  if (!txn) throw notFound('Offline payment');
  const r = await voidOfflinePayment({ merchantId: merchant.id, mode }, req.params.id, txn.id, reason, apiActor(req));
  res.json({ ...r, plan: apiPlan(await loadPlan(req, req.params.id)) });
});

// ---------------------------------------------------------------- defaulted plans

const defaultActor = (req: Parameters<RequestHandler>[0]) => ({ type: 'API_KEY' as const, id: ctx(req).key.id, ip: req.ip });
const scopeOf = (req: Parameters<RequestHandler>[0]) => ({ merchantId: ctx(req).merchant.id, mode: ctx(req).mode });

serverApiRouter.post('/plans/:id/charges/stop', requireSecretKey, async (req, res) => {
  await stopCharges(scopeOf(req), req.params.id, defaultActor(req));
  res.json(apiPlan(await loadPlan(req, req.params.id)));
});

serverApiRouter.post('/plans/:id/charges/resume', requireSecretKey, async (req, res) => {
  await resumeCharges(scopeOf(req), req.params.id, defaultActor(req));
  res.json(apiPlan(await loadPlan(req, req.params.id)));
});

serverApiRouter.post('/plans/:id/collections', requireSecretKey, async (req, res) => {
  const { note } = z.object({ note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
  await sendToCollections(scopeOf(req), req.params.id, defaultActor(req), note || undefined);
  res.json(apiPlan(await loadPlan(req, req.params.id)));
});

serverApiRouter.post('/plans/:id/write-off', requireSecretKey, async (req, res) => {
  const { reason } = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body);
  await writeOffPlan(scopeOf(req), req.params.id, defaultActor(req), reason);
  res.json(apiPlan(await loadPlan(req, req.params.id)));
});
```
