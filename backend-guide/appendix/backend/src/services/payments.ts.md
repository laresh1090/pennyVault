# backend/src/services/payments.ts

Copy this file to `project/backend/src/services/payments.ts`. 707 lines. Generated from the real code: do not edit here.

```ts
/*
 * Confirming payments and turning a paid first installment into a plan.
 *
 * The rule: a payment counts only when PAYSTACK says so through its verify API. A webhook or a
 * shopper coming back from the payment page only tells us *when* to ask. Then:
 *
 *   1. find our Transaction by reference (references always start "pv_"; unknown ones are ignored)
 *   2. already SUCCESS → stop (every step here may run twice: webhook + page poll + retries)
 *   3. verify with Paystack; not "success" → record a failure, or wait
 *   4. amount, currency and the store's subaccount must be exactly what we asked for; if not,
 *      the payment is flagged for review and NO plan is made
 *   5. one database transaction, with the rows locked: Transaction SUCCESS with the real fees,
 *      ledger lines that add up to zero, saved card (encrypted), Plan + Installments from the
 *      FROZEN quote, checkout COMPLETED
 *   6. after it commits: emails to the buyer (plan + receipt) and the store (new plan)
 *
 * Each kind of payment has its own last step: FIRST_INSTALLMENT makes the plan, INSTALLMENT pays
 * one installment (automatic charge, pay link or portal), PAYOFF pays everything left (portal),
 * CARD_CHECK saves a new card and is refunded at once (portal).
 */

import type { Mode, Transaction } from '@prisma/client';
import { db, toJson, type Tx } from '../db';
import { config } from '../config';
import { logger } from '../logger';
import { audit } from '../lib/audit';
import { encrypt } from '../lib/crypto';
import { parseDay, today } from '../lib/dates';
import { formatLongDate, formatMoney } from '../lib/format';
import { paystack, type Verified } from '../lib/paystack';
import { portalLink } from '../lib/paylink';
import { quoteFromJson, quoteToJson, type Quote } from './quote';
import {
  canInstallment,
  isInstallmentUnpaid,
  isPlanOpen,
  nextInstallmentStatus,
  settlePlanStatus,
  type InstallmentStatus,
  type PlanStatus,
} from './plan-state';
import { subaccountFor } from './subaccounts';
import { notify } from './notifications';
import { nextRetryAt, termsOf } from './collections-rules';
import { emitPaymentEvent, emitPlanEvent } from './merchant-webhooks';
import { cardLabel, loadFullPlan, RELEASE_BUYER, RELEASE_STORE, sendCardChanged, sendChargeFailed, sendInstallmentReceipt, sendPlanCompleted } from './plan-emails';
import { payoffQuote, type PayoffInstallment } from './portal-rules';

// ---------------------------------------------------------------- pure helpers

export interface Split {
  amountKobo: bigint;
  paystackFeeKobo: bigint;
  pvFeeKobo: bigint;
  merchantNetKobo: bigint;
}

/**
 * Who got what from one payment. Paystack's fee and our cut come from its verify answer; the
 * store's subaccount pays Paystack's fee (bearer: subaccount), so it gets the rest.
 */
export function splitOf(v: Pick<Verified, 'amount' | 'fees' | 'fees_split'>, expectedPvFeeKobo: bigint): Split {
  const amountKobo = BigInt(v.amount);
  const paystackFeeKobo = BigInt(v.fees ?? v.fees_split?.paystack ?? 0);
  const pvFeeKobo = v.fees_split?.integration != null ? BigInt(v.fees_split.integration) : expectedPvFeeKobo;
  return { amountKobo, paystackFeeKobo, pvFeeKobo, merchantNetKobo: amountKobo - paystackFeeKobo - pvFeeKobo };
}

export type LedgerAccount = 'CUSTOMER_PAYMENT' | 'PAYSTACK_FEE' | 'PV_REVENUE' | 'MERCHANT_SETTLEMENT';

/** Accounting lines for one payment: money in (+) and where it all went (−). They add up to 0. */
export function ledgerLines(s: Split): { account: LedgerAccount; amountKobo: bigint }[] {
  return [
    { account: 'CUSTOMER_PAYMENT', amountKobo: s.amountKobo },
    { account: 'PAYSTACK_FEE', amountKobo: -s.paystackFeeKobo },
    { account: 'PV_REVENUE', amountKobo: -s.pvFeeKobo },
    { account: 'MERCHANT_SETTLEMENT', amountKobo: -s.merchantNetKobo },
  ].filter((l, i) => i === 0 || l.amountKobo !== 0n) as { account: LedgerAccount; amountKobo: bigint }[];
}

/** Paystack data safe to keep: the reusable card code is a secret and is removed. */
export function withoutSecrets<T extends { authorization?: unknown }>(data: T): T {
  if (!data || typeof data !== 'object') return data;
  const auth = data.authorization;
  if (!auth || typeof auth !== 'object') return data;
  const { authorization_code: _secret, ...rest } = auth as Record<string, unknown>;
  return { ...data, authorization: rest };
}

/** What doesn't match between Paystack's answer and what we asked for (empty = all good). */
export function paymentProblems(v: Verified, expected: { amountKobo: bigint; currency: string; subaccount: string | null }): string[] {
  const out: string[] = [];
  if (BigInt(v.amount) !== expected.amountKobo) out.push(`amount ${v.amount} instead of ${expected.amountKobo}`);
  if (v.currency !== expected.currency) out.push(`currency ${v.currency} instead of ${expected.currency}`);
  const paidTo = v.subaccount?.subaccount_code;
  if (paidTo && expected.subaccount && paidTo !== expected.subaccount) out.push(`paid to subaccount ${paidTo} instead of ${expected.subaccount}`);
  const split = splitOf(v, 0n);
  if (split.merchantNetKobo < 0n) out.push('fees are larger than the payment');
  return out;
}

// ---------------------------------------------------------------- confirming

export type ConfirmOutcome =
  | { outcome: 'unknown' } // not one of our references
  | { outcome: 'pending' } // Paystack doesn't show it as paid (yet)
  | { outcome: 'failed'; reason: string }
  | { outcome: 'review'; reason: string; planId?: string | null }
  | { outcome: 'already'; planId: string | null }
  | { outcome: 'completed'; planId: string };

/** Ask Paystack about one of our payments and apply the result. Safe to call any number of times. */
export async function confirmPayment(mode: Mode, reference: string): Promise<ConfirmOutcome> {
  const txn = await db.transaction.findUnique({ where: { paystackRef: reference } });
  if (!txn || txn.mode !== mode) {
    if (txn) logger.warn({ reference, mode }, 'payment: reference belongs to the other mode');
    return { outcome: 'unknown' };
  }
  if (txn.status === 'SUCCESS' || txn.status === 'REFUNDED' || txn.status === 'PARTIALLY_REFUNDED') return { outcome: 'already', planId: txn.planId };
  if (txn.needsReview) return { outcome: 'review', reason: txn.reviewNote ?? 'Waiting for review', planId: txn.planId };

  const v = await paystack.verify({ mode, currency: txn.currency }, reference);
  if (v.status !== 'success') {
    if (v.status === 'failed' && txn.status === 'PENDING') {
      const reason = v.gateway_response || 'The payment was declined';
      const marked = await db.transaction.updateMany({ where: { id: txn.id, status: 'PENDING' }, data: { status: 'FAILED', failureReason: reason, raw: toJson(withoutSecrets(v)) } });
      // An automatic monthly charge failed: schedule the retry and tell the buyer (once).
      if (marked.count && txn.kind === 'INSTALLMENT' && isAutoCharge(txn)) await installmentChargeFailed(txn.id);
      // A buyer's own payment (first payment, pay early, pay off) was declined: tell the store's server.
      else if (marked.count && txn.kind !== 'CARD_CHECK') await emitPaymentEvent('payment.failed', txn, { extra: { reason } });
      return { outcome: 'failed', reason };
    }
    return { outcome: 'pending' };
  }

  if (txn.kind === 'FIRST_INSTALLMENT') return completeFirstInstallment(txn, v);
  if (txn.kind === 'INSTALLMENT') return completeInstallment(txn, v);
  if (txn.kind === 'PAYOFF') return completePayoff(txn, v);
  if (txn.kind === 'CARD_CHECK') return completeCardCheck(txn, v);
  // A kind we don't know how to apply: never drop money silently.
  return flag(txn, v, `A ${txn.kind} payment can't be processed`);
}

