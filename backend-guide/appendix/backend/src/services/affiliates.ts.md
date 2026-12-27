# backend/src/services/affiliates.ts

Copy this file to `project/backend/src/services/affiliates.ts`. 510 lines. Generated from the real code: do not edit here.

```ts
import type { Affiliate, AffiliateProgram, AffiliateStatus, Merchant, Mode, Prisma } from '@prisma/client';
import { config } from '../config';
import { db, isUniqueError } from '../db';
import { AppError, badRequest, conflict, notFound } from '../lib/errors';
import { formatBps, formatMoney } from '../lib/format';
import { sha256 } from '../lib/crypto';
import { notify } from './notifications';
import { couponView, emitAffiliateEvent, ensureDefaultCoupon, listSales, shortLink } from './referrals';
import {
  actionsFor,
  canMoveUnder,
  CODE_RE,
  codeCandidates,
  MAX_TOTAL_BPS,
  nextStatus,
  normalizeCode,
  placeUnder,
  rebase,
  type AffiliateAction,
} from './affiliate-math';

/*
 * Affiliates (a standalone product): people who sell for a store and earn commission.
 *
 * - They join on a page we host, /join/<store-slug> (or /join/<store-slug>?by=<code>, a recruit
 *   link from another affiliate when the program is nested). Their email is checked with a code.
 * - The store approves them (or the program approves everyone), pauses, removes, sets a person's
 *   own rate and moves people to another upline.
 * - The tree: parentId plus ancestorIds (upline, nearest first). A person's recruits stay under
 *   them when they are paused or removed; their level is skipped when commission is worked out.
 */

/** Link codes a person can't take: they would read like part of PennyVault, not like someone's name. */
const RESERVED = new Set(['admin', 'api', 'join', 'partners', 'pennyvault', 'store', 'support', 'help', 'test', 'www']);
export const isReservedCode = (code: string): boolean => RESERVED.has(code);

export const codeIssue = (code: string): string | null =>
  !CODE_RE.test(code) ? 'Use 3 to 30 letters, numbers, - or _, starting with a letter or number.' : RESERVED.has(code) ? 'That code is reserved. Choose another.' : null;

// ---------------------------------------------------------------- links

/** Where a referral link points: the program's landing page, else the store's first website. */
export function landingOf(merchant: Pick<Merchant, 'allowedDomains'>, program: Pick<AffiliateProgram, 'landingUrl'> | null): string | null {
  return program?.landingUrl ?? merchant.allowedDomains[0] ?? null;
}

export function referralLink(landing: string | null, code: string): string | null {
  if (!landing) return null;
  const u = new URL(landing);
  u.searchParams.set('ref', code);
  return u.toString();
}

export const joinLink = (slug: string, by?: string): string => `${config.CHECKOUT_URL}/join/${slug}${by ? `?by=${encodeURIComponent(by)}` : ''}`;
const dashboardLink = () => `${config.MERCHANT_APP_URL}/dashboard/affiliates`;

// ---------------------------------------------------------------- what the program pays, in words

type ProgramTerms = Pick<AffiliateProgram, 'commissionType' | 'commissionBps' | 'commissionKobo' | 'structure' | 'levels' | 'levelBps' | 'levelKobo'>;

export function commissionText(p: ProgramTerms, currency: string): string {
  if (p.commissionType === 'FIXED') return `${formatMoney(p.commissionKobo, currency)} for every sale you make`;
  return `${formatBps(p.commissionBps)} of every sale you make`;
}

/** "Your recruits' sales: 2% (level 2), 1% (level 3)", or null for a direct program. */
export function uplineText(p: ProgramTerms, currency: string): string | null {
  if (p.structure !== 'NESTED' || p.levels < 2) return null;
  const parts: string[] = [];
  for (let i = 0; i < p.levels - 1; i++) {
    const rate = p.commissionType === 'FIXED' ? formatMoney(p.levelKobo[i] ?? 0n, currency) : formatBps(p.levelBps[i] ?? 0);
    parts.push(i === 0 ? `${rate} on sales by people you recruit` : `${rate} on sales ${i + 1} levels down`);
  }
  return parts.join(', ');
}

// ---------------------------------------------------------------- the join page

export type StoreWithProgram = Merchant & { affiliateProgram: AffiliateProgram | null };

/** The store behind /join/<slug>, if its program takes applications. */
export async function joiningStore(slug: string): Promise<StoreWithProgram & { affiliateProgram: AffiliateProgram }> {
  const m = await db.merchant.findUnique({ where: { slug: slug.toLowerCase() }, include: { affiliateProgram: true } });
  if (!m || !m.affiliateProgram || !m.enabledProducts.includes('affiliates') || m.status === 'SUSPENDED') throw notFound('Partner program');
  return m as StoreWithProgram & { affiliateProgram: AffiliateProgram };
}

/** What the public join page shows. */
export async function joinPage(slug: string, by?: string, invite?: { email: string } | null) {
  const m = await joiningStore(slug);
  const p = m.affiliateProgram;
  const recruiter = by && p.structure === 'NESTED' ? await recruiterFor(m.id, by) : null;
  return {
    store: { name: m.businessName, slug: m.slug, logoUrl: m.logoUrl, website: m.allowedDomains[0] ?? null },
    program: {
      name: p.programName,
      commission: commissionText(p, m.currency),
      upline: uplineText(p, m.currency),
      structure: p.structure,
      approval: p.approval,
      cookieDays: p.cookieDays,
      holdDays: p.holdDays,
      payoutSchedule: p.payoutSchedule,
      minPayout: p.minPayoutKobo > 0n ? formatMoney(p.minPayoutKobo, m.currency) : null,
      terms: p.terms,
    },
    open: !p.paused,
    recruiter: recruiter ? { name: recruiter.name.split(/\s+/)[0], code: recruiter.code } : null,
    invitedEmail: invite?.email ?? null,
  };
}

/** The person whose recruit link was used, if they can still recruit. */
async function recruiterFor(merchantId: string, by: string): Promise<Affiliate | null> {
  const code = normalizeCode(by);
  if (!CODE_RE.test(code)) return null;
  const a = await db.affiliate.findUnique({ where: { merchantId_code: { merchantId, code } } });
  return a && a.status === 'ACTIVE' ? a : null;
}

/** A free link code: the one they asked for, else one made from their name. */
async function freeCode(merchantId: string, name: string, wanted?: string | null): Promise<string> {
  if (wanted) {
    const code = normalizeCode(wanted);
    const issue = codeIssue(code);
    if (issue) throw badRequest('validation_error', issue, { code: [issue] });
    const taken = await db.affiliate.findUnique({ where: { merchantId_code: { merchantId, code } }, select: { id: true } });
    if (taken) throw conflict('code_taken', `Someone already uses "${code}". Choose another code.`);
    return code;
  }
  const tries = codeCandidates(name, 12).filter((c) => !RESERVED.has(c));
  const used = new Set((await db.affiliate.findMany({ where: { merchantId, code: { in: tries } }, select: { code: true } })).map((a) => a.code));
  return tries.find((c) => !used.has(c)) ?? `${tries[0].slice(0, 20)}${Date.now().toString(36).slice(-5)}`;
}

export interface Application {
  name: string;
  email: string;
  phone: string | null;
  promoteWhere: string | null;
  code: string | null; // the link code they would like
  by: string | null; // recruit link code
  invited: boolean; // came from the store's own invite for this email: approved at once
}

const testFlag = (m: Merchant): Mode => (m.liveEnabled ? 'LIVE' : 'TEST');

/** Someone filled in the join form and proved their email. */
export async function applyToJoin(m: StoreWithProgram & { affiliateProgram: AffiliateProgram }, a: Application) {
  const p = m.affiliateProgram;
  if (p.paused) throw new AppError(409, 'program_paused', `${m.businessName} isn't taking new partners right now.`);

  const existing = await db.affiliate.findUnique({ where: { merchantId_email: { merchantId: m.id, email: a.email } } });
  if (existing && existing.status === 'REMOVED') throw new AppError(403, 'removed', `You can't rejoin this program. Contact ${m.businessName} if you think this is a mistake.`);
  if (existing && existing.status !== 'REJECTED') {
    throw conflict('already_joined', existing.status === 'PENDING' ? 'You have already applied. The store will email you when they decide.' : "You're already a partner of this store.");
  }

  const parent = a.by && p.structure === 'NESTED' ? await recruiterFor(m.id, a.by) : null;
  const status: AffiliateStatus = p.approval === 'AUTO' || a.invited ? 'ACTIVE' : 'PENDING';
  const now = new Date();
  const fields = {
    name: a.name,
    phone: a.phone,
    promoteWhere: a.promoteWhere,
    status,
    emailVerifiedAt: now,
    approvedAt: status === 'ACTIVE' ? now : null,
  };

  let affiliate: Affiliate;
  if (existing) {
    // A rejected applicant applying again: same person and code, fresh answers.
    affiliate = await db.affiliate.update({ where: { id: existing.id }, data: fields });
  } else {
    const tree = placeUnder(parent);
    affiliate = await createWithCode(m.id, a, { ...fields, ...tree });
  }

  if (affiliate.status === 'ACTIVE') await ensureDefaultCoupon(affiliate);
  await announceApplication(m, affiliate, parent, now);
  await emitAffiliateEvent('affiliate.applied', affiliate, now);
  if (affiliate.status === 'ACTIVE') await emitAffiliateEvent('affiliate.approved', affiliate, now);
  return affiliate;
}

