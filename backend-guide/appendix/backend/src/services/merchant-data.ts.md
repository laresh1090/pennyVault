# backend/src/services/merchant-data.ts

Copy this file to `project/backend/src/services/merchant-data.ts`. 589 lines. Generated from the real code: do not edit here.

```ts
/*
 * What the merchant dashboard reads: overview numbers, plans, customers, payments and the activity
 * feed. Every query here takes a Scope (merchantId + mode) and filters by BOTH, so one store can
 * never see another store's rows, and test data never mixes with live data.
 *
 * Money: plan balances use Installment.amountKobo (price + markup, what the plan is worth to the
 * store). Payments use Transaction amounts (what the card was charged, convenience fee included).
 */

import type { InstallmentStatus, Mode, PlanStatus, Prisma, Transaction, TxnKind, TxnStatus } from '@prisma/client';
import { db } from '../db';
import { addDays, formatDay, today } from '../lib/dates';
import { formatMoney } from '../lib/format';
import { INSTALLMENT_UNPAID, PLAN_OPEN } from './plan-state';
import { offlineMethodOf, voidDeadline } from './offline-rules';

export interface Scope {
  merchantId: string;
  mode: Mode;
}

export const PAGE_SIZE = 25;

const unpaid = [...INSTALLMENT_UNPAID] as InstallmentStatus[];
const open = [...PLAN_OPEN] as PlanStatus[];
/** payments that brought money in (some may have been refunded since) */
export const PAID_STATUSES: TxnStatus[] = ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'];

const fullName = (c: { firstName: string; lastName: string }) => `${c.firstName} ${c.lastName}`.trim();
const dayOrNull = (d: Date | null) => (d ? formatDay(d) : null);

/** "ada buyer" → every word must match a name, email or phone. */
function customerSearch(q: string): Prisma.CustomerWhereInput[] {
  return q
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5)
    .map((w) => ({
      OR: [
        { firstName: { contains: w, mode: 'insensitive' } },
        { lastName: { contains: w, mode: 'insensitive' } },
        { email: { contains: w, mode: 'insensitive' } },
        { phone: { contains: w } },
      ],
    }));
}

// ---------------------------------------------------------------- overview

/**
 * Card checks (the small refunded payment a buyer makes to save a new card in the portal) are
 * PennyVault's own money, never the store's: they stay out of every number and list here.
 */
const STORE_KINDS: Prisma.TransactionWhereInput = { kind: { not: 'CARD_CHECK' } };

export async function overview(s: Scope, currency: string) {
  const now = today();
  const scopePlan = { merchantId: s.merchantId, mode: s.mode };
  const openInstallments: Prisma.InstallmentWhereInput = { status: { in: unpaid }, plan: { ...scopePlan, status: { in: open } } };

  const [paid, byStatus, outstanding, due30, upcoming, needsReview, activity] = await Promise.all([
    db.transaction.aggregate({
      where: { ...scopePlan, ...STORE_KINDS, status: { in: PAID_STATUSES } },
      _sum: { amountKobo: true, paystackFeeKobo: true, pvFeeKobo: true, merchantNetKobo: true, refundedKobo: true },
      _count: { _all: true },
    }),
    db.plan.groupBy({ by: ['status'], where: scopePlan, _count: { _all: true } }),
    db.installment.aggregate({ where: openInstallments, _sum: { amountKobo: true, lateFeeKobo: true } }),
    db.installment.aggregate({ where: { ...openInstallments, dueDate: { lte: addDays(now, 30) } }, _sum: { amountKobo: true, lateFeeKobo: true } }),
    db.installment.findMany({
      where: openInstallments,
      orderBy: [{ dueDate: 'asc' }, { sequence: 'asc' }],
      take: 6,
      include: { plan: { select: { id: true, itemName: true, tenure: true, customer: { select: { firstName: true, lastName: true } } } } },
    }),
    db.transaction.count({ where: { ...scopePlan, ...STORE_KINDS, needsReview: true } }),
    recentActivity(s, currency, { take: 8 }),
  ]);

  const count = (st: PlanStatus) => byStatus.find((b) => b.status === st)?._count._all ?? 0;
  const sum = (v: bigint | null | undefined) => v ?? 0n;
  return {
    collectedKobo: sum(paid._sum.amountKobo),
    refundedKobo: sum(paid._sum.refundedKobo),
    paystackFeeKobo: sum(paid._sum.paystackFeeKobo),
    pvFeeKobo: sum(paid._sum.pvFeeKobo),
    merchantNetKobo: sum(paid._sum.merchantNetKobo),
    payments: paid._count._all,
    plans: {
      active: count('ACTIVE'),
      overdue: count('OVERDUE'),
      defaulted: count('DEFAULTED'),
      completed: count('COMPLETED') + count('PAID_OFF'),
      cancelled: count('CANCELLED'),
      writtenOff: count('WRITTEN_OFF'),
    },
    outstandingKobo: sum(outstanding._sum.amountKobo) + sum(outstanding._sum.lateFeeKobo),
    dueNext30Kobo: sum(due30._sum.amountKobo) + sum(due30._sum.lateFeeKobo),
    upcoming: upcoming.map((i) => ({
      installmentId: i.id,
      planId: i.plan.id,
      customer: fullName(i.plan.customer),
      itemName: i.plan.itemName,
      sequence: i.sequence,
      tenure: i.plan.tenure,
      dueDate: formatDay(i.dueDate),
      amountKobo: i.amountKobo + i.lateFeeKobo,
      status: i.status,
    })),
    needsReview,
    activity,
  };
}

/** The little numbers in the sidebar. */
export async function badges(s: Scope) {
  const [activePlans, needsReview] = await Promise.all([
    db.plan.count({ where: { merchantId: s.merchantId, mode: s.mode, status: { in: open } } }),
    db.transaction.count({ where: { merchantId: s.merchantId, mode: s.mode, ...STORE_KINDS, needsReview: true } }),
  ]);
  return { activePlans, needsReview };
}

// ---------------------------------------------------------------- activity feed

export interface ActivityEvent {
  id: string;
  type: string;
  ok: boolean;
  title: string;
  text: string;
  at: Date;
  planId: string | null;
}

const AUDIT_TITLES: Record<string, { title: string; ok: boolean }> = {
  'plan.created': { title: 'New plan', ok: true },
  'plan.cancelled': { title: 'Plan cancelled', ok: false },
  'plan.released': { title: 'Item released', ok: true },
  'plan.reminded': { title: 'Reminder sent', ok: true },
  'plan.refund_failed': { title: 'Refund failed', ok: false },
  'payment.flagged': { title: 'Payment needs review', ok: false },
  'plan.overdue': { title: 'Payment overdue', ok: false },
  'plan.defaulted': { title: 'Plan defaulted', ok: false },
  'plan.caught_up': { title: 'Back on track', ok: true },
  'plan.completed': { title: 'Paid in full', ok: true },
  'plan.paid_off': { title: 'Paid off early', ok: true },
  'plan.card_changed': { title: 'Card changed', ok: true },
  'plan.autopay_changed': { title: 'Automatic payments changed', ok: true },
  'refund.failed': { title: 'Refund failed', ok: false },
};

/**
 * Payments and plan actions, newest first. Built from Transaction rows (payments, failures,
 * refunds) and AuditLog rows (plan created, cancelled, released...). The audit log has no mode
 * column, so its entries are matched to plans of this mode.
 */
export async function recentActivity(s: Scope, currency: string, opts: { take: number; planId?: string }): Promise<ActivityEvent[]> {
  const money = (k: bigint) => formatMoney(k, currency);
  const txns = await db.transaction.findMany({
    where: { merchantId: s.merchantId, mode: s.mode, ...STORE_KINDS, status: { not: 'PENDING' }, ...(opts.planId ? { planId: opts.planId } : {}) },
    orderBy: { updatedAt: 'desc' },
    take: opts.take,
    include: { customer: { select: { firstName: true, lastName: true } }, installment: { select: { sequence: true } }, plan: { select: { itemName: true, tenure: true } } },
  });
  const events: ActivityEvent[] = [];
  for (const t of txns) {
    const who = fullName(t.customer);
    const what = t.plan ? ` for ${t.plan.itemName}` : '';
    const which = t.installment && t.plan ? ` (payment ${t.installment.sequence} of ${t.plan.tenure})` : '';
    if (t.status === 'FAILED') {
      events.push({ id: `${t.id}:f`, type: 'payment.failed', ok: false, title: 'Payment failed', text: `${who}: ${money(t.amountKobo)}${what} didn't go through (${t.failureReason ?? 'declined'})`, at: t.updatedAt, planId: t.planId });
      continue;
    }
    events.push({ id: `${t.id}:p`, type: 'payment.succeeded', ok: true, title: 'Payment received', text: `${who} paid ${money(t.amountKobo)}${what}${which}`, at: t.paidAt ?? t.updatedAt, planId: t.planId });
    if (t.refundedKobo > 0n) {
      events.push({ id: `${t.id}:r`, type: 'payment.refunded', ok: true, title: 'Refund', text: `${money(t.refundedKobo)} refunded to ${who}`, at: t.updatedAt, planId: t.planId });
    }
  }

  // one plan: entries about the plan itself and about its payments (a flagged payment, a failed refund)
  const planTargets = opts.planId
    ? [opts.planId, ...(await db.transaction.findMany({ where: { planId: opts.planId, mode: s.mode }, select: { id: true } })).map((t) => t.id)]
    : null;
  const audits = await db.auditLog.findMany({
    where: { merchantId: s.merchantId, action: { in: Object.keys(AUDIT_TITLES) }, ...(planTargets ? { targetId: { in: planTargets } } : {}) },
    orderBy: { createdAt: 'desc' },
    take: opts.take * 2,
  });
  // which audit entries belong to this mode: plan targets, or the plan of a transaction target
  const txnTargets = audits.filter((a) => a.targetType === 'transaction').map((a) => a.targetId!);
  const txnPlans = new Map(
    (await db.transaction.findMany({ where: { id: { in: txnTargets }, mode: s.mode }, select: { id: true, planId: true } })).map((t) => [t.id, t.planId]),
  );
  const planIds = [...new Set(audits.filter((a) => a.targetType === 'plan').map((a) => a.targetId!))];
  const plans = new Map(
    (
      await db.plan.findMany({
        where: { id: { in: planIds }, mode: s.mode, merchantId: s.merchantId },
        select: { id: true, itemName: true, tenure: true, customer: { select: { firstName: true, lastName: true } } },
      })
    ).map((p) => [p.id, p]),
  );
  for (const a of audits) {
    const meta = AUDIT_TITLES[a.action];
    const after = (a.after ?? {}) as Record<string, unknown>;
    if (a.targetType === 'transaction') {
      if (!txnPlans.has(a.targetId!)) continue; // other mode
      events.push({ id: a.id, type: a.action, ok: meta.ok, title: meta.title, text: String(after.reason ?? ''), at: a.createdAt, planId: txnPlans.get(a.targetId!) ?? null });
      continue;
    }
    const p = plans.get(a.targetId!);
    if (!p) continue; // other mode, or another store
    const who = fullName(p.customer);
    const text =
      a.action === 'plan.created'
        ? `${who} started a ${p.tenure}-month plan for ${p.itemName}`
        : a.action === 'plan.cancelled'
          ? `${p.itemName} for ${who}${after.refundKobo && after.refundKobo !== '0' ? `, ${money(BigInt(String(after.refundKobo)))} refunded` : ''}`
          : a.action === 'plan.released'
            ? `${p.itemName} handed over to ${who}`
            : a.action === 'plan.reminded'
              ? `Payment reminder emailed to ${who}`
              : a.action === 'plan.overdue'
                ? `${who} missed payment ${((after.installments as number[] | undefined) ?? []).join(', ')} of ${p.tenure} for ${p.itemName}`
                : a.action === 'plan.defaulted'
                  ? `${who} is ${String(after.daysLate ?? '')} days late on ${p.itemName}`
                  : a.action === 'plan.caught_up'
                    ? `${who} caught up on ${p.itemName}`
                    : a.action === 'plan.completed'
                      ? `${who} paid ${p.itemName} in full`
                      : a.action === 'plan.paid_off'
                        ? `${who} paid off ${p.itemName} early${after.discountKobo && after.discountKobo !== '0' ? ` (${money(BigInt(String(after.discountKobo)))} discount)` : ''}`
                        : a.action === 'plan.card_changed'
                          ? `${who} now pays ${p.itemName} with their ${String(after.card ?? 'new card')}`
                          : a.action === 'plan.autopay_changed'
                            ? `${who} turned automatic payments ${after.autopay ? 'on' : 'off'} for ${p.itemName}`
                            : String(after.message ?? `${p.itemName} for ${who}`);
    events.push({ id: a.id, type: a.action, ok: meta.ok, title: meta.title, text, at: a.createdAt, planId: p.id });
  }

  return events.sort((x, y) => y.at.getTime() - x.at.getTime()).slice(0, opts.take);
}