/** Was this payment our automatic charge of the saved card (not the buyer paying through a link)? */
export const isAutoCharge = (txn: Pick<Transaction, 'meta'>) => Boolean((txn.meta as { auto?: boolean } | null)?.auto);

async function flag(txn: Transaction, v: Verified, reason: string): Promise<ConfirmOutcome> {
  await db.transaction.update({ where: { id: txn.id }, data: { needsReview: true, reviewNote: reason.slice(0, 500), raw: toJson(withoutSecrets(v)) } });
  logger.error({ reference: txn.paystackRef, reason }, 'payment flagged for review');
  await audit({ actorType: 'SYSTEM', merchantId: txn.merchantId, action: 'payment.flagged', targetType: 'transaction', targetId: txn.id, after: { reason } });
  return { outcome: 'review', reason, planId: txn.planId };
}

interface ConsentRecord {
  autopay?: boolean;
}

interface Created {
  planId: string;
  txnId: string;
  cardLabel: string | null;
}

const lock = (tx: Tx, table: 'Transaction' | 'CheckoutSession', id: string) =>
  table === 'Transaction'
    ? tx.$queryRaw`SELECT id FROM "Transaction" WHERE id = ${id} FOR UPDATE`
    : tx.$queryRaw`SELECT id FROM "CheckoutSession" WHERE id = ${id} FOR UPDATE`;

