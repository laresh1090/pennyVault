/*
 * What a store can do to a plan from the dashboard: send a reminder, release the item, keep notes,
 * cancel (with or without a refund). Every action is scoped to the store and mode, checks the
 * plan's status through plan-state.ts, and is written to the audit log.
 *
 * Refunds: Paystack refunds a payment by its reference, at most what is left of that payment. A
 * refund for a plan is spread over its payments, newest first. The store funds refunds (their
 * subaccount), so the ledger moves the amount from MERCHANT_SETTLEMENT back out to REFUND.
 */

import type { Mode, Transaction } from '@prisma/client';
import { db, toJson, type Tx } from '../db';
import { logger } from '../logger';
import { redis } from '../redis';
import { audit } from '../lib/audit';
import { AppError, badRequest, conflict, notFound } from '../lib/errors';
import { formatDay, today } from '../lib/dates';
import { formatLongDate, formatMoney } from '../lib/format';
import { paystack } from '../lib/paystack';
import { quoteFromJson } from './quote';
import { isInstallmentUnpaid, isPlanOpen, nextInstallmentStatus, nextPlanStatus, type InstallmentStatus } from './plan-state';
import { notify } from './notifications';
import { refundableOf, type Scope } from './merchant-data';

export interface Actor {
  userId: string;
  ip?: string;
}

// ---------------------------------------------------------------- pure helpers

export interface RefundSlice {
  transactionId: string;
  reference: string;
  amountKobo: bigint;
}

/**
 * Spread a refund over a plan's payments, newest first, never more than what is left of each.
 * Throws if the payments can't cover it.
 */
export function allocateRefund(
  payments: readonly { id: string; paystackRef: string; status: string; amountKobo: bigint; refundedKobo: bigint; needsReview: boolean; createdAt: Date }[],
  amountKobo: bigint,
): RefundSlice[] {
  if (amountKobo <= 0n) return [];
  const usable = payments
    .filter((t) => (t.status === 'SUCCESS' || t.status === 'PARTIALLY_REFUNDED') && !t.needsReview && t.amountKobo > t.refundedKobo)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const out: RefundSlice[] = [];
  let left = amountKobo;
  for (const t of usable) {
    if (left === 0n) break;
    const take = t.amountKobo - t.refundedKobo < left ? t.amountKobo - t.refundedKobo : left;
    out.push({ transactionId: t.id, reference: t.paystackRef, amountKobo: take });
    left -= take;
  }
  if (left > 0n) throw new RangeError('The payments on this plan cannot cover that refund');
  return out;
}

/** Ledger lines for a refund the store pays for. They add up to 0. */
export function refundLedger(amountKobo: bigint): { account: 'MERCHANT_SETTLEMENT' | 'REFUND'; amountKobo: bigint }[] {
  return [
    { account: 'MERCHANT_SETTLEMENT', amountKobo },
    { account: 'REFUND', amountKobo: -amountKobo },
  ];
}

// ---------------------------------------------------------------- loading

async function loadPlan(s: Scope, id: string) {
  const p = await db.plan.findFirst({
    where: { id, merchantId: s.merchantId, mode: s.mode },
    include: { customer: true, merchant: true, authorization: true, installments: { orderBy: { sequence: 'asc' } } },
  });
  if (!p) throw notFound('Plan');
  return p;
}

const lockPlan = (tx: Tx, id: string) => tx.$queryRaw`SELECT id FROM "Plan" WHERE id = ${id} FOR UPDATE`;

function cardLabel(a: { cardType: string | null; last4: string } | null): string {
  if (!a) return '';
  const t = a.cardType?.trim();
  return `${t ? `${t[0].toUpperCase()}${t.slice(1)} ` : ''}card ending ${a.last4}`;
}

// ---------------------------------------------------------------- remind

