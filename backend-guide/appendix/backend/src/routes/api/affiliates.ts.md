# backend/src/routes/api/affiliates.ts

Copy this file to `project/backend/src/routes/api/affiliates.ts`. 118 lines. Generated from the real code: do not edit here.

```ts
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { db } from '../../db';
import { AppError, notFound } from '../../lib/errors';
import { emailSchema, minorUnits } from '../../lib/validate';
import { STATUS_FILTERS } from '../../services/affiliates';
import { apiAffiliate, apiReferral, recordSale, REFERRAL_FILTERS, referralInclude, refundSale } from '../../services/referrals';
import { requireSecretKey } from './server';

/**
 * The merchant server API for Affiliates (secret key, like routes/api/server.ts).
 *
 *   POST /v1/referrals                       a paid order an affiliate brought in → APPROVED
 *        { orderRef, amountKobo, currency?, ref? | clickId? | coupon?, customerEmail?, occurredAt? }
 *   POST /v1/referrals/:orderRef/refund      { amountKobo? }  full refund, or part of one
 *   GET  /v1/referrals?status=&affiliate=<code>&limit=&startingAfter=
 *   GET  /v1/referrals/:orderRef
 *   GET  /v1/affiliates?status=&limit=&startingAfter=
 *
 * ref, clickId: what PennyVault.referral() gave on the store's website. ref may also be the
 * pv_ref cookie exactly as the script wrote it, "<code>.<clickId>". coupon: a code the buyer typed at the store's checkout. A coupon beats a
 * click, and a click beats a bare code.
 */
export const serverAffiliatesRouter = Router();
const r = serverAffiliatesRouter;

function ctx(req: Request) {
  const merchant = req.merchant!;
  if (!merchant.enabledProducts.includes('affiliates')) throw new AppError(422, 'not_enabled', 'Turn on Affiliates in the dashboard first.');
  return { merchant, mode: req.mode! };
}

const saleBody = z
  .object({
    orderRef: z.string().trim().min(1).max(100),
    amountKobo: minorUnits.refine((v) => v > 0n, 'Must be more than 0'),
    currency: z.string().trim().length(3).optional(),
    ref: z.string().trim().min(1).max(40).optional(),
    clickId: z.string().trim().min(1).max(40).optional(),
    coupon: z.string().trim().min(1).max(40).optional(),
    customerEmail: emailSchema.optional(),
    occurredAt: z.coerce.date().optional(),
  })
  .refine((b) => b.ref || b.clickId || b.coupon, { message: 'Send ref, clickId or coupon', path: ['ref'] })
  .transform((b) => {
    // the pv_ref cookie as it is: "<code>.<clickId>"
    const cookie = b.ref ? /^([A-Za-z0-9][A-Za-z0-9_-]{2,29})\.([a-z0-9]{10,40})?$/i.exec(b.ref) : null;
    return cookie ? { ...b, ref: cookie[1], clickId: b.clickId ?? cookie[2] } : b;
  });

r.post('/referrals', requireSecretKey, async (req, res) => {
  const { merchant, mode } = ctx(req);
  const b = saleBody.parse(req.body);
  const sale = await recordSale(merchant, mode, 'API', b);
  res.status(201).json(apiReferral(sale));
});

r.post('/referrals/:orderRef/refund', requireSecretKey, async (req, res) => {
  const { merchant, mode } = ctx(req);
  const { amountKobo } = z.object({ amountKobo: minorUnits.optional() }).parse(req.body ?? {});
  const sale = await refundSale(merchant, mode, { orderRef: req.params.orderRef }, amountKobo ?? null);
  res.json(apiReferral(sale));
});

const listBase = {
  limit: z.coerce.number().int().min(1).max(100).default(20),
  startingAfter: z.string().trim().min(1).max(40).optional(),
};

r.get('/referrals', requireSecretKey, async (req, res) => {
  const { merchant, mode } = ctx(req);
  const q = z.object({ ...listBase, status: z.enum(REFERRAL_FILTERS).optional(), affiliate: z.string().trim().min(1).max(40).optional() }).parse(req.query);
  const where: Prisma.ReferralWhereInput = {
    merchantId: merchant.id,
    mode,
    ...(q.status ? { status: q.status } : {}),
    ...(q.affiliate ? { affiliate: { code: q.affiliate.toLowerCase() } } : {}),
  };
  if (q.startingAfter && !(await db.referral.findFirst({ where: { id: q.startingAfter, merchantId: merchant.id, mode }, select: { id: true } }))) {
    throw new AppError(400, 'invalid_input', 'startingAfter is not one of your referrals.');
  }
  const rows = await db.referral.findMany({
    where,
    include: referralInclude,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: q.limit + 1,
    ...(q.startingAfter ? { cursor: { id: q.startingAfter }, skip: 1 } : {}),
  });
  res.json({ object: 'list', data: rows.slice(0, q.limit).map(apiReferral), hasMore: rows.length > q.limit });
});

r.get('/referrals/:orderRef', requireSecretKey, async (req, res) => {
  const { merchant, mode } = ctx(req);
  const sale = await db.referral.findFirst({ where: { merchantId: merchant.id, mode, orderRef: req.params.orderRef }, include: referralInclude });
  if (!sale) throw notFound('Referral');
  res.json(apiReferral(sale));
});

r.get('/affiliates', requireSecretKey, async (req, res) => {
  const { merchant } = ctx(req);
  const q = z.object({ ...listBase, status: z.enum(STATUS_FILTERS).optional() }).parse(req.query);
  if (q.startingAfter && !(await db.affiliate.findFirst({ where: { id: q.startingAfter, merchantId: merchant.id }, select: { id: true } }))) {
    throw new AppError(400, 'invalid_input', 'startingAfter is not one of your affiliates.');
  }
  const [program, rows] = await Promise.all([
    db.affiliateProgram.findUnique({ where: { merchantId: merchant.id } }),
    db.affiliate.findMany({
      where: { merchantId: merchant.id, ...(q.status ? { status: q.status } : {}) },
      include: { coupons: { select: { code: true, active: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit + 1,
      ...(q.startingAfter ? { cursor: { id: q.startingAfter }, skip: 1 } : {}),
    }),
  ]);
  res.json({ object: 'list', data: rows.slice(0, q.limit).map((a) => apiAffiliate(merchant, program, a)), hasMore: rows.length > q.limit });
});
```