async function completeFirstInstallment(txn: Transaction, v: Verified): Promise<ConfirmOutcome> {
  if (!txn.checkoutId) return flag(txn, v, 'First installment without a checkout');
  const session = await db.checkoutSession.findUnique({ where: { id: txn.checkoutId }, include: { merchant: { include: { rules: true } } } });
  if (!session?.merchant.rules || !session.quote) return flag(txn, v, 'Checkout or its frozen quote is missing');

  const problems = paymentProblems(v, { amountKobo: txn.amountKobo, currency: session.currency, subaccount: subaccountFor(session.merchant, txn.mode) });
  if (problems.length) return flag(txn, v, `Payment doesn't match: ${problems.join('; ')}`);

  const q = quoteFromJson(session.quote);
  const split = splitOf(v, txn.pvFeeKobo);
  const paidAt = v.paid_at ? new Date(v.paid_at) : new Date();
  const paidFields = {
    status: 'SUCCESS' as const,
    paidAt,
    channel: v.channel,
    paystackFeeKobo: split.paystackFeeKobo,
    pvFeeKobo: split.pvFeeKobo,
    merchantNetKobo: split.merchantNetKobo,
    failureReason: null,
    raw: toJson(withoutSecrets(v)),
  };
  const ledger = (transactionId: string) => ledgerLines(split).map((l) => ({ mode: txn.mode, transactionId, account: l.account, amountKobo: l.amountKobo }));

  const result = await db.$transaction(async (tx): Promise<ConfirmOutcome | Created> => {
    // Lock both rows: a webhook and the checkout page's poll can arrive at the same moment.
    await lock(tx, 'CheckoutSession', session.id);
    await lock(tx, 'Transaction', txn.id);
    const fresh = await tx.transaction.findUniqueOrThrow({ where: { id: txn.id } });
    if (fresh.status === 'SUCCESS') return { outcome: 'already', planId: fresh.planId };

    const existing = await tx.plan.findUnique({ where: { checkoutId: session.id }, select: { id: true } });
    if (existing) {
      // The buyer paid twice for one checkout (two tabs, a retry after a slow page...). The money is
      // real, so record it, but it needs a refund: flag it instead of making a second plan.
      const reason = 'This checkout was already paid by another payment. Refund this one.';
      await tx.transaction.update({ where: { id: txn.id }, data: { ...paidFields, planId: existing.id, needsReview: true, reviewNote: reason } });
      await tx.ledgerEntry.createMany({ data: ledger(txn.id) });
      return { outcome: 'review', reason, planId: existing.id };
    }

    // The card, for the monthly payments (only a reusable card can be charged again).
    const saved = await saveCard(tx, txn, v);
    const authorizationId = saved?.authorizationId ?? null;
    const cardLabel = saved?.label ?? null;

    const consent = (session.consent ?? {}) as ConsentRecord;
    const statuses = q.schedule.map((_, i) => (i === 0 ? nextInstallmentStatus('UPCOMING', 'PAID') : ('UPCOMING' as const)));
    const status = settlePlanStatus('ACTIVE', statuses);
    const { id: _id, merchantId: _m, updatedAt: _u, ...rules } = session.merchant.rules!;
    const plan = await tx.plan.create({
      data: {
        merchantId: session.merchantId,
        mode: txn.mode,
        customerId: txn.customerId,
        checkoutId: session.id,
        productId: session.productId,
        itemName: session.itemName,
        merchantRef: session.merchantRef,
        priceFromPage: session.priceFromPage,
        priceKobo: q.priceKobo,
        markupKobo: q.markupKobo,
        totalKobo: q.totalKobo,
        tenure: q.tenure,
        status,
        releasePolicy: rules.releasePolicy,
        amountPaidKobo: q.schedule[0].amountKobo,
        nextDueDate: q.schedule[1] ? parseDay(q.schedule[1].dueDate) : null,
        autopay: Boolean(consent.autopay && authorizationId),
        authorizationId,
        // Everything the plan was sold under, so later rule changes never alter it.
        terms: toJson({ currency: q.currency, rules, fees: { pvFeeBps: session.merchant.pvFeeBps, pvFeeCapKobo: session.merchant.pvFeeCapKobo }, quote: quoteToJson(q) }),
        consent: toJson(session.consent ?? {}),
        completedAt: status === 'COMPLETED' ? paidAt : null,
        installments: {
          create: q.schedule.map((l, i) => ({
            sequence: l.sequence,
            dueDate: parseDay(l.dueDate),
            amountKobo: l.amountKobo,
            status: statuses[i],
            paidAt: i === 0 ? paidAt : null,
          })),
        },
      },
      include: { installments: { where: { sequence: 1 }, select: { id: true } } },
    });

    await tx.transaction.update({ where: { id: txn.id }, data: { ...paidFields, planId: plan.id, installmentId: plan.installments[0].id } });
    await tx.ledgerEntry.createMany({ data: ledger(txn.id) });
    await tx.checkoutSession.update({ where: { id: session.id }, data: { status: 'COMPLETED', paystackRef: txn.paystackRef } });
    return { planId: plan.id, txnId: txn.id, cardLabel };
  });

  if ('outcome' in result) return result;

  logger.info({ planId: result.planId, reference: txn.paystackRef }, '✅ plan created');
  await audit({ actorType: 'SYSTEM', merchantId: session.merchantId, action: 'plan.created', targetType: 'plan', targetId: result.planId, after: { reference: txn.paystackRef, tenure: q.tenure } });
  await sendPlanEmails(result, q, txn, v).catch((err) => logger.error({ err, planId: result.planId }, 'plan emails could not be queued'));
  await emitPlanEvent('plan.created', { id: result.planId, merchantId: session.merchantId, mode: txn.mode });
  await emitPaymentEvent('payment.succeeded', { ...txn, id: result.txnId, planId: result.planId });
  return { outcome: 'completed', planId: result.planId };
}

