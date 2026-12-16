/*
 * What happens to a plan in default (overdue past the store's grace days). The store chooses, in
 * its installment settings (PlanRules.defaultAction), and can also act on one plan by hand:
 *
 *   KEEP_CHARGING  nothing changes: the saved card is tried on its retry days, new installments are
 *                  charged on their due dates, the buyer keeps getting reminders.
 *   STOP_CHARGING  no more automatic charges (Plan.chargesStopped). The plan stays open: the buyer
 *                  can still pay from the portal, the store can record offline payments, and the
 *                  plan goes back to active if the buyer catches up. The store can resume charges.
 *   COLLECTIONS    charges stop and the debt is sent to the store's collections partner
 *                  (PlanRules.collectionsEmail): the buyer's contact details, the item and what is
 *                  owed. Buyers are told about this in their agreement when the store uses it.
 *   WRITE_OFF      the plan is closed as WRITTEN_OFF: unpaid installments are cancelled and what was
 *                  still owed is recorded (Plan.writtenOffKobo). A payment that arrives later is
 *                  flagged for a refund, like one for a cancelled plan.
 *
 * Test mode never emails a real collections partner: the hand-over goes to the store instead.
 */

import type { Mode } from '@prisma/client';
import { db, type Tx } from '../db';
import { logger } from '../logger';
import { audit } from '../lib/audit';
import { badRequest, conflict, notFound } from '../lib/errors';
import { daysBetween, today } from '../lib/dates';
import { formatMoney } from '../lib/format';
import { chargeFor, termsOf } from './collections-rules';
import { isInstallmentUnpaid, isPlanOpen, nextInstallmentStatus, nextPlanStatus, type InstallmentStatus, type PlanStatus } from './plan-state';
import { notify } from './notifications';
import { emitPlanEvent } from './merchant-webhooks';

export type DefaultAction = 'KEEP_CHARGING' | 'STOP_CHARGING' | 'COLLECTIONS' | 'WRITE_OFF';
export const DEFAULT_ACTIONS: readonly DefaultAction[] = ['KEEP_CHARGING', 'STOP_CHARGING', 'COLLECTIONS', 'WRITE_OFF'];

interface Scope {
  merchantId: string;
  mode: Mode;
}

/** Who acted: the store's dashboard user, its server (API key), or PennyVault's daily job. */
export interface DefaultActor {
  type: 'SYSTEM' | 'MERCHANT_USER' | 'API_KEY';
  id?: string;
  ip?: string;
}

const lockPlan = (tx: Tx, id: string) => tx.$queryRaw`SELECT id FROM "Plan" WHERE id = ${id} FOR UPDATE`;

/** A card payment younger than this may still go through: writing off now could lose it. */
const PENDING_WINDOW_MS = 30 * 60_000;

async function loadPlan(s: Scope, id: string) {
  const p = await db.plan.findFirst({
    where: { id, merchantId: s.merchantId, mode: s.mode },
    include: { customer: true, merchant: { include: { rules: true } }, installments: { orderBy: { sequence: 'asc' } } },
  });
  if (!p) throw notFound('Plan');
  return p;
}
type LoadedPlan = Awaited<ReturnType<typeof loadPlan>>;

/** What is still unpaid on a plan, as the buyer would be charged it (fees and late fees included). */
export function unpaidBalance(p: { terms: unknown; installments: { sequence: number; status: string; lateFeeKobo: bigint }[] }): bigint {
  const t = termsOf(p.terms);
  return p.installments.filter((i) => isInstallmentUnpaid(i.status as InstallmentStatus)).reduce((n, i) => n + chargeFor(t.quote, i.sequence, i.lateFeeKobo).chargeKobo, 0n);
}

const audited = (by: DefaultActor, p: LoadedPlan, action: string, before: object, after: object) =>
  audit({ actorType: by.type, actorId: by.id, merchantId: p.merchantId, action, targetType: 'plan', targetId: p.id, before, after, ip: by.ip });

// ---------------------------------------------------------------- stop / resume charges

