# backend/src/services/portal.ts

Copy this file to `project/backend/src/services/portal.ts`. 402 lines. Generated from the real code: do not edit here.

```ts
/*
 * The customer portal (/account): a buyer sees their plans with every store, pays the next
 * installment early, pays everything off, changes the card for automatic payments, turns automatic
 * payments on or off, downloads receipts and edits their details.
 *
 * Who is asking: a customer session (lib/sessions.ts) holds the buyer's Customer ids, one per mode
 * (test and live are separate rows with the same email). Every query here is limited to those
 * ids: another buyer's plan answers 404, exactly like a plan that doesn't exist.
 *
 * Money moves only through Paystack's payment page and confirmPayment (payments.ts), like at
 * checkout. Starting a payment here just creates the PENDING transaction and the page.
 */

import type { Mode, Prisma } from '@prisma/client';
import { db, toJson } from '../db';
import { config } from '../config';
import { logger } from '../logger';
import { audit } from '../lib/audit';
import { newReference } from '../lib/crypto';
import { formatDay, today } from '../lib/dates';
import { AppError, conflict, notFound } from '../lib/errors';
import { paystack } from '../lib/paystack';
import { redis } from '../redis';
import { confirmPayment, type CardCheckMeta } from './payments';
import { subaccountFor } from './subaccounts';
import { chargeFor, termsOf, type PlanTerms } from './collections-rules';
import { CARD_CHECK_KOBO, cardUsable, payoffQuote, type PayoffInstallment } from './portal-rules';
import { isInstallmentUnpaid, isPlanOpen } from './plan-state';
import { cardLabel, RELEASE_BUYER } from './plan-emails';

export interface PortalScope {
  customerIds: string[];
}

const planInclude = {
  merchant: { select: { id: true, businessName: true, slug: true, logoUrl: true, supportEmail: true, email: true, paystackSubaccountTest: true, paystackSubaccountLive: true } },
  customer: true,
  authorization: true,
  installments: { orderBy: { sequence: 'asc' } },
} satisfies Prisma.PlanInclude;

type PortalPlan = Prisma.PlanGetPayload<{ include: typeof planInclude }>;

/** One of this buyer's plans, or 404. */
export async function loadPortalPlan(c: PortalScope, id: string): Promise<PortalPlan> {
  const p = await db.plan.findFirst({ where: { id, customerId: { in: c.customerIds } }, include: planInclude });
  if (!p) throw notFound('Plan');
  return p;
}

/** A charge of the saved card still waiting on Paystack: paying now as well could pay twice. */
export const chargeRunning = (installmentIds: string[]) =>
  db.transaction.findFirst({
    where: {
      installmentId: { in: installmentIds },
      kind: 'INSTALLMENT',
      status: 'PENDING',
      createdAt: { gt: new Date(Date.now() - 48 * 3_600_000) },
      meta: { path: ['auto'], equals: true },
    },
    select: { id: true },
  });

const contactOf = (m: PortalPlan['merchant']) => m.supportEmail ?? m.email;

function cardOf(p: PortalPlan) {
  const a = p.authorization;
  if (!a || a.revokedAt) return null;
  return { label: cardLabel(a), last4: a.last4, brand: a.cardType, expires: `${a.expMonth.padStart(2, '0')}/${a.expYear.slice(-2)}`, usable: cardUsable(a, today()) };
}

/** The numbers a plan card in the portal shows. */
function summary(p: PortalPlan, t: PlanTerms, paid: { paidKobo: bigint }) {
  const unpaid = p.installments.filter((i) => isInstallmentUnpaid(i.status));
  const open = isPlanOpen(p.status);
  const next = open ? unpaid[0] : undefined;
  const charge = (i: { sequence: number; lateFeeKobo: bigint }) => chargeFor(t.quote, i.sequence, i.lateFeeKobo).chargeKobo;
  return {
    id: p.id,
    mode: p.mode,
    store: { name: p.merchant.businessName, slug: p.merchant.slug, logoUrl: p.merchant.logoUrl, contact: contactOf(p.merchant) },
    item: p.itemName,
    status: p.status,
    tenure: p.tenure,
    currency: t.currency,
    startedAt: p.createdAt,
    totalKobo: t.quote.customerTotalKobo,
    paidKobo: paid.paidKobo,
    remainingKobo: open ? unpaid.reduce((n, i) => n + charge(i), 0n) : 0n,
    paidCount: p.installments.filter((i) => i.status === 'PAID').length,
    next: next ? { sequence: next.sequence, dueDate: formatDay(next.dueDate), status: next.status, amountKobo: charge(next), lateFeeKobo: next.lateFeeKobo } : null,
    autopay: p.autopay,
    card: cardOf(p),
  };
}

/** What the buyer really paid on each plan: successful payments, refunds taken off. */
async function paidByPlan(planIds: string[]): Promise<Map<string, bigint>> {
  const rows = await db.transaction.groupBy({
    by: ['planId'],
    where: { planId: { in: planIds }, kind: { in: ['FIRST_INSTALLMENT', 'INSTALLMENT', 'PAYOFF'] }, status: { in: ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'] } },
    _sum: { amountKobo: true, refundedKobo: true },
  });
  return new Map(rows.map((r) => [r.planId!, (r._sum.amountKobo ?? 0n) - (r._sum.refundedKobo ?? 0n)]));
}

const STATUS_ORDER: Record<string, number> = { OVERDUE: 0, DEFAULTED: 0, ACTIVE: 1, COMPLETED: 2, PAID_OFF: 2, CANCELLED: 3 };

/**
 * All of this buyer's plans, with every store, open and late ones first. `store` (a store's slug)
 * keeps only that store's plans: the portal opened from that store's website.
 */
export async function listPortalPlans(c: PortalScope, opts: { store?: string } = {}) {
  const plans = await db.plan.findMany({
    where: { customerId: { in: c.customerIds }, ...(opts.store ? { merchant: { slug: opts.store } } : {}) },
    include: planInclude,
    orderBy: { createdAt: 'desc' },
  });
  const paid = await paidByPlan(plans.map((p) => p.id));
  const rows = plans.map((p) => summary(p, termsOf(p.terms), { paidKobo: paid.get(p.id) ?? 0n }));
  rows.sort((a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9));
  const store = opts.store ? await db.merchant.findUnique({ where: { slug: opts.store }, select: { businessName: true, logoUrl: true } }) : null;
  return { plans: rows, store: store ? { name: store.businessName, logoUrl: store.logoUrl } : null };
}

const PAYMENT_LABEL = (kind: string, sequence: number | undefined, tenure: number) =>
  kind === 'PAYOFF' ? 'Paid off the plan' : kind === 'CARD_CHECK' ? 'Card check (refunded)' : `Payment ${sequence ?? '?'} of ${tenure}`;

/** One plan in full: schedule, payments, payoff amount, what the buyer can do. */
export async function portalPlanDetail(c: PortalScope, id: string) {
  const p = await loadPortalPlan(c, id);
  const t = termsOf(p.terms);
  const [txns, paid] = await Promise.all([
    db.transaction.findMany({
      where: {
        customerId: p.customerId,
        OR: [{ planId: p.id }, { kind: 'CARD_CHECK', meta: { path: ['planId'], equals: p.id } }],
        status: { not: 'PENDING' },
      },
      orderBy: { createdAt: 'desc' },
      include: { installment: { select: { sequence: true } } },
    }),
    paidByPlan([p.id]),
  ]);
  const open = isPlanOpen(p.status);
  const q = open ? payoffQuote(t, p.installments as PayoffInstallment[]) : null;
  const unpaidIds = p.installments.filter((i) => isInstallmentUnpaid(i.status)).map((i) => i.id);
  const busy = open && unpaidIds.length ? Boolean(await chargeRunning(unpaidIds)) : false;
  return {
    plan: {
      ...summary(p, t, { paidKobo: paid.get(p.id) ?? 0n }),
      priceKobo: p.priceKobo,
      release: p.releaseStatus === 'RELEASED' ? 'You have the item.' : RELEASE_BUYER[p.releasePolicy](p.merchant.businessName),
      earlyPayoffDiscountBps: t.earlyPayoffDiscountBps,
    },
    installments: p.installments.map((i) => ({
      sequence: i.sequence,
      dueDate: formatDay(i.dueDate),
      status: i.status,
      amountKobo: chargeFor(t.quote, i.sequence, i.lateFeeKobo).chargeKobo,
      lateFeeKobo: i.lateFeeKobo,
      paidAt: i.paidAt,
    })),
    payments: txns.map((x) => ({
      id: x.id,
      reference: x.paystackRef,
      kind: x.kind,
      label: PAYMENT_LABEL(x.kind, x.installment?.sequence, p.tenure),
      status: x.needsReview ? 'REVIEW' : x.status,
      amountKobo: x.amountKobo,
      refundedKobo: x.refundedKobo,
      at: x.paidAt ?? x.createdAt,
      failureReason: x.status === 'FAILED' ? x.failureReason : null,
      receipt: x.kind !== 'CARD_CHECK' && !x.needsReview && x.status !== 'FAILED',
    })),
    payoff: q
      ? { chargeKobo: q.chargeKobo, discountKobo: q.discountKobo, lateFeesKobo: q.lateFeesKobo, feeKobo: q.feeKobo, scheduledKobo: q.scheduledKobo, savingKobo: q.savingKobo, payments: q.sequences.length }
      : null,
    // What the buyer can do now
    can: {
      pay: open && unpaidIds.length > 0 && !busy,
      payoff: open && q !== null && !busy,
      changeCard: open,
      autopay: open,
    },
    chargeInProgress: busy,
  };
}

// ---------------------------------------------------------------- paying

export interface Started {
  reference: string;
  authorizationUrl: string;
  mock: boolean;
}

/**
 * Start paying this plan's next unpaid installment on Paystack's page (any card). Shared by the
 * pay link (/v1/pay) and the portal. `saveCard`: the card used becomes the plan's card for the
 * automatic payments (portal only).
 */
export async function startInstallmentPayment(
  p: Pick<PortalPlan, 'id' | 'mode' | 'status' | 'terms' | 'merchantId' | 'customerId' | 'installments'> & {
    merchant: { paystackSubaccountTest: string | null; paystackSubaccountLive: string | null };
    customer: { email: string };
  },
  opts: { via: 'pay_link' | 'portal'; back: string; saveCard?: boolean },
): Promise<Started> {
  if (!isPlanOpen(p.status)) throw conflict('plan_closed', 'This plan is finished or cancelled: there is nothing to pay.');
  const next = p.installments.find((i) => isInstallmentUnpaid(i.status));
  if (!next) throw conflict('nothing_due', 'Every payment on this plan is already made.');
  if (await chargeRunning([next.id])) {
    throw conflict('charge_in_progress', 'We are charging your saved card for this payment right now. Check again in a few minutes.');
  }
  const subaccount = subaccountFor(p.merchant, p.mode);
  if (!subaccount) throw new AppError(409, 'store_not_ready', "This store can't take payments right now.");

  const t = termsOf(p.terms);
  const { chargeKobo, pvFeeKobo } = chargeFor(t.quote, next.sequence, next.lateFeeKobo);
  const reference = newReference('in');
  await db.transaction.create({
    data: {
      mode: p.mode,
      currency: t.currency,
      merchantId: p.merchantId,
      customerId: p.customerId,
      planId: p.id,
      installmentId: next.id,
      kind: 'INSTALLMENT',
      paystackRef: reference,
      amountKobo: chargeKobo,
      pvFeeKobo,
      meta: toJson({ auto: false, sequence: next.sequence, via: opts.via, ...(opts.saveCard ? { saveCard: true } : {}) }),
    },
  });
  const started = await paystack.initialize({ mode: p.mode, currency: t.currency }, {
    email: p.customer.email,
    amount: chargeKobo,
    currency: t.currency,
    reference,
    callback_url: opts.back,
    cancel_url: `${opts.back}${opts.back.includes('?') ? '&' : '?'}payment=cancelled`,
    subaccount,
    transaction_charge: pvFeeKobo,
    metadata: { planId: p.id, installmentId: next.id, kind: 'INSTALLMENT', sequence: next.sequence },
  });
  return { reference, authorizationUrl: started.authorization_url, mock: config.PAYSTACK_MOCK };
}

const portalBack = (planId: string, embed: boolean) => `${config.CHECKOUT_URL}/account/plans/${planId}${embed ? '?embed=1' : ''}`;

/** Pay everything that is left, with the store's early payoff discount. */
export async function startPayoff(c: PortalScope, id: string, opts: { embed?: boolean } = {}): Promise<Started> {
  const p = await loadPortalPlan(c, id);
  if (!isPlanOpen(p.status)) throw conflict('plan_closed', 'This plan is finished or cancelled: there is nothing to pay.');
  const t = termsOf(p.terms);
  const q = payoffQuote(t, p.installments as PayoffInstallment[]);
  if (!q) throw conflict('nothing_due', 'Every payment on this plan is already made.');
  const unpaidIds = p.installments.filter((i) => isInstallmentUnpaid(i.status)).map((i) => i.id);
  if (await chargeRunning(unpaidIds)) {
    throw conflict('charge_in_progress', 'We are charging your saved card for a payment right now. Check again in a few minutes.');
  }
  const subaccount = subaccountFor(p.merchant, p.mode);
  if (!subaccount) throw new AppError(409, 'store_not_ready', "This store can't take payments right now.");

  const reference = newReference('po');
  await db.transaction.create({
    data: {
      mode: p.mode,
      currency: t.currency,
      merchantId: p.merchantId,
      customerId: p.customerId,
      planId: p.id,
      kind: 'PAYOFF',
      paystackRef: reference,
      amountKobo: q.chargeKobo,
      pvFeeKobo: q.pvFeeKobo,
      meta: toJson({ auto: false, via: 'portal', sequences: q.sequences, discountKobo: q.discountKobo }),
    },
  });
  const back = portalBack(p.id, Boolean(opts.embed));
  const started = await paystack.initialize({ mode: p.mode, currency: t.currency }, {
    email: p.customer.email,
    amount: q.chargeKobo,
    currency: t.currency,
    reference,
    callback_url: back,
    cancel_url: `${back}${back.includes('?') ? '&' : '?'}payment=cancelled`,
    subaccount,
    transaction_charge: q.pvFeeKobo,
    metadata: { planId: p.id, kind: 'PAYOFF', sequences: q.sequences },
  });
  return { reference, authorizationUrl: started.authorization_url, mock: config.PAYSTACK_MOCK };
}

export async function startPortalInstallment(c: PortalScope, id: string, opts: { saveCard?: boolean; embed?: boolean } = {}): Promise<Started> {
  const p = await loadPortalPlan(c, id);
  return startInstallmentPayment(p, { via: 'portal', back: portalBack(p.id, Boolean(opts.embed)), saveCard: opts.saveCard });
}

/**
 * Change the card: a small payment (CARD_CHECK_KOBO) on Paystack's page, kept by PennyVault and
 * refunded as soon as it succeeds. Paystack gives back a reusable code for the new card, which
 * becomes the plan's card (payments.ts completeCardCheck).
 */
export async function startCardCheck(c: PortalScope, id: string, opts: { embed?: boolean } = {}): Promise<Started> {
  const p = await loadPortalPlan(c, id);
  if (!isPlanOpen(p.status)) throw conflict('plan_closed', 'This plan is finished or cancelled: no card is needed.');
  const t = termsOf(p.terms);
  const reference = newReference('cc');
  const meta: CardCheckMeta = { planId: p.id, currency: t.currency };
  await db.transaction.create({
    data: {
      mode: p.mode,
      currency: t.currency,
      merchantId: p.merchantId,
      customerId: p.customerId,
      kind: 'CARD_CHECK',
      paystackRef: reference,
      amountKobo: CARD_CHECK_KOBO,
      meta: toJson(meta),
    },
  });
  const back = portalBack(p.id, Boolean(opts.embed));
  const started = await paystack.initialize({ mode: p.mode, currency: t.currency }, {
    email: p.customer.email,
    amount: CARD_CHECK_KOBO,
    currency: t.currency,
    reference,
    callback_url: back,
    cancel_url: `${back}${back.includes('?') ? '&' : '?'}payment=cancelled`,
    subaccount: null,
    transaction_charge: 0n,
    metadata: { planId: p.id, kind: 'CARD_CHECK' },
  });
  return { reference, authorizationUrl: started.authorization_url, mock: config.PAYSTACK_MOCK };
}

/** After Paystack: confirm (at most every 5 s per payment) and say how it went. */
export async function portalPaymentStatus(c: PortalScope, reference: string) {
  const txn = await db.transaction.findUnique({ where: { paystackRef: reference } });
  if (!txn || !c.customerIds.includes(txn.customerId)) throw notFound('Payment');
  if (txn.status === 'PENDING' && (await redis.set(`confirm:${reference}`, '1', 'EX', 5, 'NX')) === 'OK') {
    try {
      await confirmPayment(txn.mode as Mode, reference);
    } catch (err) {
      logger.warn({ err, reference }, 'portal status: confirming failed, will try again');
    }
  }
  const t = await db.transaction.findUniqueOrThrow({ where: { paystackRef: reference } });
  const meta = (t.meta ?? {}) as CardCheckMeta;
  // A card check that worked is refunded at once: for the buyer it "succeeded".
  const status = t.needsReview && t.kind !== 'CARD_CHECK' ? 'REVIEW' : t.kind === 'CARD_CHECK' && t.status !== 'PENDING' && t.status !== 'FAILED' ? 'SUCCESS' : t.status;
  return {
    reference,
    kind: t.kind,
    status,
    message: t.status === 'FAILED' ? `Your payment didn't go through (${t.failureReason ?? 'declined'}). No money was taken. You can try again.` : null,
    ...(t.kind === 'CARD_CHECK' ? { cardSaved: Boolean(meta.cardSaved), card: meta.card ?? null } : {}),
  };
}