/**
 * Save (or refresh) the buyer's card from a successful card payment, encrypted. Only a reusable
 * card can be charged again; anything else (a bank transfer, a one-time card) gives null.
 * The same card (Paystack's signature) updates the row it already has.
 */
async function saveCard(tx: Tx, txn: Pick<Transaction, 'customerId' | 'mode'>, v: Verified): Promise<{ authorizationId: string; label: string } | null> {
  const a = v.authorization;
  if (!(a?.reusable && a.authorization_code && (a.channel === 'card' || v.channel === 'card'))) return null;
  const card = {
    authorizationCodeEnc: encrypt(a.authorization_code),
    last4: a.last4,
    expMonth: a.exp_month,
    expYear: a.exp_year,
    cardType: a.card_type?.trim() || null,
    bank: a.bank ?? null,
    reusable: true,
  };
  const same = await tx.paymentAuthorization.findFirst({ where: { customerId: txn.customerId, mode: txn.mode, signature: a.signature, revokedAt: null } });
  const saved = same
    ? await tx.paymentAuthorization.update({ where: { id: same.id }, data: card })
    : await tx.paymentAuthorization.create({ data: { ...card, mode: txn.mode, customerId: txn.customerId, signature: a.signature } });
  return { authorizationId: saved.id, label: cardLabel(card) };
}

/** The buyer asked to use the card they pay with for the automatic payments from now on (portal). */
const wantsCardSaved = (txn: Pick<Transaction, 'meta'>) => Boolean((txn.meta as { saveCard?: boolean } | null)?.saveCard);

// ---------------------------------------------------------------- monthly payments

const lockPlan = (tx: Tx, id: string) => tx.$queryRaw`SELECT id FROM "Plan" WHERE id = ${id} FOR UPDATE`;

/**
 * A monthly payment succeeded (our automatic charge, or the buyer through a pay link). Marks the
 * installment PAID, moves the plan on (ACTIVE again if it was late, COMPLETED after the last one),
 * and sends the receipt. If the installment was already paid, or the plan cancelled, the money is
 * still recorded but flagged: it needs a refund.
 */
