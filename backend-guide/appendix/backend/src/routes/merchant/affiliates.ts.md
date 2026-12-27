# backend/src/routes/merchant/affiliates.ts

Copy this file to `project/backend/src/routes/merchant/affiliates.ts`. 308 lines. Generated from the real code: do not edit here.

```ts
import { Router } from 'express';
import { config } from '../../config';
import { z } from 'zod';
import type { Merchant } from '@prisma/client';
import { db } from '../../db';
import { can, merchantCtx } from '../../middleware/auth';
import { badRequest } from '../../lib/errors';
import { audit } from '../../lib/audit';
import { rateLimit } from '../../lib/ratelimit';
import { createLinkToken } from '../../lib/tokens';
import { emailSchema, minorUnits, nameSchema } from '../../lib/validate';
import { MAX_TOTAL_BPS, type AffiliateAction } from '../../services/affiliate-math';
import {
  affiliateDetail,
  affiliateView,
  changeStatus,
  inviteByEmail,
  joinLink,
  listAffiliates,
  moveUnder,
  STATUS_FILTERS,
  treeLevel,
  updateAffiliate,
} from '../../services/affiliates';
import { importAffiliates } from '../../services/affiliate-import';
import { cancelPayout, listPayouts, markPaid, owedSummary, payoutCsv, payoutDetail, payWithPaystack, prepareDraft, removeItem, taxStatement, taxStatementCsv } from '../../services/affiliate-payouts';
import { addCoupon, affiliatesOverview, couponView, listSales, recordSale, REFERRAL_FILTERS, referralView, refundSale, removeCoupon, reviewSale } from '../../services/referrals';

/**
 * The dashboard's Affiliates page (the program's settings are in routes/merchant/products.ts).
 * People are the same in test and live; their clicks, sales and earnings are counted in the
 * dashboard's current mode.
 *
 *   GET   /v1/merchant/affiliates?status=&q=&page=      list, with counts per status
 *   GET   /v1/merchant/affiliates/links                 the store's join link
 *   GET   /v1/merchant/affiliates/tree?parent=<id>      one level of the tree (no parent = top level)
 *   POST  /v1/merchant/affiliates/invite  {email, name?}  email an invite that skips approval
 *   POST  /v1/merchant/affiliates/import  {csv, commit, welcome}  existing partners from a CSV (E1): preview, then import
 *   GET   /v1/merchant/affiliates/:id                   one person: upline, recruits, team, numbers
 *   PATCH /v1/merchant/affiliates/:id     {commissionBps?, commissionKobo?, note?}  own rate (null = program rate)
 *   POST  /v1/merchant/affiliates/:id/move {parentId}   another upline (null = directly under the store)
 *   POST  /v1/merchant/affiliates/:id/approve|reject|pause|resume|remove
 *   POST  /v1/merchant/affiliates/:id/coupons {code, discount?}   DELETE .../coupons/:couponId
 *
 * Sales (A3), in the dashboard's mode:
 *   GET   /v1/merchant/affiliates/overview              numbers for the overview page
 *   GET   /v1/merchant/affiliates/sales?status=&affiliate=&q=&page=
 *   POST  /v1/merchant/affiliates/sales  {affiliateId, orderRef, amountKobo, customerEmail?, occurredAt?, note?}
 *   POST  /v1/merchant/affiliates/sales/:id/approve|reject
 *   POST  /v1/merchant/affiliates/sales/:id/refund {amountKobo?}   full, or part of it
 *
 * Payouts (A5), in the dashboard's mode (services/affiliate-payouts.ts):
 *   GET   /v1/merchant/affiliates/payouts?page=        batches + what is owed and not in one yet
 *   POST  /v1/merchant/affiliates/payouts              prepare a draft now
 *   GET   /v1/merchant/affiliates/payouts/:id          one batch, its lines, the store's Paystack balance
 *   GET   /v1/merchant/affiliates/payouts/:id/csv      for the bank app
 *   DELETE /v1/merchant/affiliates/payouts/:id/items/:itemId   take a partner out of the draft
 *   POST  /v1/merchant/affiliates/payouts/:id/pay|mark-paid|cancel
 *   GET   /v1/merchant/affiliates/tax-statement?year=      per partner: earned, tax kept back, paid (E2)
 *   GET   /v1/merchant/affiliates/tax-statement/csv?year=  the same as a CSV
 */
export const merchantAffiliatesRouter = Router();
const r = merchantAffiliatesRouter;

const INVITE_DAYS = 14;

function assertOn(m: Merchant) {
  if (!m.enabledProducts.includes('affiliates')) throw badRequest('product_not_enabled', 'Turn on Affiliates for your business first.');
}

r.get('/affiliates', can('read'), async (req, res) => {
  const { merchant, mode } = merchantCtx(req);
  const q = z
    .object({
      status: z.enum(STATUS_FILTERS).optional(),
      q: z.string().trim().max(100).optional(),
      page: z.coerce.number().int().min(1).max(10_000).default(1),
    })
    .parse(req.query);
  res.json(await listAffiliates(merchant.id, mode, { status: q.status, q: q.q || undefined, page: q.page }));
});

r.get('/affiliates/links', can('read'), async (req, res) => {
  const { merchant } = merchantCtx(req);
  res.json({ join: joinLink(merchant.slug), portal: `${config.CHECKOUT_URL}/partners?store=${merchant.slug}` });
});

r.get('/affiliates/tree', can('read'), async (req, res) => {
  const { merchant } = merchantCtx(req);
  const { parent } = z.object({ parent: z.string().trim().max(40).optional() }).parse(req.query);
  res.json({ people: await treeLevel(merchant.id, parent || null) });
});

r.get('/affiliates/overview', can('read'), async (req, res) => {
  const { merchant, mode } = merchantCtx(req);
  res.json(await affiliatesOverview(merchant, mode));
});

// ---------------------------------------------------------------- sales

r.get('/affiliates/sales', can('read'), async (req, res) => {
  const { merchant, mode } = merchantCtx(req);
  const q = z
    .object({
      status: z.enum(REFERRAL_FILTERS).optional(),
      affiliate: z.string().trim().max(40).optional(),
      q: z.string().trim().max(100).optional(),
      page: z.coerce.number().int().min(1).max(10_000).default(1),
    })
    .parse(req.query);
  res.json(await listSales(merchant.id, mode, { status: q.status, affiliateId: q.affiliate || undefined, q: q.q || undefined, page: q.page }));
});

r.post('/affiliates/sales', can('finance'), async (req, res) => {
  const { merchant, mode, user } = merchantCtx(req);
  assertOn(merchant);
  const b = z
    .object({
      affiliateId: z.string().trim().min(1).max(40),
      orderRef: z.string().trim().min(1, 'Enter the order number').max(100),
      amountKobo: minorUnits.refine((v) => v > 0n, 'Enter the amount'),
      customerEmail: emailSchema.optional().or(z.literal('').transform(() => undefined)),
      occurredAt: z.coerce.date().optional(),
      note: z.string().trim().max(500).optional(),
    })
    .parse(req.body);
  const sale = await recordSale(merchant, mode, 'MANUAL', { ...b, note: b.note || null });
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.affiliates.sale', after: { id: sale.id, orderRef: sale.orderRef, amountKobo: String(sale.amountKobo), affiliateId: sale.affiliateId }, ip: req.ip });
  res.status(201).json({ sale: referralView(sale) });
});

r.post('/affiliates/sales/:id/refund', can('finance'), async (req, res) => {
  const { merchant, mode, user } = merchantCtx(req);
  const { amountKobo } = z.object({ amountKobo: minorUnits.optional() }).parse(req.body);
  const sale = await refundSale(merchant, mode, { id: req.params.id }, amountKobo ?? null);
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.affiliates.sale_refund', after: { id: sale.id, refundedKobo: String(sale.refundedKobo), status: sale.status }, ip: req.ip });
  res.json({ sale: referralView(sale) });
});

r.post('/affiliates/sales/:id/:action', can('finance'), async (req, res) => {
  const { merchant, mode, user } = merchantCtx(req);
  const action = z.enum(['approve', 'reject']).safeParse(req.params.action);
  if (!action.success) throw badRequest('unknown_action', 'Use approve or reject.');
  const sale = await reviewSale(merchant, mode, req.params.id, action.data);
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: `merchant.affiliates.sale_${action.data}`, after: { id: sale.id, status: sale.status }, ip: req.ip });
  res.json({ sale: referralView(sale) });
});

// ---------------------------------------------------------------- payouts (A5)

r.get('/affiliates/payouts', can('read'), async (req, res) => {
  const { merchant, mode } = merchantCtx(req);
  const { page } = z.object({ page: z.coerce.number().int().min(1).max(10_000).default(1) }).parse(req.query);
  const [list, owed] = await Promise.all([listPayouts(merchant.id, mode, page), owedSummary(merchant, mode)]);
  res.json({ ...list, owed });
});

/** Prepare a payout now (the payout-day job does the same on its own). */
r.post('/affiliates/payouts', can('finance'), async (req, res) => {
  const { merchant, mode, user } = merchantCtx(req);
  assertOn(merchant);
  await rateLimit(`aff-payout-prepare:${merchant.id}`, 20, 3600);
  const { payouts, noBank } = await prepareDraft(merchant, mode, { createdById: user.id });
  if (!payouts.length) {
    throw badRequest(
      'nothing_to_pay',
      noBank ? `Nobody can be paid yet: ${noBank} ${noBank === 1 ? 'partner is' : 'partners are'} owed money but ${noBank === 1 ? "hasn't" : "haven't"} added bank details.` : 'Nobody is owed at least the minimum payout right now.',
    );
  }
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'affiliates.payout.prepare', after: { payouts: payouts.map((p) => p.id) }, ip: req.ip });
  res.status(201).json({ id: payouts[0].id, ids: payouts.map((p) => p.id), noBank });
});

const yearQuery = z.object({ year: z.coerce.number().int().min(2020).max(2100).default(() => new Date().getUTCFullYear()) });

/** Withholding tax statement (E2): what each partner earned, the tax kept back and what was paid in a year. */
r.get('/affiliates/tax-statement', can('read'), async (req, res) => {
  const { merchant, mode } = merchantCtx(req);
  const { year } = yearQuery.parse(req.query);
  res.json(await taxStatement(merchant, mode, year));
});

r.get('/affiliates/tax-statement/csv', can('finance'), async (req, res) => {
  const { merchant, mode } = merchantCtx(req);
  const { year } = yearQuery.parse(req.query);
  const { filename, body } = await taxStatementCsv(merchant, mode, year);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(body);
});

r.get('/affiliates/payouts/:id', can('read'), async (req, res) => {
  const { merchant, mode } = merchantCtx(req);
  res.json(await payoutDetail(merchant, mode, req.params.id));
});

r.get('/affiliates/payouts/:id/csv', can('finance'), async (req, res) => {
  const { merchant, mode } = merchantCtx(req);
  const { filename, body } = await payoutCsv(merchant, mode, req.params.id);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(body);
});

r.delete('/affiliates/payouts/:id/items/:itemId', can('finance'), async (req, res) => {
  const { merchant, mode, user } = merchantCtx(req);
  res.json(await removeItem(merchant, mode, req.params.id, req.params.itemId, user.id));
});

r.post('/affiliates/payouts/:id/:action', can('finance'), async (req, res) => {
  const { merchant, mode, user } = merchantCtx(req);
  const action = z.enum(['pay', 'mark-paid', 'cancel']).safeParse(req.params.action);
  if (!action.success) throw badRequest('unknown_action', 'Use pay, mark-paid or cancel.');
  await rateLimit(`aff-payout-act:${merchant.id}`, 30, 3600);
  const id = req.params.id;
  if (action.data === 'pay') res.json(await payWithPaystack(merchant, mode, id, user.id, req.ip));
  else if (action.data === 'mark-paid') res.json(await markPaid(merchant, mode, id, user.id, req.ip));
  else res.json(await cancelPayout(merchant, mode, id, user.id));
});

// ---------------------------------------------------------------- people

r.post('/affiliates/invite', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  assertOn(merchant);
  await rateLimit(`aff-invite:${merchant.id}`, 50, 60 * 60);
  const body = z.object({ email: emailSchema, name: nameSchema.nullish() }).parse(req.body);
  const program = await db.affiliateProgram.findUnique({ where: { merchantId: merchant.id }, select: { id: true } });
  if (!program) throw badRequest('no_program', 'Set up your partner program first.');

  const token = await createLinkToken('affiliate_invite', { merchantId: merchant.id, email: body.email }, INVITE_DAYS * 86_400);
  const link = `${joinLink(merchant.slug)}?invite=${token}`;
  await inviteByEmail(merchant, body.email, body.name ?? null, link);
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.affiliates.invite', after: { email: body.email }, ip: req.ip });
  res.status(201).json({ sentTo: body.email, expiresInDays: INVITE_DAYS });
});

/** E1: bring existing partners in from a CSV. commit false = preview only. */
r.post('/affiliates/import', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  assertOn(merchant);
  await rateLimit(`aff-import:${merchant.id}`, 30, 60 * 60);
  const body = z.object({ csv: z.string().max(1_500_000, 'The file is too big (1.5 MB at most).'), commit: z.boolean().default(false), welcome: z.boolean().default(false) }).parse(req.body);
  const result = await importAffiliates(merchant, body.csv, { commit: body.commit, welcome: body.welcome });
  if (body.commit) {
    await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.affiliates.import', after: { imported: result.imported, skipped: result.counts.skip, errors: result.counts.error, welcome: body.welcome }, ip: req.ip });
  }
  res.status(body.commit ? 201 : 200).json(result);
});

r.get('/affiliates/:id', can('read'), async (req, res) => {
  const { merchant, mode } = merchantCtx(req);
  res.json(await affiliateDetail(merchant, mode, req.params.id));
});

r.patch('/affiliates/:id', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const body = z
    .object({
      commissionBps: z.number().int().min(1).max(MAX_TOTAL_BPS).nullable().optional(),
      commissionKobo: z.number().int().min(1).max(1_000_000_000).nullable().optional(),
      note: z.string().trim().max(1_000).nullable().optional(),
    })
    .parse(req.body);
  const { before, after } = await updateAffiliate(merchant.id, req.params.id, {
    commissionBps: body.commissionBps,
    commissionKobo: body.commissionKobo === undefined ? undefined : body.commissionKobo === null ? null : BigInt(body.commissionKobo),
    note: body.note,
  });
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.affiliates.update', before: affiliateView(before), after: affiliateView(after), ip: req.ip });
  res.json({ affiliate: affiliateView(after) });
});

r.post('/affiliates/:id/move', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const { parentId } = z.object({ parentId: z.string().trim().min(1).max(40).nullable() }).parse(req.body);
  const before = await db.affiliate.findFirst({ where: { id: req.params.id, merchantId: merchant.id }, select: { parentId: true } });
  const moved = await moveUnder(merchant.id, req.params.id, parentId);
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.affiliates.move', before, after: { parentId: moved.parentId }, ip: req.ip });
  res.json({ affiliate: affiliateView(moved) });
});

r.post('/affiliates/:id/coupons', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const b = z.object({ code: z.string().trim().min(1, 'Enter a code').max(40), discount: z.string().trim().max(60).optional() }).parse(req.body);
  const coupon = await addCoupon(merchant.id, req.params.id, b);
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.affiliates.coupon_add', after: { affiliateId: req.params.id, code: coupon.code }, ip: req.ip });
  res.status(201).json({ coupon: couponView(coupon) });
});

r.delete('/affiliates/:id/coupons/:couponId', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const coupon = await removeCoupon(merchant.id, req.params.id, req.params.couponId);
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.affiliates.coupon_remove', before: { affiliateId: req.params.id, code: coupon.code }, ip: req.ip });
  res.json({ ok: true });
});

const ACTIONS = ['approve', 'reject', 'pause', 'resume', 'remove'] as const satisfies readonly AffiliateAction[];

r.post('/affiliates/:id/:action', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const action = z.enum(ACTIONS).safeParse(req.params.action);
  if (!action.success) throw badRequest('unknown_action', 'Use approve, reject, pause, resume or remove.');
  const updated = await changeStatus(merchant, req.params.id, action.data);
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: `merchant.affiliates.${action.data}`, after: { id: updated.id, status: updated.status }, ip: req.ip });
  res.json({ affiliate: affiliateView(updated) });
});
```
