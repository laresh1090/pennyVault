# backend/src/services/referrals.ts

Copy this file to `project/backend/src/services/referrals.ts`. 537 lines. Generated from the real code: do not edit here.

```ts
import type { Affiliate, AffiliateProgram, Commission, Merchant, Mode, Prisma, Referral, ReferralSource, ReferralStatus } from '@prisma/client';
import { config } from '../config';
import { db, isUniqueError, type Tx } from '../db';
import { AppError, badRequest, conflict, notFound } from '../lib/errors';
import { sha256 } from '../lib/crypto';
import { emitEvent } from './merchant-webhooks';
import { landingOf, referralLink } from './affiliates';
import { affiliateSalesPaused } from './billing';
import {
  availableAt,
  commissionsForSale,
  COUPON_RE,
  earningLevels,
  nextPayoutDay,
  normalizeCode,
  normalizeCoupon,
  refundActions,
  type RefundAction,
} from './affiliate-math';

/*
 * Affiliate tracking and sales (milestone A3).
 *
 * Clicks
 *   A visitor arrives with ?ref=<code> (the script, POST /v1/widget/click) or through a short link
 *   /r/<store>/<code> (routes/public/short-links.ts). One click per visitor and person per 24 hours.
 *   Paused people's clicks still count; they earn nothing until resumed.
 *
 * Sales (a Referral), three ways in
 *   API      the store's server, secret key          → APPROVED (trusted)
 *   BROWSER  PennyVault.track('sale') on the page     → PENDING_REVIEW (anyone can fake it)
 *   MANUAL   typed in on the dashboard               → APPROVED
 *   Who gets it: a coupon beats a click, a click beats a bare ref code. A sale where the buyer's
 *   email is the affiliate's own is flagged and waits for review, whatever the source.
 *
 * Commissions
 *   An APPROVED sale gets one row per earning level (affiliate-math.ts). They are HELD until the
 *   program's hold days have passed since the sale, then the hourly job makes them AVAILABLE.
 *   Rejecting or refunding a sale cancels unpaid rows and adds negative rows for paid ones.
 */

const DAY_MS = 86_400_000;

export const REFERRAL_FILTERS = ['PENDING_REVIEW', 'APPROVED', 'REFUNDED', 'REJECTED'] as const;

/** Affiliates is on and set up for this store, and this mode may be used. */
export function trackingOn(m: Merchant, program: AffiliateProgram | null, mode: Mode): program is AffiliateProgram {
  if (!program) return false;
  if (!m.enabledProducts.includes('affiliates') || !m.setupDone.includes('affiliates')) return false;
  if (m.status === 'SUSPENDED') return false;
  return mode === 'TEST' || m.liveEnabled;
}

/** The mode for things that happen without a key (short links): live once the store may use it. */
export const storeMode = (m: Merchant): Mode => (m.liveEnabled ? 'LIVE' : 'TEST');

export const shortLink = (slug: string, code: string): string => `${config.CHECKOUT_URL}/r/${slug}/${code}`;

// ---------------------------------------------------------------- clicks

export interface ClickInput {
  code: string;
  visitorId: string;
  landingUrl?: string | null;
  ip?: string | null;
}

/** Count a click on someone's link. null when the code is nobody's (or they can't take clicks). */
export async function recordClick(m: Merchant, mode: Mode, input: ClickInput): Promise<{ clickId: string; code: string } | null> {
  const a = await db.affiliate.findUnique({ where: { merchantId_code: { merchantId: m.id, code: normalizeCode(input.code) } } });
  if (!a || !(a.status === 'ACTIVE' || a.status === 'PAUSED')) return null;
  const again = await db.affiliateClick.findFirst({
    where: { affiliateId: a.id, mode, visitorId: input.visitorId, createdAt: { gte: new Date(Date.now() - DAY_MS) } },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  });
  if (again) return { clickId: again.id, code: a.code };
  const click = await db.affiliateClick.create({
    data: {
      merchantId: m.id,
      affiliateId: a.id,
      mode,
      visitorId: input.visitorId,
      landingUrl: input.landingUrl?.slice(0, 1000) ?? null,
      // never the IP itself: a per-store hash, enough to spot one machine clicking a lot
      ipHash: input.ip ? sha256(`${m.id}:${input.ip}`).slice(0, 32) : null,
    },
  });
  return { clickId: click.id, code: a.code };
}

// ---------------------------------------------------------------- who gets a sale

export interface CreditInput {
  coupon?: string | null;
  clickId?: string | null;
  ref?: string | null;
}

interface Credit {
  affiliate: Affiliate;
  clickId: string | null;
  couponCode: string | null;
}

/** A coupon beats a click (inside the cookie window), and a click beats a bare ref code. */
async function creditFor(m: Merchant, mode: Mode, program: AffiliateProgram, c: CreditInput, occurredAt: Date): Promise<Credit | null> {
  if (c.coupon) {
    const coupon = await db.affiliateCoupon.findUnique({ where: { merchantId_code: { merchantId: m.id, code: normalizeCoupon(c.coupon) } }, include: { affiliate: true } });
    if (coupon?.active) return { affiliate: coupon.affiliate, clickId: null, couponCode: coupon.code };
  }
  if (c.clickId) {
    const click = await db.affiliateClick.findFirst({ where: { id: c.clickId, merchantId: m.id, mode }, include: { affiliate: true } });
    if (click && click.createdAt.getTime() >= occurredAt.getTime() - program.cookieDays * DAY_MS) return { affiliate: click.affiliate, clickId: click.id, couponCode: null };
  }
  if (c.ref) {
    const a = await db.affiliate.findUnique({ where: { merchantId_code: { merchantId: m.id, code: normalizeCode(c.ref) } } });
    if (a) return { affiliate: a, clickId: null, couponCode: null };
  }
  return null;
}

// ---------------------------------------------------------------- recording a sale

export interface SaleInput extends CreditInput {
  orderRef: string;
  amountKobo: bigint;
  currency?: string | null;
  customerEmail?: string | null;
  occurredAt?: Date | null;
  note?: string | null;
  /** MANUAL: the store picks the person */
  affiliateId?: string | null;
}

async function programOf(m: Merchant, mode: Mode): Promise<AffiliateProgram> {
  const program = await db.affiliateProgram.findUnique({ where: { merchantId: m.id } });
  if (!trackingOn(m, program, mode)) throw new AppError(422, 'not_enabled', 'Set up Affiliates in the dashboard first.');
  return program;
}

const sameEmail = (a: string | null | undefined, b: string | null | undefined) => Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());

/** Record a referred sale. API and MANUAL sales are approved at once (unless flagged); BROWSER ones wait. */
export async function recordSale(m: Merchant, mode: Mode, source: ReferralSource, input: SaleInput): Promise<ReferralRow> {
  const program = await programOf(m, mode);
  if (program.paused) throw conflict('program_paused', "Your partner program is paused, so new sales aren't credited. Turn it back on in Settings → Products.");
  // An unpaid subscription past its grace days: live sales wait until the store pays (test mode is free).
  if (mode === 'LIVE' && (await affiliateSalesPaused(m.id))) {
    throw new AppError(402, 'subscription_unpaid', "Your Affiliates subscription is unpaid, so new sales aren't credited. Pay in Settings → Billing to turn it back on.");
  }
  const currency = (input.currency ?? m.currency).toUpperCase();
  if (currency !== m.currency) throw badRequest('currency_mismatch', `Report sales in your store's currency (${m.currency}).`);
  if (input.amountKobo <= 0n) throw badRequest('invalid_input', 'The sale amount must be more than 0.', { amountKobo: ['Must be more than 0'] });
  const now = new Date();
  const occurredAt = input.occurredAt ?? now;
  if (occurredAt.getTime() > now.getTime() + 5 * 60_000) throw badRequest('invalid_input', "A sale can't be in the future.", { occurredAt: ["Can't be in the future"] });

  let credit: Credit | null;
  if (input.affiliateId) {
    const a = await db.affiliate.findFirst({ where: { id: input.affiliateId, merchantId: m.id } });
    if (!a) throw notFound('Affiliate');
    credit = { affiliate: a, clickId: null, couponCode: input.coupon ? normalizeCoupon(input.coupon) : null };
  } else {
    credit = await creditFor(m, mode, program, input, occurredAt);
  }
  if (!credit) throw new AppError(422, 'no_affiliate', "No partner matches this sale's ref code, click or coupon.");
  const a = credit.affiliate;
  if (!(a.status === 'ACTIVE' || a.status === 'PAUSED')) {
    throw new AppError(422, 'affiliate_not_active', `${a.name} isn't an active partner (${a.status.toLowerCase()}), so this sale can't be credited.`);
  }

  const flag = sameEmail(input.customerEmail, a.email) ? 'self_referral' : null;
  // The store typed it in itself: it already knows. Anything else flagged waits for a look.
  const status: ReferralStatus = source === 'BROWSER' || (flag && source !== 'MANUAL') ? 'PENDING_REVIEW' : 'APPROVED';

  let created: ReferralRow;
  try {
    created = await db.$transaction(async (tx) => {
      const r = await tx.referral.create({
        data: {
          merchantId: m.id,
          mode,
          affiliateId: a.id,
          source,
          status,
          orderRef: input.orderRef,
          amountKobo: input.amountKobo,
          currency,
          customerEmail: input.customerEmail ?? null,
          clickId: credit.clickId,
          couponCode: credit.couponCode,
          flag,
          note: input.note ?? null,
          occurredAt,
          reviewedAt: status === 'APPROVED' ? now : null,
        },
      });
      if (status === 'APPROVED') await createCommissions(tx, r, program, a, now);
      return tx.referral.findUniqueOrThrow({ where: { id: r.id }, include: referralInclude });
    });
  } catch (e) {
    if (isUniqueError(e)) throw conflict('duplicate_order', `Order ${input.orderRef} was already reported.`);
    throw e;
  }
  await emitReferral('referral.created', created);
  return created;
}