// ---------------------------------------------------------------- plans

export const PLAN_FILTERS = {
  all: undefined,
  active: ['ACTIVE'],
  overdue: ['OVERDUE'],
  defaulted: ['DEFAULTED'],
  completed: ['COMPLETED', 'PAID_OFF'],
  cancelled: ['CANCELLED'],
  written_off: ['WRITTEN_OFF'],
} satisfies Record<string, PlanStatus[] | undefined>;
export type PlanFilter = keyof typeof PLAN_FILTERS;

export async function listPlans(s: Scope, opts: { filter: PlanFilter; q?: string; page: number; customerId?: string }) {
  const statuses = PLAN_FILTERS[opts.filter];
  const q = opts.q?.trim() ?? '';
  const where: Prisma.PlanWhereInput = {
    merchantId: s.merchantId,
    mode: s.mode,
    ...(opts.customerId ? { customerId: opts.customerId } : {}),
    ...(q
      ? {
          OR: [
            { id: q },
            { merchantRef: q },
            { itemName: { contains: q, mode: 'insensitive' } },
            { customer: { AND: customerSearch(q) } },
          ],
        }
      : {}),
  };
  const [rows, total, byStatus] = await Promise.all([
    db.plan.findMany({
      where: { ...where, ...(statuses ? { status: { in: statuses } } : {}) },
      orderBy: { createdAt: 'desc' },
      skip: (opts.page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: {
        customer: { select: { id: true, firstName: true, lastName: true, email: true, phone: true } },
        _count: { select: { installments: { where: { status: { in: ['PAID', 'WAIVED'] } } } } },
      },
    }),
    db.plan.count({ where: { ...where, ...(statuses ? { status: { in: statuses } } : {}) } }),
    db.plan.groupBy({ by: ['status'], where, _count: { _all: true } }),
  ]);
  const counts = Object.fromEntries(
    Object.entries(PLAN_FILTERS).map(([k, st]) => [k, byStatus.filter((b) => !st || (st as PlanStatus[]).includes(b.status)).reduce((n, b) => n + b._count._all, 0)]),
  ) as Record<PlanFilter, number>;
  return {
    plans: rows.map((p) => ({
      id: p.id,
      customer: { id: p.customer.id, name: fullName(p.customer), email: p.customer.email, phone: p.customer.phone },
      itemName: p.itemName,
      merchantRef: p.merchantRef,
      totalKobo: p.totalKobo,
      amountPaidKobo: p.amountPaidKobo,
      paidCount: p._count.installments,
      tenure: p.tenure,
      nextDueDate: dayOrNull(p.nextDueDate),
      status: p.status,
      releaseStatus: p.releaseStatus,
      createdAt: p.createdAt,
    })),
    page: opts.page,
    pageSize: PAGE_SIZE,
    total,
    counts,
  };
}

export function paymentRow(t: Prisma.TransactionGetPayload<{ include: { installment: { select: { sequence: true } } } }>) {
  return {
    id: t.id,
    reference: t.paystackRef,
    kind: t.kind,
    sequence: t.installment?.sequence ?? null,
    status: t.status,
    amountKobo: t.amountKobo,
    paystackFeeKobo: t.paystackFeeKobo,
    pvFeeKobo: t.pvFeeKobo,
    merchantNetKobo: t.merchantNetKobo,
    refundedKobo: t.refundedKobo,
    failureReason: t.failureReason,
    needsReview: t.needsReview,
    reviewNote: t.reviewNote,
    offline: t.manual ? offlineView(t) : null,
    paidAt: t.paidAt,
    createdAt: t.createdAt,
  };
}

/** What the store entered when recording a payment by hand, and whether it can still be undone. */
function offlineView(t: Pick<Transaction, 'channel' | 'meta' | 'status' | 'feeCollectedAt' | 'createdAt'>) {
  const o = ((t.meta ?? {}) as { offline?: { paidOn?: string; reference?: string | null; note?: string | null } }).offline ?? {};
  return {
    method: offlineMethodOf(t.channel),
    paidOn: o.paidOn ?? null,
    reference: o.reference ?? null,
    note: o.note ?? null,
    voided: t.status === 'FAILED',
    canVoid: t.status === 'SUCCESS' && !t.feeCollectedAt && new Date() <= voidDeadline(t.createdAt),
  };
}

/**
 * How much of a plan's payments can still be refunded to the card. Flagged payments are left to
 * support; payments the store recorded by hand never went through Paystack (the store refunds those itself).
 */
export function refundableOf(txns: { status: TxnStatus; amountKobo: bigint; refundedKobo: bigint; needsReview: boolean; manual?: boolean }[]): bigint {
  return txns.filter((t) => (t.status === 'SUCCESS' || t.status === 'PARTIALLY_REFUNDED') && !t.needsReview && !t.manual).reduce((s, t) => s + t.amountKobo - t.refundedKobo, 0n);
}

export async function planDetail(s: Scope, id: string, currency: string) {
  const p = await db.plan.findFirst({
    where: { id, merchantId: s.merchantId, mode: s.mode },
    include: {
      customer: true,
      authorization: true,
      installments: { orderBy: { sequence: 'asc' } },
      transactions: { where: { status: { not: 'PENDING' } }, orderBy: { createdAt: 'desc' }, include: { installment: { select: { sequence: true } } } },
    },
  });
  if (!p) return null;
  const rules = await db.planRules.findUnique({ where: { merchantId: s.merchantId }, select: { collectionsEmail: true, defaultAction: true } });
  const terms = (p.terms ?? {}) as { currency?: string; quote?: { schedule?: { sequence: number; chargeKobo: string }[]; customerTotalKobo?: string; convenienceFeeKobo?: string; feePaidBy?: string } };
  const charges = new Map((terms.quote?.schedule ?? []).map((l) => [l.sequence, BigInt(l.chargeKobo)]));
  const a = p.authorization;
  return {
    plan: {
      id: p.id,
      mode: p.mode,
      status: p.status,
      itemName: p.itemName,
      merchantRef: p.merchantRef,
      priceKobo: p.priceKobo,
      markupKobo: p.markupKobo,
      totalKobo: p.totalKobo,
      customerTotalKobo: terms.quote?.customerTotalKobo ? BigInt(terms.quote.customerTotalKobo) : p.totalKobo,
      feePaidBy: terms.quote?.feePaidBy ?? 'MERCHANT',
      tenure: p.tenure,
      amountPaidKobo: p.amountPaidKobo,
      remainingKobo: p.installments.filter((i) => unpaid.includes(i.status)).reduce((n, i) => n + i.amountKobo + i.lateFeeKobo, 0n),
      nextDueDate: dayOrNull(p.nextDueDate),
      autopay: p.autopay,
      releasePolicy: p.releasePolicy,
      releaseStatus: p.releaseStatus,
      notes: p.notes ?? '',
      createdAt: p.createdAt,
      completedAt: p.completedAt,
      cancelledAt: p.cancelledAt,
      currency: terms.currency ?? currency,
      // defaulted plans (plan-defaults.ts)
      chargesStopped: p.chargesStopped,
      collectionsAt: p.collectionsAt,
      writtenOffAt: p.writtenOffAt,
      writtenOffKobo: p.writtenOffKobo,
      collectionsPartner: Boolean(rules?.collectionsEmail),
      defaultAction: rules?.defaultAction ?? 'KEEP_CHARGING',
    },
    customer: { id: p.customer.id, name: fullName(p.customer), email: p.customer.email, phone: p.customer.phone, verified: Boolean(p.customer.emailVerifiedAt) },
    card: a ? { brand: a.cardType, last4: a.last4, expMonth: a.expMonth, expYear: a.expYear, bank: a.bank, active: !a.revokedAt } : null,
    installments: p.installments.map((i) => ({
      id: i.id,
      sequence: i.sequence,
      dueDate: formatDay(i.dueDate),
      amountKobo: i.amountKobo,
      chargeKobo: charges.get(i.sequence) ?? i.amountKobo,
      lateFeeKobo: i.lateFeeKobo,
      status: i.status,
      paidAt: i.paidAt,
      attempts: i.attemptCount,
      nextAttemptAt: i.nextAttemptAt,
    })),
    payments: p.transactions.map(paymentRow),
    refundableKobo: refundableOf(p.transactions),
    activity: await recentActivity(s, currency, { take: 30, planId: p.id }),
  };
}

// ---------------------------------------------------------------- customers

/** Customers are shared between stores (one per email and mode): only show what happened at THIS store. */
export async function listCustomers(s: Scope, opts: { q?: string; page: number }) {
  const q = opts.q?.trim() ?? '';
  const where: Prisma.PlanWhereInput = { merchantId: s.merchantId, mode: s.mode, ...(q ? { customer: { AND: customerSearch(q) } } : {}) };
  const groups = await db.plan.groupBy({
    by: ['customerId'],
    where,
    _count: { _all: true },
    _sum: { amountPaidKobo: true },
    _max: { createdAt: true },
    orderBy: { _max: { createdAt: 'desc' } },
  });
  const page = groups.slice((opts.page - 1) * PAGE_SIZE, opts.page * PAGE_SIZE);
  const ids = page.map((g) => g.customerId);
  const [customers, owed] = await Promise.all([
    db.customer.findMany({ where: { id: { in: ids } } }),
    db.installment.findMany({
      where: { status: { in: unpaid }, plan: { merchantId: s.merchantId, mode: s.mode, status: { in: open }, customerId: { in: ids } } },
      select: { amountKobo: true, lateFeeKobo: true, plan: { select: { customerId: true } } },
    }),
  ]);
  const byId = new Map(customers.map((c) => [c.id, c]));
  return {
    customers: page.map((g) => {
      const c = byId.get(g.customerId)!;
      return {
        id: c.id,
        name: fullName(c),
        email: c.email,
        phone: c.phone,
        plans: g._count._all,
        paidKobo: g._sum.amountPaidKobo ?? 0n,
        outstandingKobo: owed.filter((i) => i.plan.customerId === c.id).reduce((n, i) => n + i.amountKobo + i.lateFeeKobo, 0n),
        lastPlanAt: g._max.createdAt,
      };
    }),
    page: opts.page,
    pageSize: PAGE_SIZE,
    total: groups.length,
  };
}

export async function customerDetail(s: Scope, id: string) {
  const plans = await listPlans(s, { filter: 'all', page: 1, customerId: id });
  if (!plans.total) return null; // never a customer of this store (in this mode)
  const [c, txns] = await Promise.all([
    db.customer.findUniqueOrThrow({ where: { id } }),
    db.transaction.findMany({
      where: { merchantId: s.merchantId, mode: s.mode, ...STORE_KINDS, customerId: id, status: { not: 'PENDING' } },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { installment: { select: { sequence: true } }, plan: { select: { id: true, itemName: true } } },
    }),
  ]);
  return {
    customer: { id: c.id, name: fullName(c), email: c.email, phone: c.phone, verified: Boolean(c.emailVerifiedAt), since: c.createdAt },
    plans: plans.plans,
    payments: txns.map((t) => ({ ...paymentRow(t), planId: t.plan?.id ?? null, itemName: t.plan?.itemName ?? null })),
  };
}

// ---------------------------------------------------------------- payments (payouts page)

export const PAYMENT_FILTERS = {
  paid: PAID_STATUSES,
  refunded: ['PARTIALLY_REFUNDED', 'REFUNDED'],
  failed: ['FAILED'],
  all: ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED', 'FAILED'],
} satisfies Record<string, TxnStatus[]>;
export type PaymentFilter = keyof typeof PAYMENT_FILTERS;

function paymentsWhere(s: Scope, opts: { filter: PaymentFilter; from?: Date; to?: Date }): Prisma.TransactionWhereInput {
  return {
    merchantId: s.merchantId,
    mode: s.mode,
    ...STORE_KINDS,
    status: { in: PAYMENT_FILTERS[opts.filter] },
    ...(opts.from || opts.to ? { createdAt: { ...(opts.from ? { gte: opts.from } : {}), ...(opts.to ? { lt: addDays(opts.to, 1) } : {}) } } : {}),
  };
}

const paymentInclude = {
  installment: { select: { sequence: true } },
  customer: { select: { firstName: true, lastName: true, email: true } },
  plan: { select: { id: true, itemName: true, tenure: true } },
} satisfies Prisma.TransactionInclude;

function paymentListRow(t: Prisma.TransactionGetPayload<{ include: typeof paymentInclude }>) {
  return { ...paymentRow(t), customer: fullName(t.customer), customerEmail: t.customer.email, planId: t.plan?.id ?? null, itemName: t.plan?.itemName ?? null, tenure: t.plan?.tenure ?? null };
}

export async function listPayments(s: Scope, opts: { filter: PaymentFilter; from?: Date; to?: Date; page: number }) {
  const where = paymentsWhere(s, opts);
  const [rows, total, sums] = await Promise.all([
    db.transaction.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (opts.page - 1) * PAGE_SIZE, take: PAGE_SIZE, include: paymentInclude }),
    db.transaction.count({ where }),
    db.transaction.aggregate({
      where: { ...where, status: { in: PAYMENT_FILTERS[opts.filter].filter((x) => x !== 'FAILED') } },
      _sum: { amountKobo: true, paystackFeeKobo: true, pvFeeKobo: true, merchantNetKobo: true, refundedKobo: true },
    }),
  ]);
  return {
    payments: rows.map(paymentListRow),
    page: opts.page,
    pageSize: PAGE_SIZE,
    total,
    totals: {
      amountKobo: sums._sum.amountKobo ?? 0n,
      paystackFeeKobo: sums._sum.paystackFeeKobo ?? 0n,
      pvFeeKobo: sums._sum.pvFeeKobo ?? 0n,
      merchantNetKobo: sums._sum.merchantNetKobo ?? 0n,
      refundedKobo: sums._sum.refundedKobo ?? 0n,
    },
  };
}