async function completeInstallment(txn: Transaction, v: Verified): Promise<ConfirmOutcome> {
  if (!txn.planId || !txn.installmentId) return flag(txn, v, 'Installment payment without a plan');
  const plan = await db.plan.findUnique({ where: { id: txn.planId }, include: { merchant: true } });
  if (!plan) return flag(txn, v, 'Installment payment for a missing plan');
  const t = termsOf(plan.terms);

  const problems = paymentProblems(v, { amountKobo: txn.amountKobo, currency: t.currency, subaccount: subaccountFor(plan.merchant, txn.mode) });
  if (problems.length) return flag(txn, v, `Payment doesn't match: ${problems.join('; ')}`);

  const split = splitOf(v, txn.pvFeeKobo);
  const paidAt = v.paid_at ? new Date(v.paid_at) : new Date();
  const paidFields = {
    status: 'SUCCESS' as const,
    paidAt,
    channel: v.channel,
    paystackFeeKobo: split.paystackFeeKobo,
    pvFeeKobo: split.pvFeeKobo,
    merchantNetKobo: split.merchantNetKobo,
    failureReason: null,
    raw: toJson(withoutSecrets(v)),
  };
  const ledger = ledgerLines(split).map((l) => ({ mode: txn.mode, transactionId: txn.id, account: l.account, amountKobo: l.amountKobo }));

  const result = await db.$transaction(async (tx) => {
    await lockPlan(tx, plan.id);
    await lock(tx, 'Transaction', txn.id);
    const fresh = await tx.transaction.findUniqueOrThrow({ where: { id: txn.id } });
    if (fresh.status === 'SUCCESS') return { kind: 'already' as const };
    const p = await tx.plan.findUniqueOrThrow({ where: { id: plan.id }, include: { installments: true } });
    const inst = p.installments.find((i) => i.id === txn.installmentId)!;

    if (!isPlanOpen(p.status) || !isInstallmentUnpaid(inst.status)) {
      const reason = isPlanOpen(p.status)
        ? `Installment ${inst.sequence} was already paid by another payment. Refund this one.`
        : `The plan was ${p.status.toLowerCase().replace('_', ' ')} when this payment came in. Refund it.`;
      await tx.transaction.update({ where: { id: txn.id }, data: { ...paidFields, needsReview: true, reviewNote: reason } });
      await tx.ledgerEntry.createMany({ data: ledger });
      return { kind: 'review' as const, reason };
    }

    await tx.transaction.update({ where: { id: txn.id }, data: paidFields });
    await tx.ledgerEntry.createMany({ data: ledger });
    await tx.installment.update({
      where: { id: inst.id },
      data: { status: nextInstallmentStatus(inst.status as InstallmentStatus, 'PAID'), paidAt, nextAttemptAt: null },
    });
    const statuses = p.installments.map((i) => (i.id === inst.id ? 'PAID' : i.status) as InstallmentStatus);
    const status = settlePlanStatus(p.status as PlanStatus, statuses);
    const nextDue = p.installments
      .filter((i) => i.id !== inst.id && isInstallmentUnpaid(i.status))
      .map((i) => i.dueDate)
      .sort((a, b) => a.getTime() - b.getTime())[0];
    // Paid in the portal with "use this card for my automatic payments": the card replaces the old one.
    const card = wantsCardSaved(txn) && status !== 'COMPLETED' ? await saveCard(tx, txn, v) : null;
    await tx.plan.update({
      where: { id: p.id },
      data: {
        status,
        amountPaidKobo: { increment: inst.amountKobo },
        nextDueDate: nextDue ?? null,
        completedAt: status === 'COMPLETED' ? paidAt : null,
        ...(card ? { authorizationId: card.authorizationId, autopay: true } : {}),
      },
    });
    return { kind: 'paid' as const, before: p.status, status, installmentId: inst.id, card: card?.label ?? null };
  });

  if (result.kind === 'already') return { outcome: 'already', planId: txn.planId };
  if (result.kind === 'review') {
    logger.error({ reference: txn.paystackRef, reason: result.reason }, 'payment flagged for review');
    await audit({ actorType: 'SYSTEM', merchantId: txn.merchantId, action: 'payment.flagged', targetType: 'transaction', targetId: txn.id, after: { reason: result.reason } });
    return { outcome: 'review', reason: result.reason, planId: txn.planId };
  }

  logger.info({ planId: plan.id, reference: txn.paystackRef, status: result.status }, '✅ installment paid');
  if (result.card) {
    await audit({ actorType: 'CUSTOMER', actorId: txn.customerId, merchantId: plan.merchantId, action: 'plan.card_changed', targetType: 'plan', targetId: plan.id, after: { card: result.card, via: 'payment' } });
  }
  if (result.status !== result.before) {
    await audit({
      actorType: 'SYSTEM',
      merchantId: plan.merchantId,
      action: result.status === 'COMPLETED' ? 'plan.completed' : 'plan.caught_up',
      targetType: 'plan',
      targetId: plan.id,
      before: { status: result.before },
      after: { status: result.status, reference: txn.paystackRef },
    });
  }
  try {
    const full = await loadFullPlan(plan.id);
    const inst = full.installments.find((i) => i.id === result.installmentId)!;
    const paidCard = v.authorization?.last4 ? cardLabel({ cardType: v.authorization.card_type ?? null, last4: v.authorization.last4 }) : '';
    await sendInstallmentReceipt(full, inst, { ...txn, paidAt }, paidCard);
    if (result.status === 'COMPLETED') await sendPlanCompleted(full);
  } catch (err) {
    logger.error({ err, planId: plan.id }, 'payment emails could not be queued');
  }
  await emitPaymentEvent('payment.succeeded', { ...txn, planId: plan.id });
  if (result.status === 'COMPLETED') await emitPlanEvent('plan.completed', plan);
  return { outcome: 'completed', planId: plan.id };
}

/**
 * Our automatic charge of the saved card failed: the installment becomes FAILED (or stays
 * OVERDUE), the next try is set from the store's retry days, and the buyer gets a "Pay now" email.
 */