/** One row per earning level: the seller, then their upline (nearest first). */
async function createCommissions(tx: Tx, r: Referral, program: AffiliateProgram, seller: Affiliate, now: Date) {
  const uplineIds = seller.ancestorIds.slice(0, earningLevels(program) - 1);
  const rows = uplineIds.length ? await tx.affiliate.findMany({ where: { id: { in: uplineIds } } }) : [];
  const upline = uplineIds.map((id) => rows.find((x) => x.id === id)).filter((x): x is Affiliate => Boolean(x));
  const shares = commissionsForSale(program, seller, upline, r.amountKobo);
  const when = availableAt(r.occurredAt, program.holdDays);
  if (!shares.length) return;
  await tx.commission.createMany({
    data: shares.map((s) => ({
      merchantId: r.merchantId,
      mode: r.mode,
      referralId: r.id,
      affiliateId: s.affiliateId,
      level: s.level,
      amountKobo: s.amountKobo,
      currency: r.currency,
      status: when <= now ? 'AVAILABLE' : 'HELD',
      availableAt: when,
    })),
  });
  // A sale that was part-refunded while it waited for review: take that share off at once.
  if (r.refundedKobo > 0n) await applyRefund(tx, r, r.refundedKobo, now);
}

/** Cut a sale's commissions to match its refunds so far (or cancel them all: refunded = amount). */
async function applyRefund(tx: Tx, r: Referral, refundedKobo: bigint, now: Date) {
  const rows = await tx.commission.findMany({ where: { referralId: r.id } });
  const actions: RefundAction[] = refundActions(rows, r.amountKobo, refundedKobo, now);
  for (const act of actions) {
    if (act.kind === 'cancel') {
      await tx.commission.update({ where: { id: act.id }, data: { status: 'CANCELLED' } });
    } else {
      await tx.commission.create({
        data: {
          merchantId: r.merchantId,
          mode: r.mode,
          referralId: r.id,
          affiliateId: act.affiliateId,
          level: act.level,
          amountKobo: act.amountKobo,
          currency: r.currency,
          status: act.status,
          availableAt: act.availableAt,
          adjustsId: act.adjustsId,
        },
      });
    }
  }
}

