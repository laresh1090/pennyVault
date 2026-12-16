/*
 * The emails sent about a plan after it is created: reminders, overdue notices, failed charges,
 * receipts, "paid in full" (or paid off early), expiring cards, a changed card, and the store's alerts.
 *
 * Buyer emails link to the customer portal with a signed sign-in link that opens this plan
 * (lib/paylink.ts portalLink, 7 days): from there the buyer pays, pays off or changes card.
 *
 * Every function here only QUEUES a message (notify) with a dedupe key that names exactly what it
 * is about, so a job that runs twice, or a retried webhook, never sends anything twice.
 * Amounts are what the CARD is charged (the frozen quote's chargeKobo, convenience fee included)
 * plus any late fee, never the plan's internal installment amount.
 */

import type { Installment, Merchant, Customer, PaymentAuthorization, Plan, ReleasePolicy } from '@prisma/client';
import { db } from '../db';
import { logger } from '../logger';
import { config } from '../config';
import { daysBetween, formatDay, today } from '../lib/dates';
import { formatLongDate, formatMoney } from '../lib/format';
import { portalLink } from '../lib/paylink';
import { notify } from './notifications';
import { flag } from '../lib/flags';
import { hasSms, type Template } from './templates';
import { chargeFor, termsOf, type PlanTerms } from './collections-rules';
import { isInstallmentUnpaid } from './plan-state';

export type FullPlan = Plan & {
  customer: Customer;
  merchant: Merchant;
  authorization: PaymentAuthorization | null;
  installments: Installment[];
};

export const loadFullPlan = (id: string) =>
  db.plan.findUniqueOrThrow({
    where: { id },
    include: { customer: true, merchant: true, authorization: true, installments: { orderBy: { sequence: 'asc' } } },
  });

export const RELEASE_BUYER: Record<ReleasePolicy, (store: string) => string> = {
  ON_FIRST_PAYMENT: (s) => `${s} will give you the item now that your first payment is in.`,
  ON_FULL_PAYMENT: (s) => `${s} keeps the item for you and gives it to you after your last payment.`,
  MERCHANT_DECIDES: (s) => `${s} will tell you when you can collect the item.`,
};
export const RELEASE_STORE: Record<ReleasePolicy, string> = {
  ON_FIRST_PAYMENT: 'Your rules: the buyer gets the item after this first payment.',
  ON_FULL_PAYMENT: 'Your rules: keep the item until the last payment is in.',
  MERCHANT_DECIDES: 'Your rules: you decide when the buyer collects the item. Let them know.',
};

/** "Visa card ending 4081" (or "" without a card). */
export function cardLabel(a: { cardType: string | null; last4: string } | null): string {
  if (!a) return '';
  const t = a.cardType?.trim();
  return `${t ? `${t[0].toUpperCase()}${t.slice(1)} ` : ''}card ending ${a.last4}`;
}

/** The card that WILL be charged automatically, or "" if this plan isn't on autopay. */
export const autopayCard = (p: FullPlan) => (p.autopay && !p.chargesStopped && p.authorization && !p.authorization.revokedAt ? cardLabel(p.authorization) : '');

/** What the card still has to pay on this plan (charges + late fees of unpaid installments). */
export function remainingCharge(p: FullPlan, t: PlanTerms): bigint {
  return p.installments.filter((i) => isInstallmentUnpaid(i.status)).reduce((n, i) => n + chargeFor(t.quote, i.sequence, i.lateFeeKobo).chargeKobo, 0n);
}

const contactOf = (p: FullPlan) => p.merchant.supportEmail ?? p.merchant.email;
const planLink = (p: FullPlan) => `${config.MERCHANT_APP_URL}/dashboard/installments/${p.id}`;
const testFlag = (p: FullPlan) => (p.mode === 'TEST' ? 'yes' : '');
const fullName = (c: Customer) => `${c.firstName} ${c.lastName}`.trim();
const common = (p: FullPlan) => ({ mode: p.mode, channel: 'EMAIL' as const, planId: p.id });
/** The buyer's sign-in link to the portal, opening this plan. */
const buyerLink = (p: Pick<FullPlan, 'id' | 'customerId'>) => portalLink(p.customerId, p.id);

