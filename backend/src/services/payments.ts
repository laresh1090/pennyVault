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
 */

import type { Mode, ReleasePolicy, Transaction } from '@prisma/client';
import { db, toJson, type Tx } from '../db';
import { config } from '../config';
import { logger } from '../logger';
import { audit } from '../lib/audit';
import { encrypt } from '../lib/crypto';
import { parseDay } from '../lib/dates';
import { formatLongDate, formatMoney } from '../lib/format';
import { paystack, type Verified } from '../lib/paystack';
import { quoteFromJson, quoteToJson, type Quote } from './quote';
import { nextInstallmentStatus, settlePlanStatus } from './plan-state';
import { subaccountFor } from './subaccounts';
import { notify } from './notifications';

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
  if (txn.status === 'SUCCESS') return { outcome: 'already', planId: txn.planId };
  if (txn.needsReview) return { outcome: 'review', reason: txn.reviewNote ?? 'Waiting for review', planId: txn.planId };

  const v = await paystack.verify(mode, reference);
  if (v.status !== 'success') {
    if (v.status === 'failed' && txn.status === 'PENDING') {
      const reason = v.gateway_response || 'The payment was declined';
      await db.transaction.update({ where: { id: txn.id }, data: { status: 'FAILED', failureReason: reason, raw: toJson(withoutSecrets(v)) } });
      return { outcome: 'failed', reason };
    }
    return { outcome: 'pending' };
  }

  if (txn.kind !== 'FIRST_INSTALLMENT') {
    // Monthly charges and payoffs arrive with collections (M7). Never drop money silently.
    return flag(txn, v, `A ${txn.kind} payment can't be processed yet`);
  }
  return completeFirstInstallment(txn, v);
}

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
    let authorizationId: string | null = null;
    let cardLabel: string | null = null;
    const a = v.authorization;
    if (a?.reusable && a.authorization_code && (a.channel === 'card' || v.channel === 'card')) {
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
      authorizationId = saved.id;
      cardLabel = `${card.cardType ? `${card.cardType[0].toUpperCase()}${card.cardType.slice(1)} ` : ''}card ending ${card.last4}`;
    }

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
  return { outcome: 'completed', planId: result.planId };
}

// ---------------------------------------------------------------- emails after a new plan

const RELEASE_BUYER: Record<ReleasePolicy, (store: string) => string> = {
  ON_FIRST_PAYMENT: (s) => `${s} will give you the item now that your first payment is in.`,
  ON_FULL_PAYMENT: (s) => `${s} keeps the item for you and gives it to you after your last payment.`,
  MERCHANT_DECIDES: (s) => `${s} will tell you when you can collect the item.`,
};
const RELEASE_STORE: Record<ReleasePolicy, string> = {
  ON_FIRST_PAYMENT: 'Your rules: the buyer gets the item after this first payment.',
  ON_FULL_PAYMENT: 'Your rules: keep the item until the last payment is in.',
  MERCHANT_DECIDES: 'Your rules: you decide when the buyer collects the item. Let them know.',
};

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

