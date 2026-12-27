# backend/src/services/collections.ts

Copy this file to `project/backend/src/services/collections.ts`. 357 lines. Generated from the real code: do not edit here.

```ts
/*
 * Collections: everything that happens to a plan after the first payment, on a timetable.
 * Each function is a scheduled job (src/jobs/schedule.ts), Africa/Lagos time:
 *
 *   00:30  runOverdue       DUE/FAILED installments from before today → OVERDUE (+ late fee),
 *                           plan → OVERDUE, store told; past the grace days → DEFAULTED, then
 *                           the store's default action (plan-defaults.ts)
 *   07:00  runCollections   installments due today → DUE; autopay plans → one charge job each
 *   07:30  runRetries       failed charges whose retry day has come → charge again
 *   09:00  runReminders     before / on / after the due date emails (each kind once)
 *   hourly expireSessions   old checkouts → EXPIRED
 *   1st    warnExpiringCards cards that expire before the plan's last payment
 *
 * The rules every job follows:
 *   - SAFE TO RUN TWICE. Status changes are guarded by the current status; emails have dedupe
 *     keys; a charge is never started while another for the same installment is unconfirmed.
 *   - Status changes only through plan-state.ts.
 *   - A plan's rows are changed under its row lock (SELECT … FOR UPDATE), the same lock payments
 *     and cancelling take, so a payment arriving during a job can't be overwritten.
 *   - `planId` limits a job to one plan: the dashboard sandbox uses it.
 */

import type { Prisma } from '@prisma/client';
import { db, toJson, type Tx } from '../db';
import { logger } from '../logger';
import { audit } from '../lib/audit';
import { decrypt, newReference } from '../lib/crypto';
import { daysBetween, formatDay, today } from '../lib/dates';
import { AppError } from '../lib/errors';
import { paystack } from '../lib/paystack';
import { enqueue } from '../jobs/queue';
import { confirmPayment, installmentChargeFailed } from './payments';
import { subaccountFor } from './subaccounts';
import { cardExpiresBefore, chargeFor, graceExpired, reminderFor, termsOf } from './collections-rules';
import { isInstallmentUnpaid, isPlanOpen, nextInstallmentStatus, nextPlanStatus, PLAN_OPEN, settlePlanStatus, type InstallmentStatus, type PlanStatus } from './plan-state';
import { emitPlanEvent } from './merchant-webhooks';
import { loadFullPlan, sendCardExpiring, sendMerchantDefaulted, sendMerchantOverdue, sendReminder } from './plan-emails';
import { applyDefaultAction } from './plan-defaults';
import { flag } from '../lib/flags';

const open = [...PLAN_OPEN] as PlanStatus[];
const lockPlan = (tx: Tx, id: string) => tx.$queryRaw`SELECT id FROM "Plan" WHERE id = ${id} FOR UPDATE`;
const planScope = (planId?: string): Prisma.PlanWhereInput => ({ status: { in: open }, ...(planId ? { id: planId } : {}) });

/** An automatic charge younger than this that Paystack hasn't settled blocks a new one. */
const PENDING_WINDOW_MS = 48 * 3_600_000;

export interface RunOptions {
  /** the business day to act on (default: today in Lagos) */
  on?: Date;
  /** only this plan (sandbox) */
  planId?: string;
  /** run charges here and wait for them, instead of queueing (sandbox) */
  inline?: boolean;
}

// ---------------------------------------------------------------- charging

export type ChargeResult =
  | { charged: true; reference: string; outcome: string }
  | { charged: false; reason: 'not_found' | 'not_chargeable' | 'no_autopay' | 'store_not_ready' | 'pending' | 'resolved' };

/**
 * The `charge.installment` job: charge the saved card for one installment.
 *
 * 1. If an automatic charge for it is still unconfirmed, ask Paystack about that one instead.
 *    Never start a second charge while the first may still go through.
 * 2. Under the plan's lock: check it can be charged, count the attempt, create the PENDING
 *    Transaction with a NEW reference (one per attempt, so Paystack can never apply one twice).
 * 3. Ask Paystack to charge the card, then confirm through verify (confirmPayment), exactly like a
 *    first payment. Success → PAID + receipt; failure → retry date + "Pay now" email.
 */
export async function chargeInstallment(installmentId: string, opts: { early?: boolean } = {}): Promise<ChargeResult> {
  const pre = await db.installment.findUnique({
    where: { id: installmentId },
    include: { plan: { include: { merchant: true, customer: true, authorization: true } } },
  });
  if (!pre) return { charged: false, reason: 'not_found' };
  const plan = pre.plan;
  const card = plan.authorization;
  if (!plan.autopay || !card || card.revokedAt || !card.reusable) return { charged: false, reason: 'no_autopay' };
  // the store (or its default setting) stopped charges, or PennyVault turned automatic payments off
  if (!opts.early && (plan.chargesStopped || !(await flag('autopay_enabled', undefined, plan.merchantId)))) return { charged: false, reason: 'no_autopay' };
  const subaccount = subaccountFor(plan.merchant, plan.mode);
  if (!subaccount) {
    logger.error({ planId: plan.id }, 'charge skipped: the store has no subaccount for this mode');
    return { charged: false, reason: 'store_not_ready' };
  }

  const waiting = await db.transaction.findFirst({
    where: { installmentId, kind: 'INSTALLMENT', status: 'PENDING', createdAt: { gt: new Date(Date.now() - PENDING_WINDOW_MS) }, meta: { path: ['auto'], equals: true } },
    orderBy: { createdAt: 'desc' },
  });
  if (waiting) {
    const r = await confirmPayment(plan.mode, waiting.paystackRef);
    return { charged: false, reason: r.outcome === 'pending' ? 'pending' : 'resolved' };
  }

  const t = termsOf(plan.terms);
  const started = await db.$transaction(async (tx) => {
    await lockPlan(tx, plan.id);
    const p = await tx.plan.findUniqueOrThrow({ where: { id: plan.id }, select: { status: true, autopay: true, chargesStopped: true } });
    const inst = await tx.installment.findUniqueOrThrow({ where: { id: installmentId } });
    const chargeable = opts.early ? isInstallmentUnpaid(inst.status) : ['DUE', 'FAILED', 'OVERDUE'].includes(inst.status);
    if (!isPlanOpen(p.status) || !p.autopay || (p.chargesStopped && !opts.early) || !chargeable) return null;
    const { chargeKobo, pvFeeKobo } = chargeFor(t.quote, inst.sequence, inst.lateFeeKobo);
    const attempt = inst.attemptCount + 1;
    await tx.installment.update({ where: { id: inst.id }, data: { attemptCount: attempt, nextAttemptAt: null } });
    const txn = await tx.transaction.create({
      data: {
        mode: plan.mode,
        currency: t.currency,
        merchantId: plan.merchantId,
        customerId: plan.customerId,
        planId: plan.id,
        installmentId: inst.id,
        kind: 'INSTALLMENT',
        paystackRef: newReference('in'),
        amountKobo: chargeKobo,
        pvFeeKobo,
        meta: toJson({ auto: true, sequence: inst.sequence, attempt }),
      },
    });
    return { txn, sequence: inst.sequence };
  });
  if (!started) return { charged: false, reason: 'not_chargeable' };
  const { txn } = started;

  try {
    await paystack.chargeAuthorization({ mode: plan.mode, currency: t.currency }, {
      authorization_code: decrypt(card.authorizationCodeEnc),
      email: plan.customer.email,
      amount: txn.amountKobo,
      currency: t.currency,
      reference: txn.paystackRef,
      subaccount,
      transaction_charge: txn.pvFeeKobo,
      metadata: { planId: plan.id, installmentId, kind: 'INSTALLMENT', sequence: started.sequence },
    });
  } catch (err) {
    // Paystack refused the request (bad card code, limits...): nothing was charged. If Paystack
    // couldn't be reached we don't know, so the payment stays PENDING and is asked about later.
    if (err instanceof AppError && err.code === 'paystack_error') {
      logger.warn({ reference: txn.paystackRef, err: err.message }, 'charge refused by Paystack');
      await db.transaction.updateMany({ where: { id: txn.id, status: 'PENDING' }, data: { status: 'FAILED', failureReason: err.message.slice(0, 300) } });
      // the same follow-up as a declined card
      await installmentChargeFailed(txn.id);
      return { charged: true, reference: txn.paystackRef, outcome: 'failed' };
    }
    logger.error({ err, reference: txn.paystackRef }, 'charge: Paystack did not answer; will confirm later');
    return { charged: true, reference: txn.paystackRef, outcome: 'pending' };
  }

  const r = await confirmPayment(plan.mode, txn.paystackRef);
  return { charged: true, reference: txn.paystackRef, outcome: r.outcome };
}

async function charge(id: string, jobId: string, inline: boolean | undefined): Promise<void> {
  if (inline) {
    await chargeInstallment(id).catch((err) => logger.error({ err, installmentId: id }, 'charge failed to run'));
    return;
  }
  await enqueue('charge.installment', { installmentId: id }, jobId);
}

// ---------------------------------------------------------------- 07:00 collections

/** Installments due today (or missed earlier) → DUE; autopay plans get a charge each. */
export async function runCollections(o: RunOptions = {}): Promise<{ due: number; charges: number }> {
  const on = o.on ?? today();
  const becameDue = await db.installment.findMany({
    where: { status: 'UPCOMING', dueDate: { lte: on }, plan: planScope(o.planId) },
    select: { id: true },
  });
  let due = 0;
  for (const i of becameDue) {
    const r = await db.installment.updateMany({ where: { id: i.id, status: 'UPCOMING' }, data: { status: nextInstallmentStatus('UPCOMING', 'BECAME_DUE') } });
    due += r.count;
  }
  const toCharge = await db.installment.findMany({
    where: { status: 'DUE', dueDate: { lte: on }, plan: { ...planScope(o.planId), autopay: true, chargesStopped: false } },
    select: { id: true },
    orderBy: { dueDate: 'asc' },
  });
  for (const i of toCharge) await charge(i.id, `charge-${i.id}-${formatDay(on)}`, o.inline);
  if (due || toCharge.length) logger.info({ due, charges: toCharge.length, on: formatDay(on) }, 'collections: run');
  return { due, charges: toCharge.length };
}

// ---------------------------------------------------------------- 07:30 retries

/** Failed charges whose retry time has come. */
export async function runRetries(o: RunOptions & { now?: Date } = {}): Promise<{ retries: number }> {
  const now = o.now ?? new Date();
  const ready = await db.installment.findMany({
    where: { status: { in: ['FAILED', 'OVERDUE'] }, nextAttemptAt: { lte: now }, plan: { ...planScope(o.planId), autopay: true, chargesStopped: false } },
    select: { id: true, attemptCount: true },
  });
  for (const i of ready) await charge(i.id, `retry-${i.id}-${i.attemptCount}`, o.inline);
  if (ready.length) logger.info({ retries: ready.length }, 'collections: retries');
  return { retries: ready.length };
}

// ---------------------------------------------------------------- 00:30 overdue + defaulted

/**
 * Yesterday's unpaid installments become OVERDUE (with the store's late fee, once), the plan
 * becomes OVERDUE and the store is told. A plan late for longer than its grace days → DEFAULTED.
 */
export async function runOverdue(o: RunOptions = {}): Promise<{ overdue: number; defaulted: number }> {
  const on = o.on ?? today();
  const late = await db.installment.findMany({
    where: { status: { in: ['UPCOMING', 'DUE', 'FAILED'] }, dueDate: { lt: on }, plan: planScope(o.planId) },
    select: { planId: true },
  });
  const planIds = [...new Set(late.map((i) => i.planId))];
  let overdue = 0;

  for (const planId of planIds) {
    const changed = await db.$transaction(async (tx) => {
      await lockPlan(tx, planId);
      const p = await tx.plan.findUniqueOrThrow({ where: { id: planId }, include: { installments: true } });
      if (!isPlanOpen(p.status)) return null;
      const t = termsOf(p.terms);
      const newly: string[] = [];
      for (const i of p.installments) {
        if (i.dueDate >= on || !['UPCOMING', 'DUE', 'FAILED'].includes(i.status)) continue;
        // a day the collections job missed: it was due before it was late
        const st = i.status === 'UPCOMING' ? nextInstallmentStatus('UPCOMING', 'BECAME_DUE') : (i.status as InstallmentStatus);
        const next = nextInstallmentStatus(st, 'PAST_DUE');
        await tx.installment.update({
          where: { id: i.id },
          data: { status: next, ...(i.lateFeeKobo === 0n && t.lateFeeKobo > 0n ? { lateFeeKobo: t.lateFeeKobo } : {}) },
        });
        i.status = next;
        newly.push(i.id);
      }
      const status = settlePlanStatus(p.status as PlanStatus, p.installments.map((i) => i.status as InstallmentStatus));
      if (status !== p.status) await tx.plan.update({ where: { id: p.id }, data: { status } });
      return { newly, before: p.status, status };
    });
    if (!changed) continue;
    overdue += changed.newly.length;
    const full = await loadFullPlan(planId);
    if (changed.newly.length) {
      const seqs = full.installments.filter((i) => changed.newly.includes(i.id)).map((i) => i.sequence);
      await audit({ actorType: 'SYSTEM', merchantId: full.merchantId, action: 'plan.overdue', targetType: 'plan', targetId: planId, before: { status: changed.before }, after: { status: changed.status, installments: seqs } });
    }
    for (const id of changed.newly) {
      await sendMerchantOverdue(full, full.installments.find((i) => i.id === id)!).catch((err) => logger.error({ err, planId }, 'overdue email could not be queued'));
    }
  }

  // grace days: OVERDUE plans whose oldest overdue installment is too old
  const overduePlans = await db.plan.findMany({
    where: { status: 'OVERDUE', ...(o.planId ? { id: o.planId } : {}) },
    select: { id: true, terms: true, installments: { where: { status: 'OVERDUE' }, orderBy: { dueDate: 'asc' }, take: 1, select: { dueDate: true } } },
  });
  let defaulted = 0;
  for (const p of overduePlans) {
    const oldest = p.installments[0]?.dueDate;
    if (!oldest || !graceExpired(oldest, on, termsOf(p.terms).graceDays)) continue;
    const done = await db.$transaction(async (tx) => {
      await lockPlan(tx, p.id);
      const fresh = await tx.plan.findUniqueOrThrow({ where: { id: p.id }, select: { status: true } });
      if (fresh.status !== 'OVERDUE') return false;
      await tx.plan.update({ where: { id: p.id }, data: { status: nextPlanStatus('OVERDUE', 'GRACE_EXPIRED') } });
      return true;
    });
    if (!done) continue;
    defaulted++;
    const daysLate = daysBetween(oldest, on);
    const before = await loadFullPlan(p.id);
    await audit({ actorType: 'SYSTEM', merchantId: before.merchantId, action: 'plan.defaulted', targetType: 'plan', targetId: p.id, before: { status: 'OVERDUE' }, after: { status: 'DEFAULTED', daysLate } });
    // a plan can catch up and default again later: one event per time it defaults (sent before the
    // store's default action, so it shows the plan as DEFAULTED)
    await emitPlanEvent('plan.defaulted', before, { key: `${p.id}:${formatDay(oldest)}`, extra: { daysLate } });
    // what the store chose for defaulted plans: keep charging, stop, collections or write off
    const action = await applyDefaultAction(p.id);
    await sendMerchantDefaulted(await loadFullPlan(p.id), daysLate, action).catch((err) => logger.error({ err, planId: p.id }, 'defaulted email could not be queued'));
  }
  if (overdue || defaulted) logger.info({ overdue, defaulted, on: formatDay(on) }, 'collections: overdue');
  return { overdue, defaulted };
}

// ---------------------------------------------------------------- 09:00 reminders

/** Reminder emails: before the due date, on the day (no autopay), and 1, 3 and 7 days late. */
export async function runReminders(o: RunOptions = {}): Promise<{ sent: number }> {
  const on = o.on ?? today();
  const candidates = await db.installment.findMany({
    where: {
      status: { in: ['UPCOMING', 'DUE', 'FAILED', 'OVERDUE'] },
      // widest window any rule can need: 60 days before (max reminder day) to 7 days late
      dueDate: { gte: new Date(on.getTime() - 7 * 86_400_000), lte: new Date(on.getTime() + 60 * 86_400_000) },
      plan: { ...planScope(o.planId), customer: { OR: [{ remindEmail: true }, { remindSms: true, phone: { not: null } }] } },
    },
    select: { id: true, planId: true, dueDate: true },
  });
  let sent = 0;
  const plans = new Map<string, Awaited<ReturnType<typeof loadFullPlan>>>();
  for (const c of candidates) {
    let p = plans.get(c.planId);
    if (!p) {
      p = await loadFullPlan(c.planId);
      plans.set(c.planId, p);
    }
    const t = termsOf(p.terms);
    const autopay = Boolean(p.autopay && !p.chargesStopped && p.authorization && !p.authorization.revokedAt);
    const kind = reminderFor({ dueDate: c.dueDate, today: on, reminderDaysBefore: t.reminderDaysBefore, autopay });
    if (!kind) continue;
    const inst = p.installments.find((i) => i.id === c.id)!;
    try {
      await sendReminder(p, inst, kind, on);
      sent++;
    } catch (err) {
      logger.error({ err, installmentId: c.id }, 'reminder could not be queued');
    }
  }
  if (sent) logger.info({ sent, on: formatDay(on) }, 'collections: reminders');
  return { sent };
}

// ---------------------------------------------------------------- hourly: old checkouts

/** Checkouts nobody finished. One still waiting on a payment page gets a day longer. */
export async function expireSessions(now: Date = new Date()): Promise<{ expired: number }> {
  const a = await db.checkoutSession.updateMany({ where: { status: { in: ['OPEN', 'VERIFIED'] }, expiresAt: { lt: now } }, data: { status: 'EXPIRED' } });
  const b = await db.checkoutSession.updateMany({
    where: { status: 'PAYMENT_PENDING', expiresAt: { lt: new Date(now.getTime() - 24 * 3_600_000) } },
    data: { status: 'EXPIRED' },
  });
  return { expired: a.count + b.count };
}

// ---------------------------------------------------------------- 1st of the month: cards

/** Autopay cards that expire before the plan's last unpaid payment: tell the buyer (once per card). */
export async function warnExpiringCards(o: RunOptions = {}): Promise<{ warned: number }> {
  const plans = await db.plan.findMany({
    where: { ...planScope(o.planId), autopay: true, chargesStopped: false, authorization: { revokedAt: null } },
    select: {
      id: true,
      authorization: { select: { expMonth: true, expYear: true } },
      installments: { where: { status: { in: ['UPCOMING', 'DUE', 'FAILED', 'OVERDUE'] } }, orderBy: { dueDate: 'desc' }, take: 1, select: { dueDate: true } },
    },
  });
  let warned = 0;
  for (const p of plans) {
    const last = p.installments[0]?.dueDate;
    if (!last || !p.authorization || !cardExpiresBefore(p.authorization, last)) continue;
    await sendCardExpiring(await loadFullPlan(p.id), last).catch((err) => logger.error({ err, planId: p.id }, 'card email could not be queued'));
    warned++;
  }
  return { warned };
}
```