// ---------------------------------------------------------------- settings

/** Automatic payments on or off. On needs a saved card that still works. */
export async function setAutopay(c: PortalScope, id: string, on: boolean, ip?: string) {
  const p = await loadPortalPlan(c, id);
  if (!isPlanOpen(p.status)) throw conflict('plan_closed', 'This plan is finished or cancelled.');
  if (on && !cardUsable(p.authorization, today())) {
    throw conflict('no_card', 'Add a card first: automatic payments need a card that still works.');
  }
  if (p.autopay !== on) {
    await db.plan.update({ where: { id: p.id }, data: { autopay: on } });
    await audit({ actorType: 'CUSTOMER', actorId: p.customerId, merchantId: p.merchantId, action: 'plan.autopay_changed', targetType: 'plan', targetId: p.id, before: { autopay: p.autopay }, after: { autopay: on }, ip });
  }
  return { autopay: on };
}

export async function getProfile(c: PortalScope) {
  const rows = await db.customer.findMany({ where: { id: { in: c.customerIds } }, orderBy: { mode: 'desc' } }); // LIVE first
  const r = rows[0];
  if (!r) throw notFound('Customer');
  return {
    firstName: r.firstName,
    lastName: r.lastName,
    email: r.email,
    phone: r.phone,
    remindEmail: r.remindEmail,
    remindSms: r.remindSms,
    // test-mode plans exist: the portal marks them
    hasTestPlans: rows.some((x) => x.mode === 'TEST'),
  };
}

export async function updateProfile(c: PortalScope, input: { firstName?: string; lastName?: string; phone?: string; remindEmail?: boolean; remindSms?: boolean }) {
  // The email is who the buyer is (it signs them in) and can't be changed here.
  await db.customer.updateMany({ where: { id: { in: c.customerIds } }, data: input });
  return getProfile(c);
}

```