// ---------------------------------------------------------------- the store's decisions

export type ReviewAction = 'approve' | 'reject';

/** Approve a sale waiting for review (commissions start), or reject one (commissions cancelled). */
export async function reviewSale(m: Merchant, mode: Mode, id: string, action: ReviewAction): Promise<ReferralRow> {
  const r = await db.referral.findFirst({ where: { id, merchantId: m.id, mode }, include: { affiliate: true } });
  if (!r) throw notFound('Sale');
  const allowed: ReferralStatus[] = action === 'approve' ? ['PENDING_REVIEW'] : ['PENDING_REVIEW', 'APPROVED'];
  if (!allowed.includes(r.status)) throw badRequest('invalid_status', `You can't ${action} a sale that is ${statusWord(r.status)}.`);
  const now = new Date();
  const program = await db.affiliateProgram.findUnique({ where: { merchantId: m.id } });
  if (!program) throw new AppError(422, 'not_enabled', 'Set up Affiliates in the dashboard first.');

  const updated = await db.$transaction(async (tx) => {
    const claimed = await tx.referral.updateMany({
      where: { id: r.id, status: r.status, refundedKobo: r.refundedKobo },
      data: { status: action === 'approve' ? 'APPROVED' : 'REJECTED', reviewedAt: now },
    });
    if (!claimed.count) throw conflict('changed', 'This sale just changed. Refresh and try again.');
    if (action === 'approve') await createCommissions(tx, r, program, r.affiliate, now);
    else await applyRefund(tx, r, r.amountKobo, now);
    return tx.referral.findUniqueOrThrow({ where: { id: r.id }, include: referralInclude });
  });
  await emitReferral(action === 'approve' ? 'referral.approved' : 'referral.rejected', updated);
  return updated;
}