/** Email the customer about their next unpaid payment. At most once a day per payment. */
export async function remindPlan(s: Scope, id: string, actor: Actor) {
  const p = await loadPlan(s, id);
  if (!isPlanOpen(p.status)) throw conflict('plan_closed', 'This plan is finished or cancelled, so there is nothing to remind about.');
  const next = p.installments.find((i) => isInstallmentUnpaid(i.status));
  if (!next) throw conflict('nothing_due', 'Every payment on this plan is already made.');

  const dedupeKey = `remind-manual-${next.id}-${formatDay(today())}`;
  if (await db.notification.findUnique({ where: { dedupeKey }, select: { id: true } })) {
    throw conflict('already_reminded', 'A reminder for this payment was already sent today. Try again tomorrow.');
  }

  const q = quoteFromJson((p.terms as { quote?: unknown }).quote);
  const currency = q.currency;
  const m = (k: bigint) => formatMoney(k, currency);
  const charge = (seq: number, late: bigint) => (q.schedule.find((l) => l.sequence === seq)?.chargeKobo ?? 0n) + late;
  const remaining = p.installments.filter((i) => isInstallmentUnpaid(i.status)).reduce((n, i) => n + charge(i.sequence, i.lateFeeKobo), 0n);
  const due = formatDay(next.dueDate);
  const overdue = next.status === 'OVERDUE' || next.status === 'FAILED' || next.dueDate < today();

  await notify({
    mode: p.mode,
    channel: 'EMAIL',
    to: p.customer.email,
    template: 'customer_payment_reminder',
    dedupeKey,
    planId: p.id,
    data: {
      name: p.customer.firstName,
      store: p.merchant.businessName,
      item: p.itemName,
      amount: m(charge(next.sequence, next.lateFeeKobo)),
      sequence: String(next.sequence),
      tenure: String(p.tenure),
      date: formatLongDate(due),
      when: overdue ? 'now' : `on ${formatLongDate(due)}`,
      overdue: overdue ? 'yes' : '',
      card: p.autopay ? cardLabel(p.authorization) : '',
      remaining: m(remaining),
      contact: p.merchant.supportEmail ?? p.merchant.email,
    },
  });
  await audit({ actorType: 'MERCHANT_USER', actorId: actor.userId, merchantId: s.merchantId, action: 'plan.reminded', targetType: 'plan', targetId: p.id, after: { installment: next.sequence }, ip: actor.ip });
  return { sentTo: p.customer.email, sequence: next.sequence };
}

// ---------------------------------------------------------------- release

/** The store handed the item over. Can't be undone from the dashboard. */
export async function releaseItem(s: Scope, id: string, actor: Actor) {
  const p = await loadPlan(s, id);
  if (p.status === 'CANCELLED') throw conflict('plan_closed', 'This plan was cancelled.');
  if (p.releaseStatus === 'RELEASED') throw conflict('already_released', 'The item is already marked as released.');
  const updated = await db.plan.updateMany({ where: { id: p.id, releaseStatus: 'NOT_RELEASED' }, data: { releaseStatus: 'RELEASED' } });
  if (!updated.count) throw conflict('already_released', 'The item is already marked as released.');
  await audit({ actorType: 'MERCHANT_USER', actorId: actor.userId, merchantId: s.merchantId, action: 'plan.released', targetType: 'plan', targetId: p.id, before: { releaseStatus: p.releaseStatus }, after: { releaseStatus: 'RELEASED', planStatus: p.status }, ip: actor.ip });
  return { releaseStatus: 'RELEASED' as const };
}

// ---------------------------------------------------------------- notes

export async function saveNotes(s: Scope, id: string, notes: string, actor: Actor) {
  const p = await loadPlan(s, id);
  const clean = notes.trim();
  await db.plan.update({ where: { id: p.id }, data: { notes: clean || null } });
  // The notes themselves may hold personal details: the audit log only records that they changed.
  await audit({ actorType: 'MERCHANT_USER', actorId: actor.userId, merchantId: s.merchantId, action: 'plan.notes_updated', targetType: 'plan', targetId: p.id, after: { length: clean.length }, ip: actor.ip });
  return { notes: clean };
}

// ---------------------------------------------------------------- cancel

interface DoneRefund extends RefundSlice {
  paystackId: number;
  paystackStatus: string;
}

/** Record refunds Paystack accepted: transaction amounts and status, and ledger lines. */
async function recordRefunds(tx: Tx, mode: Mode, txns: Transaction[], done: DoneRefund[]) {
  for (const r of done) {
    const t = txns.find((x) => x.id === r.transactionId)!;
    const refunded = t.refundedKobo + r.amountKobo;
    const meta = (t.meta ?? {}) as { refunds?: unknown[] };
    await tx.transaction.update({
      where: { id: t.id },
      data: {
        refundedKobo: refunded,
        status: refunded >= t.amountKobo ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
        meta: toJson({ ...meta, refunds: [...(meta.refunds ?? []), { paystackId: r.paystackId, status: r.paystackStatus, amountKobo: r.amountKobo, at: new Date().toISOString() }] }),
      },
    });
    t.refundedKobo = refunded; // later slices of the same payment see the new total
    await tx.ledgerEntry.createMany({ data: refundLedger(r.amountKobo).map((l) => ({ mode, transactionId: t.id, ...l })) });
  }
}

/**
 * Cancel a plan: no more charges, unpaid installments cancelled, optional refund to the card.
 * Refunds are asked of Paystack first; the plan is cancelled only if every refund was accepted.
 */
