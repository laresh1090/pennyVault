# backend/src/services/partner-portal.ts

Copy this file to `project/backend/src/services/partner-portal.ts`. 359 lines. Generated from the real code: do not edit here.

```ts
import type { Affiliate, AffiliateProgram, Merchant, Mode, Prisma } from '@prisma/client';
import { config } from '../config';
import { db } from '../db';
import { audit } from '../lib/audit';
import { badRequest, notFound } from '../lib/errors';
import { resolveAccountName } from '../lib/banks';
import { notify } from './notifications';
import { commissionText, joinLink, landingOf, referralLink, statsFor, uplineText, type AffiliateStats } from './affiliates';
import { shortLink } from './referrals';
import { nextPayoutDay } from './affiliate-math';
import { partnerStatement } from './affiliate-payouts';

/*
 * The partner portal (/partners on the checkout site, milestone A4): one sign-in for everyone who
 * promotes a store, across every store they promote. A partner is an email; each store they joined
 * is one Affiliate row ("membership"). Rejected applications are not shown.
 *
 * Numbers are for the store's current mode: live once the store is live, else test (a "Test" badge
 * in the portal). Partners see their own sales with the order number; sales by their team show only
 * who made them, the amount and what the partner earned. Buyers' emails are never shown.
 */

type Store = Pick<Merchant, 'id' | 'slug' | 'businessName' | 'logoUrl' | 'currency' | 'liveEnabled' | 'allowedDomains'>;
type Membership = Affiliate & { merchant: Store & { affiliateProgram: AffiliateProgram | null } };

const storeSelect = {
  id: true,
  slug: true,
  businessName: true,
  logoUrl: true,
  currency: true,
  liveEnabled: true,
  allowedDomains: true,
  affiliateProgram: true,
} satisfies Prisma.MerchantSelect;

const SHOWN = { notIn: ['REJECTED'] } satisfies Prisma.EnumAffiliateStatusFilter;

/** Every store this email promotes (or one store's, the portal opened from that store's site). */
export async function memberships(email: string, store?: string): Promise<Membership[]> {
  return db.affiliate.findMany({
    where: { email, status: SHOWN, ...(store ? { merchant: { slug: store } } : {}) },
    include: { merchant: { select: storeSelect } },
    orderBy: { createdAt: 'asc' },
  });
}

async function membership(email: string, id: string): Promise<Membership> {
  const a = await db.affiliate.findFirst({ where: { id, email, status: SHOWN }, include: { merchant: { select: storeSelect } } });
  if (!a) throw notFound('Store');
  return a;
}

const modeOf = (a: Membership): Mode => (a.merchant.liveEnabled ? 'LIVE' : 'TEST');
const linksOn = (a: Affiliate) => a.status === 'ACTIVE' || a.status === 'PAUSED';

// ---------------------------------------------------------------- money

export interface Earnings {
  heldKobo: bigint;
  availableKobo: bigint;
  inPayoutKobo: bigint;
  paidKobo: bigint;
}

const ZERO = (): Earnings => ({ heldKobo: 0n, availableKobo: 0n, inPayoutKobo: 0n, paidKobo: 0n });

/** Commission per person by state, in one mode. Refund adjustments (negative rows) are included. */
async function earningsFor(ids: string[], mode: Mode): Promise<Map<string, Earnings>> {
  const out = new Map(ids.map((id) => [id, ZERO()]));
  if (!ids.length) return out;
  const rows = await db.commission.groupBy({ by: ['affiliateId', 'status'], where: { affiliateId: { in: ids }, mode, status: { not: 'CANCELLED' } }, _sum: { amountKobo: true } });
  for (const r of rows) {
    const e = out.get(r.affiliateId)!;
    const n = r._sum.amountKobo ?? 0n;
    if (r.status === 'HELD') e.heldKobo += n;
    else if (r.status === 'AVAILABLE') e.availableKobo += n;
    else if (r.status === 'IN_PAYOUT') e.inPayoutKobo += n;
    else if (r.status === 'PAID') e.paidKobo += n;
  }
  return out;
}

const storeView = (m: Store) => ({ name: m.businessName, slug: m.slug, logoUrl: m.logoUrl, website: m.allowedDomains[0] ?? null, currency: m.currency });

/** The portal's first page: who they are and every store they promote, with the money at a glance. */
export async function partnerHome(email: string, store?: string) {
  const rows = await memberships(email, store);
  const byMode = new Map<Mode, string[]>();
  for (const a of rows) byMode.set(modeOf(a), [...(byMode.get(modeOf(a)) ?? []), a.id]);
  const earnings = new Map<string, Earnings>();
  const stats = new Map<string, AffiliateStats>();
  for (const [mode, ids] of byMode) {
    const [e, s] = await Promise.all([earningsFor(ids, mode), statsFor(ids, mode)]);
    e.forEach((v, k) => earnings.set(k, v));
    s.forEach((v, k) => stats.set(k, v));
  }
  return {
    email,
    name: rows.at(-1)?.name ?? null,
    stores: rows.map((a) => ({
      id: a.id,
      status: a.status,
      code: a.code,
      mode: modeOf(a),
      store: storeView(a.merchant),
      earnings: earnings.get(a.id) ?? ZERO(),
      stats: stats.get(a.id) ?? { clicks: 0, sales: 0, salesKobo: '0', earnedKobo: '0' },
    })),
  };
}

// ---------------------------------------------------------------- one store

const last4 = (n: string | null) => (n ? n.slice(-4) : null);

/** Everything about one store they promote: terms, links, coupons, numbers, team, payouts, bank. */
export async function partnerStore(email: string, id: string) {
  const a = await membership(email, id);
  const m = a.merchant;
  const p = m.affiliateProgram;
  const mode = modeOf(a);
  const links = linksOn(a);

  const [stats, earnings, nextHeld, coupons, payouts, team, sales] = await Promise.all([
    statsFor([a.id], mode),
    earningsFor([a.id], mode),
    db.commission.findFirst({ where: { affiliateId: a.id, mode, status: 'HELD', amountKobo: { gt: 0 } }, orderBy: { availableAt: 'asc' }, select: { availableAt: true } }),
    links ? db.affiliateCoupon.findMany({ where: { affiliateId: a.id, active: true }, orderBy: { createdAt: 'asc' }, select: { code: true, discount: true } }) : [],
    payoutsOf(a.id, mode),
    p?.structure === 'NESTED' ? teamOf(a, p, mode) : null,
    partnerSales(email, a.id, 1),
  ]);

  // Their own rate, if the store set one, else the program's.
  const terms = p ? { ...p, commissionBps: a.commissionBps ?? p.commissionBps, commissionKobo: a.commissionKobo ?? p.commissionKobo } : null;
  return {
    id: a.id,
    status: a.status,
    code: a.code,
    name: a.name,
    joinedAt: a.createdAt,
    mode,
    store: { ...storeView(m), domains: m.allowedDomains },
    program: p
      ? {
          name: p.programName,
          commission: commissionText(terms!, m.currency),
          upline: uplineText(p, m.currency),
          structure: p.structure,
          cookieDays: p.cookieDays,
          holdDays: p.holdDays,
          payoutSchedule: p.payoutSchedule,
          minPayoutKobo: p.minPayoutKobo,
          taxBps: p.taxBps,
          terms: p.terms,
          paused: p.paused,
        }
      : null,
    links: links
      ? {
          referral: referralLink(landingOf(m, p), a.code),
          short: shortLink(m.slug, a.code),
          recruit: p?.structure === 'NESTED' && a.status === 'ACTIVE' ? joinLink(m.slug, a.code) : null,
        }
      : null,
    coupons,
    stats: stats.get(a.id)!,
    earnings: { ...earnings.get(a.id)!, nextReleaseAt: nextHeld?.availableAt ?? null },
    nextPayoutOn: p ? nextPayoutDay(new Date(), p.payoutSchedule).toISOString().slice(0, 10) : null,
    bank: a.accountNumber ? { bankName: a.bankName, accountLast4: last4(a.accountNumber), accountName: a.accountName } : null,
    team,
    payouts,
    sales,
  };
}

/** Paid and sent payouts (drafts the store hasn't sent yet are not shown). */
async function payoutsOf(affiliateId: string, mode: Mode) {
  const items = await db.affiliatePayoutItem.findMany({
    where: { affiliateId, status: { not: 'REMOVED' }, payout: { mode, status: { notIn: ['DRAFT', 'CANCELLED'] } } },
    include: { payout: { select: { method: true, periodEnd: true } } },
    orderBy: { createdAt: 'desc' },
    take: 24,
  });
  return items.map((i) => ({
    id: i.id,
    grossKobo: i.grossKobo,
    taxKobo: i.taxKobo,
    amountKobo: i.amountKobo,
    status: i.status,
    method: i.payout.method,
    periodEnd: i.payout.periodEnd,
    bankName: i.bankName,
    accountLast4: last4(i.accountNumber),
    failureReason: i.status === 'FAILED' ? i.failureReason : null,
    paidAt: i.paidAt,
    createdAt: i.createdAt,
  }));
}

/**
 * Their team in a nested program: the people they recruited by name, and every level below as
 * a head count plus what they earned from that level. Level 1 = their recruits (commission level 2).
 */
async function teamOf(a: Affiliate, p: AffiliateProgram, mode: Mode) {
  const live = { notIn: ['REJECTED', 'REMOVED'] } satisfies Prisma.EnumAffiliateStatusFilter;
  const [recruits, depths, byLevel] = await Promise.all([
    db.affiliate.findMany({ where: { parentId: a.id, status: live }, orderBy: { createdAt: 'asc' }, take: 200, select: { id: true, name: true, status: true, createdAt: true } }),
    db.affiliate.groupBy({ by: ['depth'], where: { merchantId: a.merchantId, ancestorIds: { has: a.id }, status: live }, _count: { _all: true } }),
    db.commission.groupBy({ by: ['level'], where: { affiliateId: a.id, mode, level: { gt: 1 }, status: { not: 'CANCELLED' } }, _sum: { amountKobo: true } }),
  ]);
  const ids = recruits.map((r) => r.id);
  // What each direct recruit's sales earned them (level 2 rows), and how many people each has.
  const [fromRecruit, theirTeams] = await Promise.all([
    ids.length
      ? db.commission.findMany({
          where: { affiliateId: a.id, mode, level: 2, status: { not: 'CANCELLED' }, referral: { affiliateId: { in: ids } } },
          select: { amountKobo: true, referral: { select: { affiliateId: true } } },
        })
      : [],
    ids.length ? db.affiliate.groupBy({ by: ['parentId'], where: { parentId: { in: ids }, status: live }, _count: { _all: true } }) : [],
  ]);
  const earned = new Map<string, bigint>();
  for (const c of fromRecruit) earned.set(c.referral.affiliateId, (earned.get(c.referral.affiliateId) ?? 0n) + c.amountKobo);
  const teamSize = new Map(theirTeams.map((t) => [t.parentId as string, t._count._all]));
  const earnedAt = new Map(byLevel.map((l) => [l.level, l._sum.amountKobo ?? 0n]));
  const people = new Map(depths.map((d) => [d.depth - a.depth, d._count._all]));
  const deepest = Math.max(0, ...people.keys());

  return {
    recruits: recruits.map((r) => ({ name: r.name, status: r.status, joinedAt: r.createdAt, team: teamSize.get(r.id) ?? 0, earnedKobo: earned.get(r.id) ?? 0n })),
    levels: Array.from({ length: deepest }, (_, i) => i + 1).map((level) => ({
      level,
      people: people.get(level) ?? 0,
      earns: level + 1 <= p.levels,
      earnedKobo: earnedAt.get(level + 1) ?? 0n,
    })),
  };
}

// ---------------------------------------------------------------- sales

const SALES_PAGE = 20;

/** Sales that earned (or may earn) this person something: their own, and their team's. */
/** Their year with one store (E2): each payout with what they earned, the tax kept back and what was paid. */
export async function partnerTaxStatement(email: string, id: string, year: number) {
  const a = await membership(email, id);
  return { ...(await partnerStatement(a.id, modeOf(a), year)), currency: a.merchant.currency, store: a.merchant.businessName, name: a.name };
}

export async function partnerSales(email: string, id: string, page: number) {
  const a = await db.affiliate.findFirst({ where: { id, email, status: SHOWN }, include: { merchant: { select: { liveEnabled: true } } } });
  if (!a) throw notFound('Store');
  const mode: Mode = a.merchant.liveEnabled ? 'LIVE' : 'TEST';
  const where: Prisma.ReferralWhereInput = { merchantId: a.merchantId, mode, OR: [{ affiliateId: a.id }, { commissions: { some: { affiliateId: a.id } } }] };
  const [rows, total] = await Promise.all([
    db.referral.findMany({
      where,
      include: {
        affiliate: { select: { id: true, name: true } },
        commissions: { where: { affiliateId: a.id }, select: { level: true, amountKobo: true, status: true, availableAt: true, adjustsId: true } },
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * SALES_PAGE,
      take: SALES_PAGE,
    }),
    db.referral.count({ where }),
  ]);
  return {
    sales: rows.map((r) => {
      const own = r.affiliateId === a.id;
      const base = r.commissions.find((c) => !c.adjustsId);
      return {
        id: r.id,
        own,
        // the order number is the store's business with the seller: only shown for their own sales
        orderRef: own ? r.orderRef : null,
        by: own ? null : r.affiliate.name.split(/\s+/)[0],
        level: base?.level ?? 1,
        status: r.status,
        amountKobo: r.amountKobo,
        refundedKobo: r.refundedKobo,
        currency: r.currency,
        occurredAt: r.occurredAt,
        commissionKobo: r.commissions.filter((c) => c.status !== 'CANCELLED').reduce((n, c) => n + c.amountKobo, 0n),
        commissionStatus: base?.status ?? null,
        availableAt: base?.availableAt ?? null,
      };
    }),
    total,
    page,
    pageSize: SALES_PAGE,
  };
}

// ---------------------------------------------------------------- bank details

export interface BankInput {
  bankCode: string;
  bankName?: string;
  accountNumber: string;
  accountName?: string;
  /** use this account for every store they promote in the same currency */
  everyStore: boolean;
}

/**
 * Save the account commission is paid into. The caller has checked a fresh emailed code. The
 * store's Paystack transfer recipient is made again at the next payout (cleared here), and the
 * partner is emailed so a stolen session can't quietly redirect their money.
 */
export async function savePartnerBank(email: string, id: string, input: BankInput, ip?: string) {
  const a = await membership(email, id);
  if (a.status === 'PENDING') throw badRequest('not_active', 'You can add bank details once the store approves you.');
  const currency = a.merchant.currency;
  const resolved = await resolveAccountName(currency, input.accountNumber, input.bankCode);
  const accountName = resolved ?? input.accountName;
  if (!accountName) throw badRequest('validation_error', 'Enter the account name exactly as your bank shows it.', { accountName: ['Enter the account name'] });

  const targets = input.everyStore
    ? (await memberships(email)).filter((m) => m.merchant.currency === currency && m.status !== 'PENDING')
    : [a];
  const data = {
    bankCode: input.bankCode,
    bankName: input.bankName ?? null,
    accountNumber: input.accountNumber,
    accountName,
    recipientTest: null,
    recipientLive: null,
  };
  await db.affiliate.updateMany({ where: { id: { in: targets.map((t) => t.id) }, email }, data });
  for (const t of targets) {
    await audit({
      actorType: 'AFFILIATE',
      actorId: t.id,
      merchantId: t.merchantId,
      action: 'affiliate.bank.update',
      targetType: 'affiliate',
      targetId: t.id,
      before: { accountLast4: last4(t.accountNumber), bankCode: t.bankCode },
      after: { accountLast4: last4(input.accountNumber), bankCode: input.bankCode },
      ip,
    });
  }

  const account = `${input.bankName ?? 'your bank'} account ending ${last4(input.accountNumber)} (${accountName})`;
  await notify({
    mode: targets.some((t) => t.merchant.liveEnabled) ? 'LIVE' : 'TEST',
    channel: 'EMAIL',
    to: email,
    template: 'partner_bank_changed',
    data: { name: a.name.split(/\s+/)[0], stores: targets.map((t) => t.merchant.businessName).join(', '), account, link: `${config.CHECKOUT_URL}/partners` },
    dedupeKey: `partner-bank:${a.id}:${Date.now()}`,
  });
  return { bank: { bankName: data.bankName, accountLast4: last4(input.accountNumber), accountName }, stores: targets.length };
}
```