export async function installmentChargeFailed(txnId: string): Promise<void> {
  const txn = await db.transaction.findUniqueOrThrow({ where: { id: txnId } });
  if (!txn.planId || !txn.installmentId) return;
  const planId = txn.planId;
  const changed = await db.$transaction(async (tx) => {
    await lockPlan(tx, planId);
    const p = await tx.plan.findUniqueOrThrow({ where: { id: planId } });
    const inst = await tx.installment.findUniqueOrThrow({ where: { id: txn.installmentId! } });
    if (!isPlanOpen(p.status) || !isInstallmentUnpaid(inst.status)) return null;
    // An early charge (before the due date) that fails changes nothing: the due date still comes.
    const retryAt = inst.status === 'UPCOMING' ? null : nextRetryAt(inst.dueDate, termsOf(p.terms).retryDays, today());
    const status = canInstallment(inst.status as InstallmentStatus, 'CHARGE_FAILED') ? nextInstallmentStatus(inst.status as InstallmentStatus, 'CHARGE_FAILED') : inst.status;
    await tx.installment.update({ where: { id: inst.id }, data: { status, nextAttemptAt: retryAt } });
    return { retryAt };
  });
  if (!changed) return;
  logger.warn({ planId, reference: txn.paystackRef, retryAt: changed.retryAt }, 'automatic charge failed');
  try {
    const full = await loadFullPlan(planId);
    const inst = full.installments.find((i) => i.id === txn.installmentId)!;
    await sendChargeFailed(full, inst, txn, changed.retryAt);
  } catch (err) {
    logger.error({ err, planId }, 'charge failed email could not be queued');
  }
  await emitPaymentEvent('payment.failed', txn);
}

// ---------------------------------------------------------------- payoff (customer portal)

interface PayoffMeta {
  sequences?: number[];
  discountKobo?: string;
}

/**
 * The buyer paid everything that was left (portal). Every unpaid installment becomes PAID and the
 * plan PAID_OFF. The amount was worked out when the payment started; if the plan changed since
 * (a monthly payment came in meanwhile), the money is recorded but flagged: someone checks it and
 * refunds what is too much.
 */
async function completePayoff(txn: Transaction, v: Verified): Promise<ConfirmOutcome> {
  if (!txn.planId) return flag(txn, v, 'Payoff without a plan');
  const plan = await db.plan.findUnique({ where: { id: txn.planId }, include: { merchant: true } });
  if (!plan) return flag(txn, v, 'Payoff for a missing plan');
  const t = termsOf(plan.terms);

  const problems = paymentProblems(v, { amountKobo: txn.amountKobo, currency: t.currency, subaccount: subaccountFor(plan.merchant, txn.mode) });
  if (problems.length) return flag(txn, v, `Payment doesn't match: ${problems.join('; ')}`);

  const split = splitOf(v, txn.pvFeeKobo);
  const paidAt = v.paid_at ? new Date(v.paid_at) : new Date();
  const paidFields = {
    status: 'SUCCESS' as const,
    paidAt,
    channel: v.channel,
    paystackFeeKobo: split.paystackFeeKobo,
    pvFeeKobo: split.pvFeeKobo,
    merchantNetKobo: split.merchantNetKobo,
    failureReason: null,
    raw: toJson(withoutSecrets(v)),
  };
  const ledger = ledgerLines(split).map((l) => ({ mode: txn.mode, transactionId: txn.id, account: l.account, amountKobo: l.amountKobo }));
  const meta = (txn.meta ?? {}) as PayoffMeta;

  const result = await db.$transaction(async (tx) => {
    await lockPlan(tx, plan.id);
    await lock(tx, 'Transaction', txn.id);
    const fresh = await tx.transaction.findUniqueOrThrow({ where: { id: txn.id } });
    if (fresh.status === 'SUCCESS') return { kind: 'already' as const };
    const p = await tx.plan.findUniqueOrThrow({ where: { id: plan.id }, include: { installments: true } });
    const q = payoffQuote(t, p.installments as PayoffInstallment[]);
    const same = q && q.chargeKobo === txn.amountKobo && q.sequences.join(',') === (meta.sequences ?? []).join(',');

    if (!isPlanOpen(p.status) || !same) {
      const reason = !isPlanOpen(p.status)
        ? `The plan was ${p.status.toLowerCase().replace('_', ' ')} when this payoff came in. Refund it.`
        : 'The plan changed before this payoff came in (another payment was made). Check it and refund what is too much.';
      await tx.transaction.update({ where: { id: txn.id }, data: { ...paidFields, needsReview: true, reviewNote: reason } });
      await tx.ledgerEntry.createMany({ data: ledger });
      return { kind: 'review' as const, reason };
    }

    await tx.transaction.update({ where: { id: txn.id }, data: paidFields });
    await tx.ledgerEntry.createMany({ data: ledger });
    const unpaid = p.installments.filter((i) => isInstallmentUnpaid(i.status));
    for (const i of unpaid) {
      await tx.installment.update({ where: { id: i.id }, data: { status: nextInstallmentStatus(i.status as InstallmentStatus, 'PAID'), paidAt, nextAttemptAt: null } });
    }
    const status = settlePlanStatus(p.status as PlanStatus, p.installments.map(() => 'PAID' as const), { payoff: true });
    await tx.plan.update({
      where: { id: p.id },
      data: { status, amountPaidKobo: { increment: q.balanceKobo - q.discountKobo }, nextDueDate: null, completedAt: paidAt },
    });
    return { kind: 'paid' as const, before: p.status, status, q };
  });

  if (result.kind === 'already') return { outcome: 'already', planId: txn.planId };
  if (result.kind === 'review') {
    logger.error({ reference: txn.paystackRef, reason: result.reason }, 'payment flagged for review');
    await audit({ actorType: 'SYSTEM', merchantId: txn.merchantId, action: 'payment.flagged', targetType: 'transaction', targetId: txn.id, after: { reason: result.reason } });
    return { outcome: 'review', reason: result.reason, planId: txn.planId };
  }

  logger.info({ planId: plan.id, reference: txn.paystackRef }, '✅ plan paid off');
  await audit({
    actorType: 'SYSTEM',
    merchantId: plan.merchantId,
    action: 'plan.paid_off',
    targetType: 'plan',
    targetId: plan.id,
    before: { status: result.before },
    after: { status: result.status, reference: txn.paystackRef, amountKobo: txn.amountKobo.toString(), discountKobo: result.q.discountKobo.toString() },
  });
  try {
    await sendPlanCompleted(await loadFullPlan(plan.id), { payoff: { chargeKobo: txn.amountKobo, discountKobo: result.q.discountKobo, reference: txn.paystackRef, paidAt } });
  } catch (err) {
    logger.error({ err, planId: plan.id }, 'payoff emails could not be queued');
  }
  await emitPaymentEvent('payment.succeeded', { ...txn, planId: plan.id });
  await emitPlanEvent('plan.paid_off', plan, { extra: { discountKobo: result.q.discountKobo } });
  return { outcome: 'completed', planId: plan.id };
}