/**
 * The same message as a text, when: the template has an SMS version, SMS is on for this store
 * (flag sms_enabled), the buyer gave a phone number and kept SMS reminders on. Never throws.
 */
async function smsCopy(p: FullPlan, template: Template, data: Record<string, string>, dedupeKey: string): Promise<void> {
  try {
    if (!hasSms(template) || !p.customer.phone || !p.customer.remindSms) return;
    if (!(await flag('sms_enabled', undefined, p.merchantId))) return;
    await notify({ mode: p.mode, channel: 'SMS', planId: p.id, to: p.customer.phone, template, data, dedupeKey: `${dedupeKey}-sms` });
  } catch (err) {
    logger.error({ err, planId: p.id, template }, 'SMS could not be queued');
  }
}

/** Data for customer_payment_reminder, shared with the store's "Send reminder" button. */
export function reminderData(p: FullPlan, inst: Installment, t: PlanTerms, on: Date = today()): Record<string, string> {
  const m = (k: bigint) => formatMoney(k, t.currency);
  const due = formatDay(inst.dueDate);
  const late = inst.dueDate < on || inst.status === 'OVERDUE' || inst.status === 'FAILED';
  const isToday = !late && daysBetween(on, inst.dueDate) === 0;
  return {
    name: p.customer.firstName,
    store: p.merchant.businessName,
    item: p.itemName,
    amount: m(chargeFor(t.quote, inst.sequence, inst.lateFeeKobo).chargeKobo),
    sequence: String(inst.sequence),
    tenure: String(p.tenure),
    date: formatLongDate(due),
    when: late ? 'now' : isToday ? 'today' : `on ${formatLongDate(due)}`,
    overdue: late ? 'yes' : '',
    card: autopayCard(p),
    remaining: m(remainingCharge(p, t)),
    contact: contactOf(p),
    link: buyerLink(p),
  };
}

/** A scheduled reminder (before the due date, on the day, or overdue 1/3/7). */
export async function sendReminder(p: FullPlan, inst: Installment, kind: string, on: Date): Promise<void> {
  const t = termsOf(p.terms);
  const dedupeKey = `remind-${inst.id}-${kind}`;
  if (kind.startsWith('overdue-')) {
    const data = {
      ...reminderData(p, inst, t, on),
      days: `${daysBetween(inst.dueDate, on)} day${daysBetween(inst.dueDate, on) === 1 ? '' : 's'}`,
      lateFee: inst.lateFeeKobo > 0n ? formatMoney(inst.lateFeeKobo, t.currency) : '',
    };
    if (p.customer.remindEmail) await notify({ ...common(p), to: p.customer.email, template: 'customer_payment_overdue', dedupeKey, data });
    await smsCopy(p, 'customer_payment_overdue', data, dedupeKey);
    return;
  }
  const data = reminderData(p, inst, t, on);
  if (p.customer.remindEmail) await notify({ ...common(p), to: p.customer.email, template: 'customer_payment_reminder', dedupeKey, data });
  await smsCopy(p, 'customer_payment_reminder', data, dedupeKey);
}

/** After an automatic charge failed. */
export async function sendChargeFailed(p: FullPlan, inst: Installment, txn: { id: string; amountKobo: bigint; failureReason: string | null }, retryAt: Date | null): Promise<void> {
  const t = termsOf(p.terms);
  const data = {
    name: p.customer.firstName,
    store: p.merchant.businessName,
    item: p.itemName,
    amount: formatMoney(txn.amountKobo, t.currency),
    sequence: String(inst.sequence),
    tenure: String(p.tenure),
    card: cardLabel(p.authorization) || 'card',
    reason: (txn.failureReason || 'the bank declined it').replace(/\.$/, ''),
    retry: retryAt ? formatLongDate(formatDay(retryAt)) : '',
    contact: contactOf(p),
    link: buyerLink(p),
  };
  const dedupeKey = `charge-failed-${txn.id}`;
  await notify({ ...common(p), to: p.customer.email, template: 'customer_charge_failed', dedupeKey, data });
  await smsCopy(p, 'customer_charge_failed', data, dedupeKey);
}