/** Create, picking another generated code if two people got the same one at the same moment. */
async function createWithCode(merchantId: string, a: Application, data: Omit<Prisma.AffiliateUncheckedCreateInput, 'merchantId' | 'email' | 'code'>): Promise<Affiliate> {
  for (let attempt = 0; ; attempt++) {
    const code = await freeCode(merchantId, a.name, attempt === 0 ? a.code : null);
    try {
      return await db.affiliate.create({ data: { ...data, merchantId, email: a.email, code } });
    } catch (e) {
      if (!isUniqueError(e) || attempt >= 2) throw e;
      if (a.code) throw conflict('code_taken', `Someone already uses "${a.code}". Choose another code.`);
    }
  }
}

async function announceApplication(m: StoreWithProgram & { affiliateProgram: AffiliateProgram }, a: Affiliate, parent: Affiliate | null, now: Date) {
  const mode = testFlag(m);
  const key = `${a.id}:${now.getTime()}`;
  const active = a.status === 'ACTIVE';
  await notify({
    mode,
    channel: 'EMAIL',
    to: m.email,
    template: 'merchant_affiliate_applied',
    data: { store: m.businessName, name: a.name, email: a.email, promote: a.promoteWhere ?? '', joined: active ? 'yes' : '', recruiter: parent?.name ?? '', link: dashboardLink() },
    dedupeKey: `aff-applied:${key}`,
  });
  if (active) await sendWelcome(m, a, `aff-welcome:${key}`);
  else {
    await notify({
      mode,
      channel: 'EMAIL',
      to: a.email,
      template: 'affiliate_applied',
      data: { name: firstName(a.name), store: m.businessName, program: m.affiliateProgram.programName },
      dedupeKey: `aff-ack:${key}`,
    });
  }
  if (parent && active) await tellRecruiter(m, parent, a, key);
}