// ---------------------------------------------------------------- card check (customer portal)

export interface CardCheckMeta {
  planId?: string;
  currency?: string;
  /** set once the payment is processed: the card became the plan's card */
  cardSaved?: boolean;
  card?: string;
  refunds?: unknown[];
}

/**
 * A small payment that proves a new card works and gets Paystack to give us a reusable code for
 * it. It goes to PennyVault (no store subaccount) and is refunded at once; PennyVault pays
 * Paystack's small fee. The card then replaces the plan's card and automatic payments are on.
 */
async function completeCardCheck(txn: Transaction, v: Verified): Promise<ConfirmOutcome> {
  const meta = (txn.meta ?? {}) as CardCheckMeta;
  const plan = meta.planId ? await db.plan.findUnique({ where: { id: meta.planId } }) : null;
  if (!plan) return flag(txn, v, 'Card check without a plan. Refund it.');
  const problems = paymentProblems(v, { amountKobo: txn.amountKobo, currency: meta.currency ?? termsOf(plan.terms).currency, subaccount: null });
  if (problems.length) return flag(txn, v, `Card check doesn't match: ${problems.join('; ')}. Refund it.`);

  const amount = BigInt(v.amount);
  const fee = BigInt(v.fees ?? 0);
  const paidAt = v.paid_at ? new Date(v.paid_at) : new Date();
  const result = await db.$transaction(async (tx) => {
    await lockPlan(tx, plan.id);
    await lock(tx, 'Transaction', txn.id);
    const fresh = await tx.transaction.findUniqueOrThrow({ where: { id: txn.id } });
    if (fresh.status !== 'PENDING') return null;
    const p = await tx.plan.findUniqueOrThrow({ where: { id: plan.id } });
    const card = isPlanOpen(p.status) ? await saveCard(tx, txn, v) : null;
    if (card) await tx.plan.update({ where: { id: p.id }, data: { authorizationId: card.authorizationId, autopay: true } });
    await tx.transaction.update({
      where: { id: txn.id },
      data: {
        status: 'SUCCESS',
        paidAt,
        channel: v.channel,
        paystackFeeKobo: fee,
        pvFeeKobo: amount - fee,
        merchantNetKobo: 0n,
        failureReason: null,
        raw: toJson(withoutSecrets(v)),
        meta: toJson({ ...meta, cardSaved: Boolean(card), card: card?.label }),
      },
    });
    await tx.ledgerEntry.createMany({
      data: [
        { mode: txn.mode, transactionId: txn.id, account: 'CUSTOMER_PAYMENT', amountKobo: amount },
        ...(fee ? [{ mode: txn.mode, transactionId: txn.id, account: 'PAYSTACK_FEE', amountKobo: -fee }] : []),
        { mode: txn.mode, transactionId: txn.id, account: 'PV_REVENUE', amountKobo: -(amount - fee) },
      ],
    });
    return { card };
  });
  if (!result) return { outcome: 'already', planId: plan.id };

  // Give the money back straight away. If Paystack refuses, someone refunds it by hand.
  try {
    const r = await paystack.refund({ mode: txn.mode, currency: txn.currency }, { transaction: txn.paystackRef, amount, merchant_note: 'Card check for a new card (PennyVault)', customer_note: 'Card check refunded' });
    await db.$transaction(async (tx) => {
      await lock(tx, 'Transaction', txn.id);
      const fresh = await tx.transaction.findUniqueOrThrow({ where: { id: txn.id } });
      const m = (fresh.meta ?? {}) as CardCheckMeta;
      await tx.transaction.update({
        where: { id: txn.id },
        data: {
          refundedKobo: amount,
          status: 'REFUNDED',
          meta: toJson({ ...m, refunds: [...(m.refunds ?? []), { paystackId: r.id, status: r.status, amountKobo: amount, at: new Date().toISOString() }] }),
        },
      });
      await tx.ledgerEntry.createMany({
        data: [
          { mode: txn.mode, transactionId: txn.id, account: 'PV_REVENUE', amountKobo: amount },
          { mode: txn.mode, transactionId: txn.id, account: 'REFUND', amountKobo: -amount },
        ],
      });
    });
  } catch (err) {
    logger.error({ err, reference: txn.paystackRef }, 'card check could not be refunded');
    await db.transaction.update({ where: { id: txn.id }, data: { needsReview: true, reviewNote: 'Card check could not be refunded automatically. Refund it by hand.' } });
  }

  if (result.card) {
    logger.info({ planId: plan.id, reference: txn.paystackRef }, '💳 plan card changed');
    await audit({ actorType: 'CUSTOMER', actorId: txn.customerId, merchantId: plan.merchantId, action: 'plan.card_changed', targetType: 'plan', targetId: plan.id, after: { card: result.card.label, via: 'card_check' } });
    try {
      await sendCardChanged(await loadFullPlan(plan.id), result.card.label, txn);
    } catch (err) {
      logger.error({ err, planId: plan.id }, 'card changed email could not be queued');
    }
  }
  return { outcome: 'completed', planId: plan.id };
}