/** No more automatic charges on this plan. The buyer can still pay; the plan stays open. */
export async function stopCharges(s: Scope, id: string, by: DefaultActor, reason?: string) {
  const p = await loadPlan(s, id);
  if (!isPlanOpen(p.status as PlanStatus)) throw conflict('plan_closed', 'This plan is finished, cancelled or written off.');
  if (p.chargesStopped) return { chargesStopped: true, changed: false };
  await db.$transaction(async (tx) => {
    await lockPlan(tx, p.id);
    await tx.plan.update({ where: { id: p.id }, data: { chargesStopped: true } });
    // no retries waiting either
    await tx.installment.updateMany({ where: { planId: p.id, nextAttemptAt: { not: null } }, data: { nextAttemptAt: null } });
  });
  await audited(by, p, 'plan.charges_stopped', { chargesStopped: false }, { chargesStopped: true, reason: reason ?? null });
  return { chargesStopped: true, changed: true };
}

/** Automatic charges again from the next due date (missed installments are not charged at once). */
export async function resumeCharges(s: Scope, id: string, by: DefaultActor) {
  const p = await loadPlan(s, id);
  if (!isPlanOpen(p.status as PlanStatus)) throw conflict('plan_closed', 'This plan is finished, cancelled or written off.');
  if (!p.chargesStopped) return { chargesStopped: false, changed: false };
  await db.plan.update({ where: { id: p.id }, data: { chargesStopped: false } });
  await audited(by, p, 'plan.charges_resumed', { chargesStopped: true }, { chargesStopped: false });
  return { chargesStopped: false, changed: true };
}

// ---------------------------------------------------------------- collections

/** Hand a defaulted plan to the store's collections partner (once per plan), and stop charging. */
export async function sendToCollections(s: Scope, id: string, by: DefaultActor, note?: string) {
  const p = await loadPlan(s, id);
  if (p.status !== 'DEFAULTED') throw conflict('not_defaulted', 'Only a defaulted plan can be sent to collections.');
  if (p.collectionsAt) throw conflict('already_sent', 'This plan was already sent to collections.');
  const partner = p.merchant.rules?.collectionsEmail?.trim();
  if (!partner) throw badRequest('no_partner', "Add your collections partner's email in Settings → Installments first.");

  const at = new Date();
  const moved = await db.$transaction(async (tx) => {
    await lockPlan(tx, p.id);
    const fresh = await tx.plan.findUniqueOrThrow({ where: { id: p.id }, select: { status: true, collectionsAt: true } });
    if (fresh.status !== 'DEFAULTED' || fresh.collectionsAt) return false;
    await tx.plan.update({ where: { id: p.id }, data: { collectionsAt: at, chargesStopped: true } });
    await tx.installment.updateMany({ where: { planId: p.id, nextAttemptAt: { not: null } }, data: { nextAttemptAt: null } });
    return true;
  });
  if (!moved) throw conflict('plan_changed', 'This plan changed in the meantime. Refresh and try again.');

  const t = termsOf(p.terms);
  const balance = unpaidBalance(p);
  const oldest = p.installments.find((i) => i.status === 'OVERDUE');
  const test = p.mode === 'TEST';
  await notify({
    mode: p.mode,
    channel: 'EMAIL',
    // test plans are made-up buyers: never send them to a real agency
    to: test ? p.merchant.email : partner,
    template: 'collections_handover',
    dedupeKey: `collections-${p.id}`,
    planId: p.id,
    data: {
      store: p.merchant.businessName,
      storeContact: p.merchant.supportEmail ?? p.merchant.email,
      storePhone: p.merchant.phone ?? '',
      customer: `${p.customer.firstName} ${p.customer.lastName}`.trim(),
      customerEmail: p.customer.email,
      customerPhone: p.customer.phone ? `+${p.customer.phone}` : 'not given',
      item: p.itemName,
      owed: formatMoney(balance, t.currency),
      paid: formatMoney(p.amountPaidKobo, t.currency),
      since: oldest ? `${daysBetween(oldest.dueDate, today())} days` : '',
      reference: p.merchantRef ? `${p.merchantRef} (PennyVault plan ${p.id})` : `PennyVault plan ${p.id}`,
      note: note ?? '',
      test: test ? `This is a TEST plan. In live mode this email goes to ${partner}.` : '',
    },
  });
  await audited(by, p, 'plan.sent_to_collections', { collectionsAt: null }, { collectionsAt: at.toISOString(), partner, balanceKobo: balance.toString(), note: note ?? null });
  await emitPlanEvent('plan.sent_to_collections', p, { extra: { owedKobo: balance } });
  return { collectionsAt: at, owedKobo: balance };
}

// ---------------------------------------------------------------- write off