/** Receipt for a monthly payment (the first payment's receipt is sent by payments.ts). */
/** card: "Visa ending 4081" or ''; method: how a payment recorded by the store was made ("cash, recorded by Ade Motors"). */
export async function sendInstallmentReceipt(p: FullPlan, inst: Installment, txn: { id: string; amountKobo: bigint; paystackRef: string; paidAt: Date | null }, card: string, method = ''): Promise<void> {
  const t = termsOf(p.terms);
  const m = (k: bigint) => formatMoney(k, t.currency);
  const next = p.installments.find((i) => isInstallmentUnpaid(i.status));
  await notify({
    ...common(p),
    to: p.customer.email,
    template: 'customer_payment_receipt',
    dedupeKey: `receipt-${txn.id}`,
    data: {
      name: p.customer.firstName,
      store: p.merchant.businessName,
      item: p.itemName,
      amount: m(txn.amountKobo),
      sequence: String(inst.sequence),
      tenure: String(p.tenure),
      date: formatLongDate(formatDay(txn.paidAt ?? new Date())),
      card,
      method,
      reference: txn.paystackRef,
      remaining: m(remainingCharge(p, t)),
      next: next ? `${m(chargeFor(t.quote, next.sequence, next.lateFeeKobo).chargeKobo)} on ${formatLongDate(formatDay(next.dueDate))}` : '',
      last: next ? 'no' : 'yes',
      link: buyerLink(p),
    },
  });
}

export interface PayoffDone {
  chargeKobo: bigint;
  discountKobo: bigint;
  reference: string;
  paidAt: Date;
}

/**
 * The last payment is in (or the buyer paid everything off early): tell the buyer and the store.
 * The total is what the buyer really paid: every successful payment, refunds taken off.
 */
export async function sendPlanCompleted(p: FullPlan, opts: { payoff?: PayoffDone } = {}): Promise<void> {
  const t = termsOf(p.terms);
  const paid = await db.transaction.aggregate({ where: { planId: p.id, kind: { in: ['FIRST_INSTALLMENT', 'INSTALLMENT', 'PAYOFF'] }, status: { in: ['SUCCESS', 'PARTIALLY_REFUNDED'] }, needsReview: false }, _sum: { amountKobo: true, refundedKobo: true } });
  const total = formatMoney((paid._sum.amountKobo ?? 0n) - (paid._sum.refundedKobo ?? 0n), t.currency);
  const po = opts.payoff;
  const payoff = po ? `You paid off the plan early with ${formatMoney(po.chargeKobo, t.currency)} on ${formatLongDate(formatDay(po.paidAt))} (reference ${po.reference}).${po.discountKobo > 0n ? ` The early payoff discount saved you ${formatMoney(po.discountKobo, t.currency)}.` : ''}` : '';
  const store = p.merchant.businessName;
  await notify({
    ...common(p),
    to: p.customer.email,
    template: 'customer_plan_completed',
    dedupeKey: `plan-completed-${p.id}`,
    data: {
      name: p.customer.firstName,
      store,
      item: p.itemName,
      total,
      payoff,
      release: p.releaseStatus === 'RELEASED' ? '' : RELEASE_BUYER[p.releasePolicy](store),
      contact: contactOf(p),
      link: buyerLink(p),
    },
  });
  await notify({
    ...common(p),
    to: p.merchant.email,
    template: 'merchant_plan_completed',
    dedupeKey: `merchant-plan-completed-${p.id}`,
    data: {
      store,
      customer: fullName(p.customer),
      item: p.itemName,
      total,
      payoff: po ? `Paid off early${po.discountKobo > 0n ? ` with your ${formatMoney(po.discountKobo, t.currency)} early payoff discount` : ''}.` : '',
      release: p.releaseStatus === 'RELEASED' ? '' : 'Remember to hand over the item and mark it released in your dashboard.',
      test: testFlag(p),
      link: planLink(p),
    },
  });
}

