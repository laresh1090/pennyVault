# backend/src/services/offline-payments.ts

Copy this file to `project/backend/src/services/offline-payments.ts`. 219 lines. Generated from the real code: do not edit here.

```ts
/*
 * A store records a payment the buyer made outside PennyVault (cash, transfer, POS...), or undoes
 * one recorded by mistake. The rules are in offline-rules.ts.
 *
 * Recording works like a card payment arriving for that installment: one database transaction with
 * the plan locked marks the installment PAID, moves the plan on (ACTIVE again, or COMPLETED after
 * the last one), writes the ledger, and afterwards sends the buyer a receipt and the store's server
 * a payment.succeeded event.
 */

import type { InstallmentStatus as DbInstallmentStatus } from '@prisma/client';
import { db, toJson, type Tx } from '../db';
import { logger } from '../logger';
import { audit } from '../lib/audit';
import { randomString } from '../lib/crypto';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { flag } from '../lib/flags';
import { formatDay, today } from '../lib/dates';
import { formatMoney } from '../lib/format';
import { chargeFor, termsOf } from './collections-rules';
import { isInstallmentUnpaid, isPlanOpen, nextInstallmentStatus, settlePlanStatus, type InstallmentStatus, type PlanStatus } from './plan-state';
import { emitPaymentEvent, emitPlanEvent } from './merchant-webhooks';
import { loadFullPlan, sendInstallmentReceipt, sendPlanCompleted } from './plan-emails';
import type { Scope } from './merchant-data';
import {
  OFFLINE_METHOD_LABEL,
  offlineChannel,
  offlineLedger,
  offlineReversal,
  PENDING_CHARGE_WINDOW_MS,
  reopenedStatus,
  validPaidOn,
  voidDeadline,
  type OfflineMethod,
} from './offline-rules';

export interface OfflineInput {
  sequence: number;
  method: OfflineMethod;
  /** the day the buyer paid (a day, see lib/dates) */
  paidOn: Date;
  /** the store's own receipt or transfer reference */
  reference?: string;
  note?: string;
}

interface Actor {
  /** the dashboard user, or the API key's id when type is API_KEY (the store's server) */
  userId: string;
  ip?: string;
  type?: 'MERCHANT_USER' | 'API_KEY';
}

const actorType = (a: Actor) => a.type ?? 'MERCHANT_USER';

const lockPlan = (tx: Tx, id: string) => tx.$queryRaw`SELECT id FROM "Plan" WHERE id = ${id} FOR UPDATE`;

/** The earliest unpaid due date, for Plan.nextDueDate. */
const nextDue = (installments: { status: string; dueDate: Date }[]) =>
  installments
    .filter((i) => isInstallmentUnpaid(i.status as InstallmentStatus))
    .map((i) => i.dueDate)
    .sort((a, b) => a.getTime() - b.getTime())[0] ?? null;

export async function recordOfflinePayment(s: Scope, planId: string, input: OfflineInput, actor: Actor) {
  const plan = await db.plan.findFirst({ where: { id: planId, merchantId: s.merchantId, mode: s.mode }, include: { installments: true } });
  if (!plan) throw notFound('Plan');
  if (!(await flag('offline_payments', true, s.merchantId))) throw forbidden('Recording offline payments is turned off for this business. Contact PennyVault support.');
  if (!isPlanOpen(plan.status)) throw conflict('plan_closed', 'This plan is finished or cancelled, so there is nothing to record.');
  const inst = plan.installments.find((i) => i.sequence === input.sequence);
  if (!inst) throw badRequest('bad_sequence', `This plan has no payment ${input.sequence}.`);
  if (!isInstallmentUnpaid(inst.status)) throw conflict('already_paid', `Payment ${inst.sequence} is already paid.`);

  const now = new Date();
  if (!validPaidOn(input.paidOn, today(plan.createdAt), today(now))) {
    throw badRequest('bad_date', 'The payment date can\'t be in the future or before the plan started.');
  }
  // A card payment for this installment may be going through right now: recording it as well
  // would take the money twice.
  const pending = await db.transaction.findFirst({
    where: { installmentId: inst.id, status: 'PENDING', createdAt: { gte: new Date(now.getTime() - PENDING_CHARGE_WINDOW_MS) } },
    select: { id: true },
  });
  if (pending) throw conflict('charge_in_progress', 'A card payment for this installment started in the last 30 minutes. Wait for it to finish, then check again.');

  const t = termsOf(plan.terms);
  const { chargeKobo, pvFeeKobo } = chargeFor(t.quote, inst.sequence, inst.lateFeeKobo);
  const paidAt = formatDay(input.paidOn) === formatDay(today(now)) ? now : new Date(input.paidOn.getTime() + 12 * 3_600_000);
  const reference = `pv_off_${randomString(20).toLowerCase()}`;

  const result = await db.$transaction(async (tx) => {
    await lockPlan(tx, plan.id);
    const p = await tx.plan.findUniqueOrThrow({ where: { id: plan.id }, include: { installments: true } });
    const i = p.installments.find((x) => x.id === inst.id)!;
    if (!isPlanOpen(p.status) || !isInstallmentUnpaid(i.status)) throw conflict('plan_changed', 'This plan changed in the meantime. Refresh and check again.');

    const txn = await tx.transaction.create({
      data: {
        mode: p.mode,
        currency: t.currency,
        merchantId: p.merchantId,
        customerId: p.customerId,
        planId: p.id,
        installmentId: i.id,
        kind: 'INSTALLMENT',
        status: 'SUCCESS',
        paystackRef: reference,
        channel: offlineChannel(input.method),
        amountKobo: chargeKobo,
        pvFeeKobo,
        merchantNetKobo: chargeKobo - pvFeeKobo,
        manual: true,
        recordedById: actorType(actor) === 'MERCHANT_USER' ? actor.userId : null,
        paidAt,
        meta: toJson({
          offline: { method: input.method, paidOn: formatDay(input.paidOn), reference: input.reference ?? null, note: input.note ?? null },
          recordedVia: actorType(actor) === 'API_KEY' ? { api: true, keyId: actor.userId } : { api: false },
        }),
      },
    });
    await tx.ledgerEntry.createMany({ data: offlineLedger(chargeKobo, pvFeeKobo).map((l) => ({ mode: p.mode, transactionId: txn.id, ...l })) });
    await tx.installment.update({ where: { id: i.id }, data: { status: nextInstallmentStatus(i.status as InstallmentStatus, 'PAID'), paidAt, nextAttemptAt: null } });
    const statuses = p.installments.map((x) => (x.id === i.id ? 'PAID' : x.status) as InstallmentStatus);
    const status = settlePlanStatus(p.status as PlanStatus, statuses);
    await tx.plan.update({
      where: { id: p.id },
      data: {
        status,
        amountPaidKobo: { increment: i.amountKobo },
        nextDueDate: nextDue(p.installments.filter((x) => x.id !== i.id)),
        completedAt: status === 'COMPLETED' ? paidAt : null,
      },
    });
    return { txn, before: p.status, status };
  });

  logger.info({ planId: plan.id, reference, method: input.method }, '✅ offline payment recorded');
  await audit({
    actorType: actorType(actor),
    actorId: actor.userId,
    merchantId: s.merchantId,
    action: 'payment.recorded_offline',
    targetType: 'transaction',
    targetId: result.txn.id,
    after: { planId: plan.id, sequence: inst.sequence, amountKobo: chargeKobo.toString(), pvFeeKobo: pvFeeKobo.toString(), method: input.method, paidOn: formatDay(input.paidOn), planStatus: result.status },
    ip: actor.ip,
  });
  if (result.status === 'COMPLETED') {
    await audit({ actorType: actorType(actor), actorId: actor.userId, merchantId: s.merchantId, action: 'plan.completed', targetType: 'plan', targetId: plan.id, before: { status: result.before }, after: { status: result.status, reference } });
  }
  try {
    const full = await loadFullPlan(plan.id);
    const paid = full.installments.find((x) => x.id === inst.id)!;
    await sendInstallmentReceipt(full, paid, result.txn, '', `${OFFLINE_METHOD_LABEL[input.method]}, recorded by ${full.merchant.businessName}`);
    if (result.status === 'COMPLETED') await sendPlanCompleted(full);
  } catch (err) {
    logger.error({ err, planId: plan.id }, 'offline payment emails could not be queued');
  }
  await emitPaymentEvent('payment.succeeded', result.txn);
  if (result.status === 'COMPLETED') await emitPlanEvent('plan.completed', plan);
  return { reference, amountKobo: chargeKobo, pvFeeKobo, sequence: inst.sequence, planStatus: result.status, currency: t.currency, amountText: formatMoney(chargeKobo, t.currency) };
}

/**
 * Undo a payment the store recorded by mistake: the installment is unpaid again (upcoming, due or
 * overdue by its date) and the plan is settled again. Only while the plan is still running, within
 * VOID_WITHIN_DAYS, and before PennyVault collected its fee on it.
 */
export async function voidOfflinePayment(s: Scope, planId: string, txnId: string, reason: string, actor: Actor) {
  const txn = await db.transaction.findFirst({ where: { id: txnId, planId, merchantId: s.merchantId, mode: s.mode, manual: true } });
  if (!txn) throw notFound('Payment');
  if (txn.status !== 'SUCCESS') throw conflict('not_voidable', 'This payment was already undone.');
  if (txn.feeCollectedAt) throw conflict('fee_collected', 'PennyVault already collected its fee on this payment. Contact PennyVault support to undo it.');
  if (new Date() > voidDeadline(txn.createdAt)) throw conflict('too_old', 'Payments recorded more than 30 days ago can\'t be undone here. Contact PennyVault support.');

  const result = await db.$transaction(async (tx) => {
    await lockPlan(tx, planId);
    const p = await tx.plan.findUniqueOrThrow({ where: { id: planId }, include: { installments: true } });
    if (!isPlanOpen(p.status)) throw conflict('plan_finished', 'This plan is finished or cancelled, so the payment can\'t be undone here. Contact PennyVault support.');
    const i = p.installments.find((x) => x.id === txn.installmentId);
    const fresh = await tx.transaction.findUniqueOrThrow({ where: { id: txn.id } });
    if (!i || i.status !== 'PAID' || fresh.status !== 'SUCCESS') throw conflict('plan_changed', 'This plan changed in the meantime. Refresh and check again.');

    const reopened = reopenedStatus(i.dueDate, today()) as DbInstallmentStatus;
    await tx.installment.update({ where: { id: i.id }, data: { status: reopened, paidAt: null } });
    const meta = (fresh.meta ?? {}) as Record<string, unknown>;
    await tx.transaction.update({
      where: { id: txn.id },
      data: { status: 'FAILED', failureReason: `Undone by the store: ${reason}`.slice(0, 500), meta: toJson({ ...meta, voided: { by: actor.userId, at: new Date().toISOString(), reason } }) },
    });
    await tx.ledgerEntry.createMany({ data: offlineReversal(txn.amountKobo, txn.pvFeeKobo).map((l) => ({ mode: txn.mode, transactionId: txn.id, ...l })) });
    const statuses = p.installments.map((x) => (x.id === i.id ? reopened : x.status) as InstallmentStatus);
    const status = settlePlanStatus(p.status as PlanStatus, statuses);
    await tx.plan.update({
      where: { id: p.id },
      data: {
        status,
        amountPaidKobo: { decrement: i.amountKobo },
        nextDueDate: nextDue(p.installments.map((x) => (x.id === i.id ? { ...x, status: reopened } : x))),
      },
    });
    return { sequence: i.sequence, installment: reopened, before: p.status, status };
  });

  await audit({
    actorType: actorType(actor),
    actorId: actor.userId,
    merchantId: s.merchantId,
    action: 'payment.offline_voided',
    targetType: 'transaction',
    targetId: txn.id,
    before: { status: 'SUCCESS', planStatus: result.before },
    after: { reason, sequence: result.sequence, installment: result.installment, planStatus: result.status, amountKobo: txn.amountKobo.toString() },
    ip: actor.ip,
  });
  await emitPaymentEvent('payment.voided', txn);
  return { sequence: result.sequence, installmentStatus: result.installment, planStatus: result.status };
}
```