// ---------------------------------------------------------------- CSV

/** One CSV cell: quoted when needed, and a leading = + - @ neutralised so spreadsheets don't run it as a formula. */
export function csvCell(v: string | number | bigint | null | undefined): string {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** 14300000n → "143000.00" (spreadsheets read this as a number) */
export function csvMoney(minor: bigint): string {
  const neg = minor < 0n;
  const a = neg ? -minor : minor;
  return `${neg ? '-' : ''}${a / 100n}.${(a % 100n).toString().padStart(2, '0')}`;
}

const KIND_LABEL: Record<TxnKind, string> = { FIRST_INSTALLMENT: 'First payment', INSTALLMENT: 'Installment', PAYOFF: 'Payoff', CARD_CHECK: 'Card check' };

export const CSV_MAX_ROWS = 10_000;

export async function paymentsCsv(s: Scope, currency: string, opts: { filter: PaymentFilter; from?: Date; to?: Date }): Promise<string> {
  const rows = await db.transaction.findMany({ where: paymentsWhere(s, opts), orderBy: { createdAt: 'desc' }, take: CSV_MAX_ROWS, include: paymentInclude });
  const head = ['Date', 'Reference', 'Status', 'Payment', 'Customer', 'Customer email', 'Item', 'Plan', 'Currency', 'Amount', 'Paystack fee', 'PennyVault fee', 'You receive', 'Refunded'];
  const lines = rows.map((r) => {
    const t = paymentListRow(r);
    const which = t.sequence && t.tenure ? `${KIND_LABEL[t.kind]} ${t.sequence} of ${t.tenure}` : KIND_LABEL[t.kind];
    return [
      formatDay(t.paidAt ?? t.createdAt),
      t.reference,
      t.status,
      which,
      t.customer,
      t.customerEmail,
      t.itemName,
      t.planId,
      currency,
      csvMoney(t.amountKobo),
      csvMoney(t.paystackFeeKobo),
      csvMoney(t.pvFeeKobo),
      csvMoney(t.merchantNetKobo),
      csvMoney(t.refundedKobo),
    ]
      .map(csvCell)
      .join(',');
  });
  return [head.map(csvCell).join(','), ...lines].join('\r\n') + '\r\n';
}
```