/** Close a defaulted plan as a loss: unpaid installments cancelled, nothing more is collected. */
export async function writeOffPlan(s: Scope, id: string, by: DefaultActor, reason: string) {
  const p = await loadPlan(s, id);
  if (p.status !== 'DEFAULTED') throw conflict('not_defaulted', 'Only a defaulted plan can be written off.');
  const pending = await db.transaction.findFirst({ where: { planId: p.id, status: 'PENDING', createdAt: { gte: new Date(Date.now() - PENDING_WINDOW_MS) } }, select: { id: true } });
  if (pending) throw conflict('charge_in_progress', 'A payment on this plan started in the last 30 minutes. Wait for it to finish, then try again.');

  const now = new Date();
  const result = await db.$transaction(async (tx) => {
    await lockPlan(tx, p.id);
    const fresh = await tx.plan.findUniqueOrThrow({ where: { id: p.id }, include: { installments: true } });
    if (fresh.status !== 'DEFAULTED') return null;
    const balance = unpaidBalance(fresh);
    for (const i of fresh.installments.filter((x) => isInstallmentUnpaid(x.status as InstallmentStatus))) {
      await tx.installment.update({ where: { id: i.id }, data: { status: nextInstallmentStatus(i.status as InstallmentStatus, 'CANCELLED'), nextAttemptAt: null } });
    }
    await tx.plan.update({
      where: { id: p.id },
      data: { status: nextPlanStatus('DEFAULTED', 'WRITE_OFF'), writtenOffAt: now, writtenOffKobo: balance, chargesStopped: true, nextDueDate: null },
    });
    return { balance };
  });
  if (!result) throw conflict('plan_changed', 'This plan changed in the meantime. Refresh and try again.');

  await audited(by, p, 'plan.written_off', { status: 'DEFAULTED' }, { status: 'WRITTEN_OFF', writtenOffKobo: result.balance.toString(), reason });
  await emitPlanEvent('plan.written_off', p, { extra: { writtenOffKobo: result.balance, reason } });
  return { status: 'WRITTEN_OFF' as const, writtenOffKobo: result.balance };
}

// ---------------------------------------------------------------- automatic (the daily overdue job)

/**
 * The store's chosen action, right after a plan defaults. Returns a sentence for the store's
 * "plan defaulted" email saying what was done. Never throws: a failure is logged and the plan
 * simply stays defaulted (the store can act by hand).
 */
export async function applyDefaultAction(planId: string): Promise<string> {
  const p = await db.plan.findUnique({ where: { id: planId }, include: { merchant: { include: { rules: true } } } });
  if (!p || p.status !== 'DEFAULTED') return '';
  const s = { merchantId: p.merchantId, mode: p.mode };
  const by: DefaultActor = { type: 'SYSTEM' };
  const action = (p.merchant.rules?.defaultAction ?? 'KEEP_CHARGING') as DefaultAction;
  try {
    switch (action) {
      case 'KEEP_CHARGING':
        return 'Your setting is to keep charging: the saved card is still tried on its retry days and new installments are charged when due. You can stop charges, send the plan to collections or write it off from your dashboard.';
      case 'STOP_CHARGING':
        await stopCharges(s, p.id, by, 'Defaulted (store setting: stop charging)');
        return 'Your setting is to stop charging: automatic charges on this plan have stopped. The buyer can still pay from their PennyVault account.';
      case 'COLLECTIONS':
        if (!p.merchant.rules?.collectionsEmail?.trim()) {
          await stopCharges(s, p.id, by, 'Defaulted (store setting: collections, but no partner email)');
          return "Your setting is to send defaulted plans to collections, but there is no collections partner email in your settings, so we only stopped the automatic charges. Add the email, then send the plan from your dashboard.";
        }
        await sendToCollections(s, p.id, by);
        return `Your setting is to use your collections partner: automatic charges have stopped and the plan was sent to ${p.merchant.rules.collectionsEmail}.`;
      case 'WRITE_OFF':
        await writeOffPlan(s, p.id, by, 'Defaulted (store setting: write off)');
        return 'Your setting is to write off defaulted plans: the plan is closed and what was unpaid is recorded as written off. Nothing more will be collected.';
    }
  } catch (err) {
    logger.error({ err, planId, action }, 'default action failed');
    return 'We could not apply your default setting to this plan automatically. Please choose what to do from your dashboard.';
  }
}