// ---------------------------------------------------------------- emails after a new plan

async function sendPlanEmails(created: Created, q: Quote, txn: Transaction, v: Verified): Promise<void> {
  const plan = await db.plan.findUniqueOrThrow({ where: { id: created.planId }, include: { customer: true, merchant: true } });
  const m = (k: bigint) => formatMoney(k, q.currency);
  const store = plan.merchant.businessName;
  const first = q.schedule[0];
  const next = q.schedule[1];
  const paidOn = formatLongDate((v.paid_at ?? new Date().toISOString()).slice(0, 10));
  const schedule = q.schedule.map((l, i) => `${formatLongDate(l.dueDate)}: ${m(l.chargeKobo)}${i === 0 ? ' (paid)' : ''}`).join('\n');
  const common = { mode: plan.mode, channel: 'EMAIL' as const, planId: plan.id };

  await notify({
    ...common,
    to: plan.customer.email,
    template: 'customer_plan_created',
    dedupeKey: `plan-created-${plan.id}`,
    data: {
      name: plan.customer.firstName,
      store,
      item: plan.itemName,
      total: m(q.customerTotalKobo),
      tenure: String(q.tenure),
      schedule,
      card: plan.autopay && created.cardLabel ? created.cardLabel : '',
      release: RELEASE_BUYER[plan.releasePolicy](store),
      contact: plan.merchant.supportEmail ?? plan.merchant.email,
      link: portalLink(plan.customerId, plan.id),
    },
  });
  await notify({
    ...common,
    to: plan.customer.email,
    template: 'customer_payment_receipt',
    dedupeKey: `receipt-${txn.id}`,
    data: {
      name: plan.customer.firstName,
      store,
      item: plan.itemName,
      amount: m(first.chargeKobo),
      sequence: '1',
      tenure: String(q.tenure),
      date: paidOn,
      card: created.cardLabel ?? '',
      reference: txn.paystackRef,
      remaining: m(q.customerTotalKobo - first.chargeKobo),
      next: next ? `${m(next.chargeKobo)} on ${formatLongDate(next.dueDate)}` : '',
      last: next ? 'no' : 'yes',
      link: portalLink(plan.customerId, plan.id),
    },
  });
  await notify({
    ...common,
    to: plan.merchant.email,
    template: 'merchant_new_plan',
    dedupeKey: `merchant-new-plan-${plan.id}`,
    data: {
      store,
      customer: `${plan.customer.firstName} ${plan.customer.lastName}`,
      customerEmail: plan.customer.email,
      item: plan.itemName,
      tenure: String(q.tenure),
      total: m(q.customerTotalKobo),
      first: m(first.chargeKobo),
      release: RELEASE_STORE[plan.releasePolicy],
      test: plan.mode === 'TEST' ? 'yes' : '',
      link: `${config.MERCHANT_APP_URL}/dashboard/installments`,
    },
  });
}

```
