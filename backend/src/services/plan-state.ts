/*
 * Status rules for plans and installments, in one place.
 *
 * Code never writes Plan.status or Installment.status directly: it asks for the next status
 * here with an EVENT ("an installment went overdue", "everything is paid"...). An event that
 * makes no sense for the current status throws, so a bug can't quietly move a cancelled plan
 * back to active.
 *
 * Plan:
 *   (first payment succeeds) -> ACTIVE
 *   ACTIVE    -> OVERDUE     an installment passed its due date unpaid
 *   OVERDUE   -> ACTIVE      the customer paid what was overdue
 *   OVERDUE   -> DEFAULTED   still unpaid after the merchant's grace days
 *   DEFAULTED -> ACTIVE      the customer caught up after all (the merchant still sees the history)
 *   ACTIVE / OVERDUE / DEFAULTED -> COMPLETED   the last installment was paid
 *   ACTIVE / OVERDUE / DEFAULTED -> PAID_OFF    the customer paid the whole balance early
 *   anything except COMPLETED / PAID_OFF / CANCELLED -> CANCELLED   the merchant cancelled
 *   DEFAULTED -> WRITTEN_OFF  the store stopped collecting; what is unpaid is a loss (closed)
 *
 * Installment:
 *   UPCOMING -> DUE        its due date arrived
 *   DUE      -> FAILED     the automatic charge failed (retries follow)
 *   DUE / FAILED -> OVERDUE  the due date passed unpaid
 *   UPCOMING / DUE / FAILED / OVERDUE -> PAID       paid (early, on time, on retry or late)
 *   UPCOMING / DUE / FAILED / OVERDUE -> WAIVED     forgiven (early payoff discount, merchant)
 *   UPCOMING / DUE / FAILED / OVERDUE -> CANCELLED  the plan was cancelled or written off
 *   FAILED + CHARGE_FAILED, OVERDUE + CHARGE_FAILED: stay where they are (another failed retry)
 */

export type PlanStatus = 'ACTIVE' | 'OVERDUE' | 'COMPLETED' | 'PAID_OFF' | 'DEFAULTED' | 'CANCELLED' | 'WRITTEN_OFF';
export type PlanEvent = 'INSTALLMENT_OVERDUE' | 'OVERDUE_CLEARED' | 'GRACE_EXPIRED' | 'ALL_PAID' | 'PAID_OFF' | 'CANCELLED' | 'WRITE_OFF';

export type InstallmentStatus = 'UPCOMING' | 'DUE' | 'FAILED' | 'OVERDUE' | 'PAID' | 'WAIVED' | 'CANCELLED';
export type InstallmentEvent = 'BECAME_DUE' | 'CHARGE_FAILED' | 'PAST_DUE' | 'PAID' | 'WAIVED' | 'CANCELLED';

export class IllegalTransition extends Error {
  constructor(
    readonly entity: 'plan' | 'installment',
    readonly from: string,
    readonly event: string,
  ) {
    super(`Can't apply ${event} to a ${from.toLowerCase()} ${entity}`);
  }
}

const PLAN: Record<PlanEvent, Partial<Record<PlanStatus, PlanStatus>>> = {
  INSTALLMENT_OVERDUE: { ACTIVE: 'OVERDUE', OVERDUE: 'OVERDUE', DEFAULTED: 'DEFAULTED' },
  OVERDUE_CLEARED: { OVERDUE: 'ACTIVE', DEFAULTED: 'ACTIVE', ACTIVE: 'ACTIVE' },
  GRACE_EXPIRED: { OVERDUE: 'DEFAULTED', DEFAULTED: 'DEFAULTED' },
  ALL_PAID: { ACTIVE: 'COMPLETED', OVERDUE: 'COMPLETED', DEFAULTED: 'COMPLETED' },
  PAID_OFF: { ACTIVE: 'PAID_OFF', OVERDUE: 'PAID_OFF', DEFAULTED: 'PAID_OFF' },
  CANCELLED: { ACTIVE: 'CANCELLED', OVERDUE: 'CANCELLED', DEFAULTED: 'CANCELLED' },
  WRITE_OFF: { DEFAULTED: 'WRITTEN_OFF' },
};

const INSTALLMENT: Record<InstallmentEvent, Partial<Record<InstallmentStatus, InstallmentStatus>>> = {
  BECAME_DUE: { UPCOMING: 'DUE' },
  CHARGE_FAILED: { DUE: 'FAILED', FAILED: 'FAILED', OVERDUE: 'OVERDUE' },
  PAST_DUE: { DUE: 'OVERDUE', FAILED: 'OVERDUE' },
  PAID: { UPCOMING: 'PAID', DUE: 'PAID', FAILED: 'PAID', OVERDUE: 'PAID' },
  WAIVED: { UPCOMING: 'WAIVED', DUE: 'WAIVED', FAILED: 'WAIVED', OVERDUE: 'WAIVED' },
  CANCELLED: { UPCOMING: 'CANCELLED', DUE: 'CANCELLED', FAILED: 'CANCELLED', OVERDUE: 'CANCELLED' },
};

/** Next plan status for `event`, or throws IllegalTransition. */
export function nextPlanStatus(from: PlanStatus, event: PlanEvent): PlanStatus {
  const to = PLAN[event][from];
  if (!to) throw new IllegalTransition('plan', from, event);
  return to;
}

/** Next installment status for `event`, or throws IllegalTransition. */
export function nextInstallmentStatus(from: InstallmentStatus, event: InstallmentEvent): InstallmentStatus {
  const to = INSTALLMENT[event][from];
  if (!to) throw new IllegalTransition('installment', from, event);
  return to;
}

export const canPlan = (from: PlanStatus, event: PlanEvent): boolean => PLAN[event][from] !== undefined;
export const canInstallment = (from: InstallmentStatus, event: InstallmentEvent): boolean => INSTALLMENT[event][from] !== undefined;

/** Plans that can still take money or change. */
export const PLAN_OPEN: readonly PlanStatus[] = ['ACTIVE', 'OVERDUE', 'DEFAULTED'];
export const isPlanOpen = (s: PlanStatus): boolean => PLAN_OPEN.includes(s);

/** Installments that still need paying. */
export const INSTALLMENT_UNPAID: readonly InstallmentStatus[] = ['UPCOMING', 'DUE', 'FAILED', 'OVERDUE'];
export const isInstallmentUnpaid = (s: InstallmentStatus): boolean => INSTALLMENT_UNPAID.includes(s);

/**
 * What a plan's status should be, given its installments, after any payment or daily check.
 * Used to settle the plan after an installment changes:
 *   - nothing left unpaid      -> ALL_PAID (or PAID_OFF if the caller says it was a payoff)
 *   - anything OVERDUE         -> stays OVERDUE / DEFAULTED (the overdue job decides DEFAULTED)
 *   - otherwise                -> ACTIVE (overdue cleared)
 */
export function settlePlanStatus(current: PlanStatus, installments: readonly InstallmentStatus[], opts: { payoff?: boolean } = {}): PlanStatus {
  if (!isPlanOpen(current)) return current;
  const unpaid = installments.filter(isInstallmentUnpaid);
  if (unpaid.length === 0) return nextPlanStatus(current, opts.payoff ? 'PAID_OFF' : 'ALL_PAID');
  if (unpaid.includes('OVERDUE')) return current === 'ACTIVE' ? nextPlanStatus(current, 'INSTALLMENT_OVERDUE') : current;
  return nextPlanStatus(current, 'OVERDUE_CLEARED');
}