/** An installment just went overdue: tell the store (once per installment). */
export async function sendMerchantOverdue(p: FullPlan, inst: Installment): Promise<void> {
  const t = termsOf(p.terms);
  await notify({
    ...common(p),
    to: p.merchant.email,
    template: 'merchant_plan_overdue',
    dedupeKey: `merchant-overdue-${inst.id}`,
    data: {
      store: p.merchant.businessName,
      customer: fullName(p.customer),
      customerEmail: p.customer.email,
      item: p.itemName,
      amount: formatMoney(chargeFor(t.quote, inst.sequence, inst.lateFeeKobo).chargeKobo, t.currency),
      sequence: String(inst.sequence),
      tenure: String(p.tenure),
      date: formatLongDate(formatDay(inst.dueDate)),
      grace: String(t.graceDays),
      test: testFlag(p),
      link: planLink(p),
    },
  });
}

/** The plan went past the grace days. */
/** action: what the store's default setting did to the plan (plan-defaults.ts applyDefaultAction). */
export async function sendMerchantDefaulted(p: FullPlan, daysLate: number, action = ''): Promise<void> {
  const t = termsOf(p.terms);
  const owed = p.installments.filter((i) => i.status === 'OVERDUE').reduce((n, i) => n + chargeFor(t.quote, i.sequence, i.lateFeeKobo).chargeKobo, 0n);
  await notify({
    ...common(p),
    to: p.merchant.email,
    template: 'merchant_plan_defaulted',
    // once per time the plan defaults (it can recover and default again)
    dedupeKey: `merchant-defaulted-${p.id}-${p.installments.filter((i) => i.status === 'OVERDUE').map((i) => i.sequence)[0] ?? 0}`,
    data: {
      store: p.merchant.businessName,
      customer: fullName(p.customer),
      customerEmail: p.customer.email,
      item: p.itemName,
      days: String(daysLate),
      grace: String(t.graceDays),
      owed: formatMoney(owed, t.currency),
      action,
      test: testFlag(p),
      link: planLink(p),
    },
  });
}

/** The saved card expires before the plan's last payment (once per plan and card). */
export async function sendCardExpiring(p: FullPlan, lastDue: Date): Promise<void> {
  const a = p.authorization;
  if (!a) return;
  const month = new Date(Date.UTC(Number(a.expYear) < 100 ? 2000 + Number(a.expYear) : Number(a.expYear), Number(a.expMonth) - 1, 1));
  await notify({
    ...common(p),
    to: p.customer.email,
    template: 'customer_card_expiring',
    dedupeKey: `card-expiring-${p.id}-${a.id}`,
    data: {
      name: p.customer.firstName,
      store: p.merchant.businessName,
      item: p.itemName,
      card: cardLabel(a),
      expiry: month.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
      last: formatLongDate(formatDay(lastDue)),
      contact: contactOf(p),
      link: buyerLink(p),
    },
  });
}

/** Paystack could not finish a refund the store asked for. */
export async function sendRefundFailed(p: FullPlan, txn: { paystackRef: string }, amountKobo: bigint, refundId: string): Promise<void> {
  const t = termsOf(p.terms);
  await notify({
    ...common(p),
    to: p.merchant.email,
    template: 'merchant_refund_failed',
    dedupeKey: `refund-failed-${refundId}`,
    data: {
      store: p.merchant.businessName,
      customer: fullName(p.customer),
      amount: formatMoney(amountKobo, t.currency),
      reference: txn.paystackRef,
      test: testFlag(p),
      link: planLink(p),
    },
  });
}

/** The buyer saved a new card for the automatic payments (portal). Sent so they notice if it wasn't them. */
export async function sendCardChanged(p: FullPlan, card: string, txn: { id: string }): Promise<void> {
  await notify({
    ...common(p),
    to: p.customer.email,
    template: 'customer_card_changed',
    dedupeKey: `card-changed-${txn.id}`,
    data: {
      name: p.customer.firstName,
      store: p.merchant.businessName,
      item: p.itemName,
      card,
      contact: contactOf(p),
      link: buyerLink(p),
    },
  });
}