/** A full refund, or part of one (`amountKobo`). Every level's commission shrinks by the same share. */
export async function refundSale(m: Merchant, mode: Mode, where: { id: string } | { orderRef: string }, amountKobo: bigint | null, note?: string | null): Promise<ReferralRow> {
  const r = await db.referral.findFirst({ where: { ...where, merchantId: m.id, mode } });
  if (!r) throw notFound('Sale');
  if (!(r.status === 'APPROVED' || r.status === 'PENDING_REVIEW')) throw conflict('invalid_status', `This sale is already ${statusWord(r.status)}.`);
  const left = r.amountKobo - r.refundedKobo;
  const amount = amountKobo ?? left;
  if (amount <= 0n || amount > left) throw badRequest('refund_too_large', `You can refund up to ${left} (minor units) on this sale.`, { amountKobo: [`At most ${left}`] });
  const refunded = r.refundedKobo + amount;
  const now = new Date();

  const updated = await db.$transaction(async (tx) => {
    const claimed = await tx.referral.updateMany({
      where: { id: r.id, status: r.status, refundedKobo: r.refundedKobo },
      data: { refundedKobo: refunded, ...(refunded === r.amountKobo ? { status: 'REFUNDED' } : {}), ...(note ? { note } : {}) },
    });
    if (!claimed.count) throw conflict('changed', 'This sale just changed. Refresh and try again.');
    // a sale still waiting for review has no commissions yet: they are cut when it is approved
    if (r.status === 'APPROVED') await applyRefund(tx, r, refunded, now);
    return tx.referral.findUniqueOrThrow({ where: { id: r.id }, include: referralInclude });
  });
  await emitReferral('referral.refunded', updated, `${refunded}`);
  return updated;
}

