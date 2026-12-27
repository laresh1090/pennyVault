# backend/src/services/sandbox-sim.ts

Copy this file to `project/backend/src/services/sandbox-sim.ts`. 84 lines. Generated from the real code: do not edit here.

```ts
/*
 * The sandbox simulator: lets a store watch a TEST plan live through months in a minute.
 *
 *   jump          move the plan's dates back so the next payment is due TODAY (or a week on, if
 *                 nothing is upcoming), then run the day's jobs for this plan: overdue, charge,
 *                 retries, reminders. With autopay the saved card is charged right away.
 *   pay_next      charge the saved card now for the next unpaid payment (paying early)
 *   fail_next     the next charge on this plan is declined (mock Paystack only)
 *   mark_overdue  move the dates so the next payment was due yesterday, then run the overdue job
 *
 * Moving dates back is the same as time passing: the jobs only compare dates with today. It only
 * ever touches one test plan; live plans can't be reached (the route checks the mode too).
 */

import { db } from '../db';
import { config } from '../config';
import { daysBetween, today } from '../lib/dates';
import { badRequest, conflict, notFound } from '../lib/errors';
import { mockFailNext } from '../lib/paystack';
import { chargeInstallment, runCollections, runOverdue, runReminders, runRetries } from './collections';
import { isInstallmentUnpaid, isPlanOpen } from './plan-state';
import type { Scope } from './merchant-data';

export const SIM_ACTIONS = ['jump', 'pay_next', 'fail_next', 'mark_overdue'] as const;
export type SimAction = (typeof SIM_ACTIONS)[number];

/** Pretend `days` days passed for this plan: every date on it moves that much earlier. */
async function shiftPlan(planId: string, days: number): Promise<void> {
  if (days <= 0) return;
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Plan" WHERE id = ${planId} FOR UPDATE`;
    await tx.$executeRaw`UPDATE "Installment" SET "dueDate" = "dueDate" - ${days}::int,
      "nextAttemptAt" = "nextAttemptAt" - make_interval(days => ${days}::int) WHERE "planId" = ${planId}`;
    await tx.$executeRaw`UPDATE "Plan" SET "nextDueDate" = "nextDueDate" - ${days}::int WHERE id = ${planId}`;
  });
}

export async function simulate(s: Scope, planId: string, action: SimAction): Promise<{ message: string; days?: number }> {
  if (s.mode !== 'TEST') throw badRequest('test_only', 'The simulator only works on test plans.');
  const p = await db.plan.findFirst({
    where: { id: planId, merchantId: s.merchantId, mode: 'TEST' },
    include: { installments: { orderBy: { sequence: 'asc' } } },
  });
  if (!p) throw notFound('Plan');
  if (!isPlanOpen(p.status)) throw conflict('plan_closed', 'This plan is finished or cancelled.');
  const unpaid = p.installments.filter((i) => isInstallmentUnpaid(i.status));
  const next = unpaid[0];
  if (!next) throw conflict('nothing_due', 'Every payment on this plan is already made.');
  const run = { planId: p.id, inline: true };

  switch (action) {
    case 'fail_next': {
      if (!config.PAYSTACK_MOCK) {
        throw badRequest('mock_only', "Paystack's real test mode can't be told to decline a saved card. Use PAYSTACK_MOCK=true, or a test card that declines.");
      }
      await mockFailNext(p.id);
      return { message: 'The next charge on this plan will be declined.' };
    }
    case 'pay_next': {
      if (!p.autopay) throw conflict('no_autopay', 'This plan has no saved card to charge. The buyer pays with the link in their emails.');
      const r = await chargeInstallment(next.id, { early: true });
      if (!r.charged) throw conflict('not_charged', `Nothing was charged (${r.reason.replace(/_/g, ' ')}).`);
      return { message: r.outcome === 'completed' ? `Payment ${next.sequence} was charged.` : `The charge for payment ${next.sequence} ${r.outcome === 'failed' ? 'was declined' : 'is waiting for Paystack'}.` };
    }
    case 'mark_overdue': {
      const days = Math.max(0, daysBetween(today(), next.dueDate) + 1);
      await shiftPlan(p.id, days);
      await runOverdue(run);
      await runReminders(run);
      return { message: `Payment ${next.sequence} is now overdue.`, days };
    }
    case 'jump': {
      const upcoming = p.installments.find((i) => i.status === 'UPCOMING');
      const days = upcoming ? Math.max(1, daysBetween(today(), upcoming.dueDate)) : 7;
      await shiftPlan(p.id, days);
      await runOverdue(run);
      await runCollections(run);
      await runRetries({ ...run, now: new Date() });
      await runReminders(run);
      return { message: upcoming ? `Jumped ${days} days: payment ${upcoming.sequence} is due today.` : `Jumped ${days} days.`, days };
    }
  }
}
```