const firstName = (name: string) => name.trim().split(/\s+/)[0];

export async function sendWelcome(m: StoreWithProgram & { affiliateProgram: AffiliateProgram }, a: Affiliate, dedupeKey: string) {
  const p = m.affiliateProgram;
  const link = referralLink(landingOf(m, p), a.code);
  await notify({
    mode: testFlag(m),
    channel: 'EMAIL',
    to: a.email,
    template: 'affiliate_approved',
    data: {
      name: firstName(a.name),
      store: m.businessName,
      program: p.programName,
      code: a.code,
      link: link ?? '',
      recruit: p.structure === 'NESTED' ? joinLink(m.slug, a.code) : '',
      commission: commissionText(p, m.currency),
      upline: uplineText(p, m.currency) ?? '',
      portal: `${config.CHECKOUT_URL}/partners`,
    },
    dedupeKey,
  });
}

async function tellRecruiter(m: Merchant, parent: Affiliate, recruit: Affiliate, key: string) {
  if (parent.status !== 'ACTIVE') return;
  await notify({
    mode: testFlag(m),
    channel: 'EMAIL',
    to: parent.email,
    template: 'affiliate_new_recruit',
    data: { name: firstName(parent.name), recruit: recruit.name, store: m.businessName },
    dedupeKey: `aff-recruit:${key}`,
  });
}

// ---------------------------------------------------------------- the store's actions