const statusWord = (s: ReferralStatus) => ({ PENDING_REVIEW: 'waiting for review', APPROVED: 'approved', REJECTED: 'rejected', REFUNDED: 'refunded' })[s];

/** The hourly job: commissions whose hold days have passed can be paid. */
export async function releaseHeldCommissions(now: Date = new Date()): Promise<{ released: number }> {
  const res = await db.commission.updateMany({ where: { status: 'HELD', availableAt: { lte: now } }, data: { status: 'AVAILABLE' } });
  return { released: res.count };
}

// ---------------------------------------------------------------- coupons

export const MAX_COUPONS = 10;

/** Everyone active gets their link code as a coupon (TUNDE), if no one else has it. Never throws on a clash. */
export async function ensureDefaultCoupon(a: Pick<Affiliate, 'id' | 'merchantId' | 'code'>): Promise<void> {
  const code = normalizeCoupon(a.code);
  if (!COUPON_RE.test(code)) return;
  if (await db.affiliateCoupon.count({ where: { affiliateId: a.id } })) return;
  await db.affiliateCoupon.create({ data: { merchantId: a.merchantId, affiliateId: a.id, code } }).catch((e) => {
    if (!isUniqueError(e)) throw e;
  });
}

export async function addCoupon(merchantId: string, affiliateId: string, input: { code: string; discount?: string | null }) {
  const a = await db.affiliate.findFirst({ where: { id: affiliateId, merchantId } });
  if (!a) throw notFound('Affiliate');
  const code = normalizeCoupon(input.code);
  if (!COUPON_RE.test(code)) throw badRequest('invalid_input', 'Use 3 to 30 letters, numbers, - or _.', { code: ['Use 3 to 30 letters, numbers, - or _'] });
  if ((await db.affiliateCoupon.count({ where: { affiliateId } })) >= MAX_COUPONS) throw badRequest('too_many_coupons', `A person can have up to ${MAX_COUPONS} coupons.`);
  try {
    return await db.affiliateCoupon.create({ data: { merchantId, affiliateId, code, discount: input.discount || null } });
  } catch (e) {
    if (isUniqueError(e)) throw conflict('coupon_taken', `${code} is already someone's coupon.`);
    throw e;
  }
}

export async function removeCoupon(merchantId: string, affiliateId: string, couponId: string) {
  const c = await db.affiliateCoupon.findFirst({ where: { id: couponId, affiliateId, merchantId } });
  if (!c) throw notFound('Coupon');
  await db.affiliateCoupon.delete({ where: { id: c.id } });
  return c;
}

export const couponView = (c: { id: string; code: string; discount: string | null; active: boolean; createdAt: Date }) => ({
  id: c.id,
  code: c.code,
  discount: c.discount,
  active: c.active,
  createdAt: c.createdAt,
});

// ---------------------------------------------------------------- views and lists

export const referralInclude = {
  affiliate: { select: { id: true, name: true, code: true, email: true } },
  commissions: { select: { affiliateId: true, level: true, amountKobo: true, status: true } },
} satisfies Prisma.ReferralInclude;

export type ReferralRow = Prisma.ReferralGetPayload<{ include: typeof referralInclude }>;

/** What the store pays on a sale so far: every level, refunds taken off, cancelled rows left out. */
const commissionTotal = (rows: Pick<Commission, 'amountKobo' | 'status'>[]) => rows.filter((c) => c.status !== 'CANCELLED').reduce((n, c) => n + c.amountKobo, 0n);

/** The dashboard's view of a sale. */
export function referralView(r: ReferralRow) {
  return {
    id: r.id,
    orderRef: r.orderRef,
    source: r.source,
    status: r.status,
    amountKobo: r.amountKobo,
    refundedKobo: r.refundedKobo,
    currency: r.currency,
    customerEmail: r.customerEmail,
    couponCode: r.couponCode,
    viaClick: Boolean(r.clickId),
    flag: r.flag,
    note: r.note,
    occurredAt: r.occurredAt,
    reviewedAt: r.reviewedAt,
    createdAt: r.createdAt,
    affiliate: { id: r.affiliate.id, name: r.affiliate.name, code: r.affiliate.code },
    commissionKobo: commissionTotal(r.commissions),
  };
}