export async function cancelPlan(s: Scope, id: string, input: { refundKobo: bigint; reason: string }, actor: Actor) {
  const lockKey = `lock:plan-cancel:${id}`;
  if ((await redis.set(lockKey, '1', 'EX', 120, 'NX')) !== 'OK') {
    throw conflict('busy', 'This plan is already being cancelled. Refresh in a moment.');
  }
  try {
    const p = await loadPlan(s, id);
    if (!isPlanOpen(p.status)) throw conflict('plan_closed', 'Only active, overdue or defaulted plans can be cancelled.');
    const txns = await db.transaction.findMany({ where: { planId: p.id, mode: s.mode } });
    const refundable = refundableOf(txns);
    if (input.refundKobo > refundable) {
      throw badRequest('refund_too_large', `You can refund at most ${formatMoney(refundable, p.merchant.currency)} on this plan.`, { refundableKobo: refundable.toString() });
    }

    // 1. refunds, one Paystack call per payment
    const slices = allocateRefund(txns, input.refundKobo);
    const done: DoneRefund[] = [];
    let failure: unknown = null;
    for (const slice of slices) {
      try {
        const r = await paystack.refund(s.mode, {
          transaction: slice.reference,
          amount: slice.amountKobo,
          merchant_note: `Plan ${p.id} cancelled: ${input.reason}`.slice(0, 200),
          customer_note: `Refund from ${p.merchant.businessName}`,
        });
        done.push({ ...slice, paystackId: r.id, paystackStatus: r.status });
      } catch (err) {
        failure = err;
        break;
      }
    }

    if (failure) {
      // Keep what Paystack already accepted, leave the plan as it is, and say exactly what happened.
      const refundedSoFar = done.reduce((n, r) => n + r.amountKobo, 0n);
      if (done.length) await db.$transaction((tx) => recordRefunds(tx, s.mode, txns, done));
      logger.error({ err: failure, planId: p.id, refundedSoFar: refundedSoFar.toString() }, 'plan cancel: refund failed');
      await audit({
        actorType: 'MERCHANT_USER',
        actorId: actor.userId,
        merchantId: s.merchantId,
        action: 'plan.refund_failed',
        targetType: 'plan',
        targetId: p.id,
        after: { asked: input.refundKobo.toString(), refunded: refundedSoFar.toString(), message: `Refund failed after ${formatMoney(refundedSoFar, p.merchant.currency)}` },
        ip: actor.ip,
      });
      const why = failure instanceof AppError ? failure.message : 'Paystack did not accept the refund.';
      throw new AppError(
        502,
        'refund_failed',
        refundedSoFar > 0n
          ? `${why} ${formatMoney(refundedSoFar, p.merchant.currency)} was refunded; the plan is still open. Try again for the rest.`
          : `${why} Nothing was refunded and the plan is still open.`,
        { refundedKobo: refundedSoFar.toString() },
      );
    }

    // 2. the plan, its unpaid installments and the refunds, all at once
    const unpaidIds = p.installments.filter((i) => isInstallmentUnpaid(i.status));
    const to = nextPlanStatus(p.status, 'CANCELLED');
    await db.$transaction(async (tx) => {
      await lockPlan(tx, p.id);
      const fresh = await tx.plan.findUniqueOrThrow({ where: { id: p.id }, select: { status: true } });
      if (!isPlanOpen(fresh.status)) throw conflict('plan_closed', 'This plan changed in the meantime. Refresh and try again.');
      for (const i of unpaidIds) {
        await tx.installment.update({ where: { id: i.id }, data: { status: nextInstallmentStatus(i.status as InstallmentStatus, 'CANCELLED'), nextAttemptAt: null } });
      }
      await tx.plan.update({ where: { id: p.id }, data: { status: to, cancelledAt: new Date(), autopay: false, nextDueDate: null } });
      await recordRefunds(tx, s.mode, txns, done);
    });

    await audit({
      actorType: 'MERCHANT_USER',
      actorId: actor.userId,
      merchantId: s.merchantId,
      action: 'plan.cancelled',
      targetType: 'plan',
      targetId: p.id,
      before: { status: p.status },
      after: { status: to, reason: input.reason, refundKobo: input.refundKobo.toString(), refunds: done.map((d) => ({ reference: d.reference, amountKobo: d.amountKobo.toString(), paystackId: d.paystackId })) },
      ip: actor.ip,
    });

    const m = (k: bigint) => formatMoney(k, p.merchant.currency);
    await notify({
      mode: p.mode,
      channel: 'EMAIL',
      to: p.customer.email,
      template: 'customer_plan_cancelled',
      dedupeKey: `plan-cancelled-${p.id}`,
      planId: p.id,
      data: {
        name: p.customer.firstName,
        store: p.merchant.businessName,
        item: p.itemName,
        reason: input.reason,
        refund: input.refundKobo > 0n ? m(input.refundKobo) : '',
        paid: m(p.amountPaidKobo),
        contact: p.merchant.supportEmail ?? p.merchant.email,
      },
    }).catch((err) => logger.error({ err, planId: p.id }, 'cancel email could not be queued'));

    return { status: to, refundedKobo: input.refundKobo, refunds: done.length };
  } finally {
    await redis.del(lockKey);
  }
}