export async function changeStatus(m: Merchant, id: string, action: AffiliateAction): Promise<Affiliate> {
  const a = await db.affiliate.findFirst({ where: { id, merchantId: m.id } });
  if (!a) throw notFound('Affiliate');
  const to = nextStatus(a.status, action);
  if (!to) throw badRequest('invalid_status', `You can't ${action} someone who is ${a.status.toLowerCase()}.`);
  const now = new Date();
  const updated = await db.affiliate.update({
    where: { id: a.id },
    data: { status: to, ...(action === 'approve' ? { approvedAt: now } : {}) },
  });

  if (to === 'ACTIVE') await ensureDefaultCoupon(updated);
  if (action === 'approve') await emitAffiliateEvent('affiliate.approved', updated, now);

  const program = await db.affiliateProgram.findUnique({ where: { merchantId: m.id } });
  const key = `${a.id}:${action}:${now.getTime()}`;
  if (action === 'approve' && program) {
    await sendWelcome({ ...m, affiliateProgram: program }, updated, `aff-welcome:${key}`);
    const parent = updated.parentId ? await db.affiliate.findUnique({ where: { id: updated.parentId } }) : null;
    if (parent) await tellRecruiter(m, parent, updated, key);
  } else {
    await notify({
      mode: testFlag(m),
      channel: 'EMAIL',
      to: a.email,
      template: 'affiliate_status',
      data: { name: firstName(a.name), store: m.businessName, program: program?.programName ?? `${m.businessName} partners`, change: action },
      dedupeKey: `aff-status:${key}`,
    });
  }
  return updated;
}

/** Put someone under another upline (or directly under the store). Their whole downline moves with them. */
export async function moveUnder(merchantId: string, id: string, parentId: string | null): Promise<Affiliate> {
  const who = await db.affiliate.findFirst({ where: { id, merchantId } });
  if (!who) throw notFound('Affiliate');
  const to = parentId ? await db.affiliate.findFirst({ where: { id: parentId, merchantId } }) : null;
  if (parentId && !to) throw notFound('New upline');
  if (to && !['ACTIVE', 'PAUSED'].includes(to.status)) throw badRequest('invalid_upline', `${to.name} isn't an active partner, so they can't have recruits.`);
  if (!canMoveUnder(who, to)) throw badRequest('invalid_upline', `${who.name} can't be placed under ${to?.name ?? 'that person'}: they are in ${who.name}'s own team.`);

  const tree = placeUnder(to);
  const downline = await db.affiliate.findMany({ where: { merchantId, ancestorIds: { has: who.id } }, select: { id: true, ancestorIds: true, depth: true } });
  const ops = [
    db.affiliate.update({ where: { id: who.id }, data: tree }),
    ...downline.map((d) => db.affiliate.update({ where: { id: d.id }, data: rebase(d, who.id, tree.ancestorIds) })),
  ];
  const [moved] = await db.$transaction(ops);
  return moved;
}

/** The store invites someone by email: their link lets them skip approval. */
export async function inviteByEmail(m: Merchant, email: string, name: string | null, link: string) {
  const existing = await db.affiliate.findUnique({ where: { merchantId_email: { merchantId: m.id, email } } });
  if (existing && existing.status !== 'REJECTED') throw conflict('already_joined', `${email} is already in your program (${existing.status.toLowerCase()}).`);
  const program = await db.affiliateProgram.findUnique({ where: { merchantId: m.id } });
  await notify({
    mode: testFlag(m),
    channel: 'EMAIL',
    to: email,
    template: 'affiliate_invite',
    data: {
      name: name ? firstName(name) : '',
      store: m.businessName,
      program: program?.programName ?? `${m.businessName} partners`,
      commission: program ? commissionText(program, m.currency) : '',
      link,
    },
    dedupeKey: `aff-invite:${m.id}:${sha256(link).slice(0, 24)}`,
  });
}

// ---------------------------------------------------------------- the dashboard's lists

export interface AffiliateStats {
  clicks: number;
  sales: number;
  salesKobo: string;
  earnedKobo: string;
}

