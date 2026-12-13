import { describe, expect, it } from 'vitest';
import {
  IllegalTransition,
  canInstallment,
  canPlan,
  isInstallmentUnpaid,
  isPlanOpen,
  nextInstallmentStatus,
  nextPlanStatus,
  settlePlanStatus,
  type InstallmentEvent,
  type InstallmentStatus,
  type PlanEvent,
  type PlanStatus,
} from '../../src/services/plan-state';

const PLAN_STATUSES: PlanStatus[] = ['ACTIVE', 'OVERDUE', 'COMPLETED', 'PAID_OFF', 'DEFAULTED', 'CANCELLED'];
const PLAN_EVENTS: PlanEvent[] = ['INSTALLMENT_OVERDUE', 'OVERDUE_CLEARED', 'GRACE_EXPIRED', 'ALL_PAID', 'PAID_OFF', 'CANCELLED'];
const INST_STATUSES: InstallmentStatus[] = ['UPCOMING', 'DUE', 'FAILED', 'OVERDUE', 'PAID', 'WAIVED', 'CANCELLED'];
const INST_EVENTS: InstallmentEvent[] = ['BECAME_DUE', 'CHARGE_FAILED', 'PAST_DUE', 'PAID', 'WAIVED', 'CANCELLED'];

// The full expected table: every (status, event) pair. undefined = not allowed.
const PLAN_TABLE: Record<PlanStatus, Partial<Record<PlanEvent, PlanStatus>>> = {
  ACTIVE: { INSTALLMENT_OVERDUE: 'OVERDUE', OVERDUE_CLEARED: 'ACTIVE', ALL_PAID: 'COMPLETED', PAID_OFF: 'PAID_OFF', CANCELLED: 'CANCELLED' },
  OVERDUE: { INSTALLMENT_OVERDUE: 'OVERDUE', OVERDUE_CLEARED: 'ACTIVE', GRACE_EXPIRED: 'DEFAULTED', ALL_PAID: 'COMPLETED', PAID_OFF: 'PAID_OFF', CANCELLED: 'CANCELLED' },
  DEFAULTED: { INSTALLMENT_OVERDUE: 'DEFAULTED', OVERDUE_CLEARED: 'ACTIVE', GRACE_EXPIRED: 'DEFAULTED', ALL_PAID: 'COMPLETED', PAID_OFF: 'PAID_OFF', CANCELLED: 'CANCELLED' },
  COMPLETED: {},
  PAID_OFF: {},
  CANCELLED: {},
};

const INST_TABLE: Record<InstallmentStatus, Partial<Record<InstallmentEvent, InstallmentStatus>>> = {
  UPCOMING: { BECAME_DUE: 'DUE', PAID: 'PAID', WAIVED: 'WAIVED', CANCELLED: 'CANCELLED' },
  DUE: { CHARGE_FAILED: 'FAILED', PAST_DUE: 'OVERDUE', PAID: 'PAID', WAIVED: 'WAIVED', CANCELLED: 'CANCELLED' },
  FAILED: { CHARGE_FAILED: 'FAILED', PAST_DUE: 'OVERDUE', PAID: 'PAID', WAIVED: 'WAIVED', CANCELLED: 'CANCELLED' },
  OVERDUE: { CHARGE_FAILED: 'OVERDUE', PAID: 'PAID', WAIVED: 'WAIVED', CANCELLED: 'CANCELLED' },
  PAID: {},
  WAIVED: {},
  CANCELLED: {},
};

describe('plan transitions', () => {
  for (const from of PLAN_STATUSES) {
    for (const event of PLAN_EVENTS) {
      const to = PLAN_TABLE[from][event];
      it(`${from} + ${event} -> ${to ?? 'not allowed'}`, () => {
        expect(canPlan(from, event)).toBe(to !== undefined);
        if (to) expect(nextPlanStatus(from, event)).toBe(to);
        else expect(() => nextPlanStatus(from, event)).toThrow(IllegalTransition);
      });
    }
  }

  it('explains what went wrong', () => {
    try {
      nextPlanStatus('CANCELLED', 'ALL_PAID');
    } catch (e) {
      const err = e as IllegalTransition;
      expect(err.message).toBe("Can't apply ALL_PAID to a cancelled plan");
      expect([err.entity, err.from, err.event]).toEqual(['plan', 'CANCELLED', 'ALL_PAID']);
    }
  });
});

describe('installment transitions', () => {
  for (const from of INST_STATUSES) {
    for (const event of INST_EVENTS) {
      const to = INST_TABLE[from][event];
      it(`${from} + ${event} -> ${to ?? 'not allowed'}`, () => {
        expect(canInstallment(from, event)).toBe(to !== undefined);
        if (to) expect(nextInstallmentStatus(from, event)).toBe(to);
        else expect(() => nextInstallmentStatus(from, event)).toThrow(IllegalTransition);
      });
    }
  }

  it('never lets a paid installment be paid twice', () => {
    expect(() => nextInstallmentStatus('PAID', 'PAID')).toThrow("Can't apply PAID to a paid installment");
  });
});

describe('open / unpaid helpers', () => {
  it('knows which plans can still change', () => {
    expect(PLAN_STATUSES.filter(isPlanOpen)).toEqual(['ACTIVE', 'OVERDUE', 'DEFAULTED']);
  });

  it('knows which installments still need paying', () => {
    expect(INST_STATUSES.filter(isInstallmentUnpaid)).toEqual(['UPCOMING', 'DUE', 'FAILED', 'OVERDUE']);
  });
});

describe('settlePlanStatus', () => {
  it('completes a plan when nothing is left', () => {
    expect(settlePlanStatus('ACTIVE', ['PAID', 'PAID', 'PAID'])).toBe('COMPLETED');
    expect(settlePlanStatus('OVERDUE', ['PAID', 'WAIVED'])).toBe('COMPLETED');
    expect(settlePlanStatus('DEFAULTED', ['PAID', 'PAID'])).toBe('COMPLETED');
  });

  it('marks a payoff as PAID_OFF', () => {
    expect(settlePlanStatus('ACTIVE', ['PAID', 'PAID', 'WAIVED'], { payoff: true })).toBe('PAID_OFF');
  });

  it('goes overdue when an installment is overdue', () => {
    expect(settlePlanStatus('ACTIVE', ['PAID', 'OVERDUE', 'UPCOMING'])).toBe('OVERDUE');
  });

  it('leaves OVERDUE and DEFAULTED alone while something is still overdue', () => {
    expect(settlePlanStatus('OVERDUE', ['PAID', 'OVERDUE', 'UPCOMING'])).toBe('OVERDUE');
    expect(settlePlanStatus('DEFAULTED', ['OVERDUE', 'OVERDUE'])).toBe('DEFAULTED');
  });

  it('clears overdue once the customer catches up', () => {
    expect(settlePlanStatus('OVERDUE', ['PAID', 'PAID', 'UPCOMING'])).toBe('ACTIVE');
    expect(settlePlanStatus('DEFAULTED', ['PAID', 'DUE'])).toBe('ACTIVE');
    expect(settlePlanStatus('ACTIVE', ['PAID', 'FAILED'])).toBe('ACTIVE');
  });

  it('never changes a closed plan', () => {
    expect(settlePlanStatus('CANCELLED', ['UPCOMING'])).toBe('CANCELLED');
    expect(settlePlanStatus('COMPLETED', [])).toBe('COMPLETED');
    expect(settlePlanStatus('PAID_OFF', ['PAID'])).toBe('PAID_OFF');
  });
});