/** The server API's view (GET /v1/referrals, webhooks). */
export function apiReferral(r: ReferralRow) {
  return {
    id: r.id,
    object: 'referral' as const,
    mode: r.mode === 'LIVE' ? ('live' as const) : ('test' as const),
    orderRef: r.orderRef,
    source: r.source,
    status: r.status,
    amountKobo: r.amountKobo,
    refundedKobo: r.refundedKobo,
    currency: r.currency,
    customerEmail: r.customerEmail,
    couponCode: r.couponCode,
    clickId: r.clickId,
    flag: r.flag,
    occurredAt: r.occurredAt,
    affiliate: { id: r.affiliate.id, code: r.affiliate.code, name: r.affiliate.name },
    commissions: r.commissions
      .filter((c) => c.status !== 'CANCELLED')
      .map((c) => ({ affiliateId: c.affiliateId, level: c.level, amountKobo: c.amountKobo, status: c.status })),
    commissionKobo: commissionTotal(r.commissions),
    createdAt: r.createdAt,
  };
}

const PAGE = 50;

export async function listSales(merchantId: string, mode: Mode, f: { status?: ReferralStatus; affiliateId?: string; q?: string; page: number }) {
  const base: Prisma.ReferralWhereInput = { merchantId, mode, ...(f.affiliateId ? { affiliateId: f.affiliateId } : {}) };
  const where: Prisma.ReferralWhereInput = {
    ...base,
    ...(f.status ? { status: f.status } : {}),
    ...(f.q ? { OR: [{ orderRef: { contains: f.q, mode: 'insensitive' } }, { customerEmail: { contains: f.q, mode: 'insensitive' } }, { couponCode: { contains: f.q.toUpperCase() } }] } : {}),
  };
  const [rows, total, counts] = await Promise.all([
    db.referral.findMany({ where, include: referralInclude, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], skip: (f.page - 1) * PAGE, take: PAGE }),
    db.referral.count({ where }),
    db.referral.groupBy({ by: ['status'], where: base, _count: { _all: true } }),
  ]);
  return {
    sales: rows.map(referralView),
    total,
    page: f.page,
    pageSize: PAGE,
    counts: Object.fromEntries(REFERRAL_FILTERS.map((s) => [s, counts.find((c) => c.status === s)?._count._all ?? 0])),
  };
}