/** Clicks, approved sales (part refunds taken off) and commission earned (all levels) per person, in one mode. */
export async function statsFor(ids: string[], mode: Mode): Promise<Map<string, AffiliateStats>> {
  const out = new Map<string, AffiliateStats>(ids.map((id) => [id, { clicks: 0, sales: 0, salesKobo: '0', earnedKobo: '0' }]));
  if (!ids.length) return out;
  const [clicks, sales, earned] = await Promise.all([
    db.affiliateClick.groupBy({ by: ['affiliateId'], where: { affiliateId: { in: ids }, mode }, _count: { _all: true } }),
    db.referral.groupBy({ by: ['affiliateId'], where: { affiliateId: { in: ids }, mode, status: 'APPROVED' }, _count: { _all: true }, _sum: { amountKobo: true, refundedKobo: true } }),
    db.commission.groupBy({ by: ['affiliateId'], where: { affiliateId: { in: ids }, mode, status: { not: 'CANCELLED' } }, _sum: { amountKobo: true } }),
  ]);
  for (const c of clicks) out.get(c.affiliateId)!.clicks = c._count._all;
  for (const s of sales) {
    const row = out.get(s.affiliateId)!;
    row.sales = s._count._all;
    row.salesKobo = String((s._sum.amountKobo ?? 0n) - (s._sum.refundedKobo ?? 0n));
  }
  for (const e of earned) out.get(e.affiliateId)!.earnedKobo = String(e._sum.amountKobo ?? 0n);
  return out;
}

async function recruitCounts(ids: string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const rows = await db.affiliate.groupBy({ by: ['parentId'], where: { parentId: { in: ids }, status: { not: 'REJECTED' } }, _count: { _all: true } });
  return new Map(rows.map((r) => [r.parentId as string, r._count._all]));
}

export function affiliateView(a: Affiliate) {
  return {
    id: a.id,
    name: a.name,
    email: a.email,
    phone: a.phone,
    code: a.code,
    status: a.status,
    promoteWhere: a.promoteWhere,
    note: a.note,
    commissionBps: a.commissionBps,
    commissionKobo: a.commissionKobo === null ? null : String(a.commissionKobo),
    parentId: a.parentId,
    depth: a.depth,
    hasBank: Boolean(a.accountNumber),
    approvedAt: a.approvedAt,
    createdAt: a.createdAt,
  };
}

export const STATUS_FILTERS = ['ACTIVE', 'PENDING', 'PAUSED', 'REJECTED', 'REMOVED'] as const;
const PAGE = 50;

export async function listAffiliates(merchantId: string, mode: Mode, f: { status?: AffiliateStatus; q?: string; page: number }) {
  const where: Prisma.AffiliateWhereInput = {
    merchantId,
    ...(f.status ? { status: f.status } : { status: { notIn: ['REJECTED', 'REMOVED'] } }),
    ...(f.q
      ? { OR: [{ name: { contains: f.q, mode: 'insensitive' } }, { email: { contains: f.q, mode: 'insensitive' } }, { code: { contains: f.q.toLowerCase() } }] }
      : {}),
  };
  const [rows, total, counts] = await Promise.all([
    db.affiliate.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (f.page - 1) * PAGE, take: PAGE, include: { parent: { select: { id: true, name: true } } } }),
    db.affiliate.count({ where }),
    db.affiliate.groupBy({ by: ['status'], where: { merchantId }, _count: { _all: true } }),
  ]);
  const ids = rows.map((r) => r.id);
  const [stats, recruits] = await Promise.all([statsFor(ids, mode), recruitCounts(ids)]);
  return {
    affiliates: rows.map((r) => ({ ...affiliateView(r), parent: r.parent, recruits: recruits.get(r.id) ?? 0, stats: stats.get(r.id)! })),
    total,
    page: f.page,
    pageSize: PAGE,
    counts: Object.fromEntries(STATUS_FILTERS.map((s) => [s, counts.find((c) => c.status === s)?._count._all ?? 0])),
  };
}

/** One person: their upline, their recruits, how big their team is at each level, their numbers. */
export async function affiliateDetail(m: Merchant, mode: Mode, id: string) {
  const a = await db.affiliate.findFirst({ where: { id, merchantId: m.id } });
  if (!a) throw notFound('Affiliate');
  const [program, uplineRows, recruits, team, stats, coupons, sales] = await Promise.all([
    db.affiliateProgram.findUnique({ where: { merchantId: m.id } }),
    db.affiliate.findMany({ where: { id: { in: a.ancestorIds }, merchantId: m.id }, select: { id: true, name: true, code: true, status: true } }),
    db.affiliate.findMany({ where: { parentId: a.id, status: { not: 'REJECTED' } }, orderBy: { createdAt: 'asc' }, take: 200 }),
    db.affiliate.groupBy({ by: ['depth'], where: { merchantId: m.id, ancestorIds: { has: a.id }, status: { notIn: ['REJECTED', 'REMOVED'] } }, _count: { _all: true } }),
    statsFor([a.id], mode),
    db.affiliateCoupon.findMany({ where: { affiliateId: a.id }, orderBy: { createdAt: 'asc' } }),
    listSales(m.id, mode, { affiliateId: a.id, page: 1 }),
  ]);
  const byId = new Map(uplineRows.map((u) => [u.id, u]));
  const recruitCount = await recruitCounts(recruits.map((r) => r.id));
  return {
    affiliate: affiliateView(a),
    stats: stats.get(a.id)!,
    actions: actionsFor(a.status),
    upline: a.ancestorIds.map((uid) => byId.get(uid)).filter(Boolean),
    recruits: recruits.map((r) => ({ id: r.id, name: r.name, code: r.code, status: r.status, createdAt: r.createdAt, recruits: recruitCount.get(r.id) ?? 0 })),
    team: team.map((t) => ({ level: t.depth - a.depth, count: t._count._all })).sort((x, y) => x.level - y.level),
    links: {
      referral: referralLink(landingOf(m, program), a.code),
      short: shortLink(m.slug, a.code),
      recruit: program?.structure === 'NESTED' ? joinLink(m.slug, a.code) : null,
    },
    coupons: coupons.map(couponView),
    sales: sales.sales.slice(0, 10),
    salesTotal: sales.total,
  };
}

/** One level of the tree: the people directly under `parentId` (null = joined with the store). */
export async function treeLevel(merchantId: string, parentId: string | null) {
  const rows = await db.affiliate.findMany({
    where: { merchantId, parentId, status: { not: 'REJECTED' } },
    orderBy: { createdAt: 'asc' },
    take: 500,
    select: { id: true, name: true, code: true, status: true },
  });
  const counts = await recruitCounts(rows.map((r) => r.id));
  // Removed people stay in the tree only while they still have recruits under them.
  return rows.filter((r) => r.status !== 'REMOVED' || counts.get(r.id)).map((r) => ({ ...r, recruits: counts.get(r.id) ?? 0 }));
}

/** The store's own rate for one person (null = the program rate). */
export function rateLabel(p: ProgramTerms, a: Pick<Affiliate, 'commissionBps' | 'commissionKobo'>, currency: string): string {
  if (p.commissionType === 'FIXED') return formatMoney(a.commissionKobo ?? p.commissionKobo, currency);
  return formatBps(a.commissionBps ?? p.commissionBps);
}

/**
 * The store sets one person's own rate (null = back to the program rate) and its private note.
 * Only the field that matches the program's commission type is kept. Their upline levels still
 * earn the program's level rates; an own rate only changes what this person earns on their sales.
 */
export async function updateAffiliate(
  merchantId: string,
  id: string,
  change: { commissionBps?: number | null; commissionKobo?: bigint | null; note?: string | null },
): Promise<{ before: Affiliate; after: Affiliate }> {
  const a = await db.affiliate.findFirst({ where: { id, merchantId } });
  if (!a) throw notFound('Affiliate');
  const program = await db.affiliateProgram.findUnique({ where: { merchantId } });
  if (!program) throw badRequest('no_program', 'Set up your partner program first.');
  const fixed = program.commissionType === 'FIXED';

  const data: Prisma.AffiliateUpdateInput = {};
  if (change.note !== undefined) data.note = change.note || null;
  if (fixed && change.commissionKobo !== undefined) {
    if (change.commissionKobo !== null && change.commissionKobo <= 0n) throw badRequest('validation_error', 'Enter an amount above zero.', { commissionKobo: ['Enter an amount above zero'] });
    data.commissionKobo = change.commissionKobo;
    data.commissionBps = null;
  }
  if (!fixed && change.commissionBps !== undefined) {
    const bps = change.commissionBps;
    if (bps !== null) {
      // the same ceiling as the program: this person's rate plus every upline level
      const upline = program.structure === 'NESTED' ? program.levelBps.reduce((s, b) => s + b, 0) : 0;
      if (bps <= 0 || bps + upline > MAX_TOTAL_BPS) {
        const msg = `Use a rate above 0% that keeps every level together at ${MAX_TOTAL_BPS / 100}% or less.`;
        throw badRequest('validation_error', msg, { commissionBps: [msg] });
      }
    }
    data.commissionBps = bps;
    data.commissionKobo = null;
  }
  const after = await db.affiliate.update({ where: { id: a.id }, data });
  return { before: a, after };
}
```