/** The numbers on the dashboard's overview (Affiliates tab), last 30 days where it says so. */
export async function affiliatesOverview(m: Merchant, mode: Mode) {
  const since = new Date(Date.now() - 30 * DAY_MS);
  // approved sales (part refunds taken off the amount); fully refunded ones don't count
  const sold: Prisma.ReferralWhereInput = { merchantId: m.id, mode, status: 'APPROVED', occurredAt: { gte: since } };
  const [program, people, clicks, sales, waiting, owed, available, top] = await Promise.all([
    db.affiliateProgram.findUnique({ where: { merchantId: m.id } }),
    db.affiliate.groupBy({ by: ['status'], where: { merchantId: m.id }, _count: { _all: true } }),
    db.affiliateClick.count({ where: { merchantId: m.id, mode, createdAt: { gte: since } } }),
    db.referral.aggregate({ where: sold, _count: { _all: true }, _sum: { amountKobo: true, refundedKobo: true } }),
    db.referral.count({ where: { merchantId: m.id, mode, status: 'PENDING_REVIEW' } }),
    db.commission.aggregate({ where: { merchantId: m.id, mode, status: { in: ['HELD', 'AVAILABLE', 'IN_PAYOUT'] } }, _sum: { amountKobo: true } }),
    db.commission.aggregate({ where: { merchantId: m.id, mode, status: 'AVAILABLE' }, _sum: { amountKobo: true } }),
    // best sellers: approved sales, refunds taken off (a few extra rows, then sorted on what's left)
    db.referral.groupBy({
      by: ['affiliateId'],
      where: sold,
      _count: { _all: true },
      _sum: { amountKobo: true, refundedKobo: true },
      orderBy: { _sum: { amountKobo: 'desc' } },
      take: 10,
    }),
  ]);
  const count = (s: string) => people.find((p) => p.status === s)?._count._all ?? 0;
  const best = top
    .map((t) => ({ affiliateId: t.affiliateId, sales: t._count._all, amountKobo: (t._sum.amountKobo ?? 0n) - (t._sum.refundedKobo ?? 0n) }))
    .sort((x, y) => (y.amountKobo > x.amountKobo ? 1 : y.amountKobo < x.amountKobo ? -1 : 0))
    .slice(0, 5);
  const names = best.length ? await db.affiliate.findMany({ where: { id: { in: best.map((t) => t.affiliateId) } }, select: { id: true, name: true, code: true } }) : [];
  return {
    affiliates: { active: count('ACTIVE'), pending: count('PENDING') },
    clicks,
    sales: { count: sales._count._all, amountKobo: (sales._sum.amountKobo ?? 0n) - (sales._sum.refundedKobo ?? 0n) },
    waitingReview: waiting,
    commission: { owedKobo: owed._sum.amountKobo ?? 0n, availableKobo: available._sum.amountKobo ?? 0n },
    nextPayout: program ? nextPayoutDay(new Date(), program.payoutSchedule) : null,
    top: best.map((t) => ({ ...names.find((n) => n.id === t.affiliateId), sales: t.sales, amountKobo: t.amountKobo })),
  };
}

/** The server API's view of a person (GET /v1/affiliates). */
export function apiAffiliate(m: Merchant, program: AffiliateProgram | null, a: Affiliate & { coupons: { code: string; active: boolean }[] }) {
  return {
    id: a.id,
    object: 'affiliate' as const,
    name: a.name,
    email: a.email,
    code: a.code,
    status: a.status,
    parentId: a.parentId,
    depth: a.depth,
    coupons: a.coupons.filter((c) => c.active).map((c) => c.code),
    links: { referral: referralLink(landingOf(m, program), a.code), short: shortLink(m.slug, a.code) },
    approvedAt: a.approvedAt,
    createdAt: a.createdAt,
  };
}

// ---------------------------------------------------------------- webhooks

function emitReferral(type: 'referral.created' | 'referral.approved' | 'referral.rejected' | 'referral.refunded', r: ReferralRow, extra = '') {
  return emitEvent({
    merchantId: r.merchantId,
    mode: r.mode,
    type,
    key: `${type}:${r.id}${extra ? `:${extra}` : ''}`,
    data: async () => apiReferral(await db.referral.findUniqueOrThrow({ where: { id: r.id }, include: referralInclude })),
  });
}

/**
 * affiliate.applied / affiliate.approved. People are the same in test and live, so the event goes
 * to the store's endpoints in both modes.
 */
export async function emitAffiliateEvent(type: 'affiliate.applied' | 'affiliate.approved', a: Affiliate, at: Date) {
  const m = await db.merchant.findUniqueOrThrow({ where: { id: a.merchantId } });
  const program = await db.affiliateProgram.findUnique({ where: { merchantId: a.merchantId } });
  for (const mode of ['TEST', 'LIVE'] as const) {
    if (mode === 'LIVE' && !m.liveEnabled) continue;
    await emitEvent({
      merchantId: a.merchantId,
      mode,
      type,
      key: `${type}:${a.id}:${at.getTime()}`,
      data: async () => apiAffiliate(m, program, await db.affiliate.findUniqueOrThrow({ where: { id: a.id }, include: { coupons: { select: { code: true, active: true } } } })),
    });
  }
}
```
