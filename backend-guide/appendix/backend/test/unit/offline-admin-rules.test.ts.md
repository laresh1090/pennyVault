# backend/test/unit/offline-admin-rules.test.ts

Copy this file to `project/backend/test/unit/offline-admin-rules.test.ts`. 141 lines. Generated from the real code: do not edit here.

```ts
import { describe, expect, it } from 'vitest';
import { day } from '../../src/lib/dates';
import {
  feeCollectedLedger,
  offlineChannel,
  offlineLedger,
  offlineMethodOf,
  offlineReversal,
  reopenedStatus,
  validPaidOn,
  voidDeadline,
} from '../../src/services/offline-rules';
import { byDay, memberRefusal, settlementRows, settlementTotals, staffRefusal } from '../../src/services/admin-rules';
import { eachLimit } from '../../src/services/reconcile-rules';

const total = (lines: { amountKobo: bigint }[]) => lines.reduce((n, l) => n + l.amountKobo, 0n);

describe('payments recorded by hand', () => {
  it('ledger lines add up to zero, and the fee is owed by the store', () => {
    const lines = offlineLedger(500_000n, 7_500n);
    expect(total(lines)).toBe(0n);
    expect(lines).toEqual([
      { account: 'CUSTOMER_PAYMENT', amountKobo: 500_000n },
      { account: 'MERCHANT_SETTLEMENT', amountKobo: -500_000n },
      { account: 'PV_FEE_DUE', amountKobo: 7_500n },
      { account: 'PV_REVENUE', amountKobo: -7_500n },
    ]);
    expect(offlineLedger(500_000n, 0n)).toHaveLength(2);
  });

  it('undoing reverses every line, and collecting the fee clears the debt', () => {
    const rev = offlineReversal(500_000n, 7_500n);
    expect(total(rev)).toBe(0n);
    expect(rev.find((l) => l.account === 'PV_FEE_DUE')?.amountKobo).toBe(-7_500n);
    const due = [...offlineLedger(500_000n, 7_500n), ...feeCollectedLedger(7_500n)].filter((l) => l.account === 'PV_FEE_DUE');
    expect(total(due)).toBe(0n);
  });

  it('keeps the method in the channel', () => {
    expect(offlineChannel('bank_transfer')).toBe('offline:bank_transfer');
    expect(offlineMethodOf('offline:pos')).toBe('pos');
    expect(offlineMethodOf('offline:cheque')).toBe('other');
    expect(offlineMethodOf('card')).toBeNull();
    expect(offlineMethodOf(null)).toBeNull();
  });

  it('an undone installment goes back to upcoming, due or overdue by its date', () => {
    const today = day(2026, 6, 15);
    expect(reopenedStatus(day(2026, 7, 1), today)).toBe('UPCOMING');
    expect(reopenedStatus(day(2026, 6, 15), today)).toBe('DUE');
    expect(reopenedStatus(day(2026, 6, 1), today)).toBe('OVERDUE');
  });

  it('the paid date is between the plan start and today', () => {
    const today = day(2026, 6, 15);
    const start = day(2026, 5, 1);
    expect(validPaidOn(day(2026, 6, 15), start, today)).toBe(true);
    expect(validPaidOn(day(2026, 5, 1), start, today)).toBe(true);
    expect(validPaidOn(day(2026, 6, 16), start, today)).toBe(false);
    expect(validPaidOn(day(2026, 4, 30), start, today)).toBe(false);
  });

  it('can be undone for 30 days', () => {
    expect(voidDeadline(day(2026, 6, 1)).toISOString().slice(0, 10)).toBe('2026-07-01');
  });
});

describe('staff accounts', () => {
  const target = { id: 'b', role: 'SUPER_ADMIN' as const, active: true };
  it('nobody changes their own account', () => {
    expect(staffRefusal({ actorId: 'b', target, change: 'reset', activeSuperAdmins: 3 })).toMatch(/your own account/);
  });
  it('the last super admin stays', () => {
    expect(staffRefusal({ actorId: 'a', target, change: 'deactivate', activeSuperAdmins: 1 })).toMatch(/last active super admin/);
    expect(staffRefusal({ actorId: 'a', target, change: 'role', newRole: 'OPS', activeSuperAdmins: 1 })).toMatch(/last active super admin/);
    expect(staffRefusal({ actorId: 'a', target, change: 'deactivate', activeSuperAdmins: 2 })).toBeNull();
    expect(staffRefusal({ actorId: 'a', target, change: 'reset', activeSuperAdmins: 1 })).toBeNull();
  });
  it('a role change must change something', () => {
    expect(staffRefusal({ actorId: 'a', target: { ...target, role: 'OPS' }, change: 'role', newRole: 'OPS', activeSuperAdmins: 1 })).toMatch(/already/);
    expect(staffRefusal({ actorId: 'a', target: { ...target, role: 'OPS' }, change: 'role', newRole: 'FINANCE', activeSuperAdmins: 1 })).toBeNull();
  });
});

describe('people on a business team', () => {
  const owner = { role: 'OWNER' as const, active: true };
  it('a business keeps an active owner', () => {
    expect(memberRefusal({ target: owner, change: 'deactivate', activeOwners: 1 })).toMatch(/only owner/);
    expect(memberRefusal({ target: owner, change: 'role', newRole: 'ADMIN', activeOwners: 1 })).toMatch(/only owner/);
    expect(memberRefusal({ target: owner, change: 'deactivate', activeOwners: 2 })).toBeNull();
    expect(memberRefusal({ target: { role: 'SUPPORT', active: true }, change: 'deactivate', activeOwners: 1 })).toBeNull();
    expect(memberRefusal({ target: { role: 'SUPPORT', active: true }, change: 'role', newRole: 'SUPPORT', activeOwners: 1 })).toMatch(/already/);
  });
});

describe('settlements', () => {
  const g = (merchantId: string, manual: boolean, amount: bigint, fee: bigint) => ({
    merchantId,
    manual,
    count: 1,
    amountKobo: amount,
    paystackFeeKobo: manual ? 0n : 100n,
    pvFeeKobo: fee,
    merchantNetKobo: amount - fee - (manual ? 0n : 100n),
    refundedKobo: 0n,
  });

  it('one row per store, card and offline apart, biggest first', () => {
    const rows = settlementRows([g('a', false, 1_000n, 15n), g('b', false, 5_000n, 75n), g('a', true, 2_000n, 30n)]);
    expect(rows.map((r) => r.merchantId)).toEqual(['b', 'a']);
    expect(rows[1]).toMatchObject({ card: { count: 1, amountKobo: 1_000n, pvFeeKobo: 15n }, offline: { count: 1, amountKobo: 2_000n, pvFeeKobo: 30n } });
    const t = settlementTotals(rows);
    expect(t.card).toMatchObject({ count: 2, amountKobo: 6_000n, pvFeeKobo: 90n, paystackFeeKobo: 200n });
    expect(t.offline).toMatchObject({ count: 1, amountKobo: 2_000n, pvFeeKobo: 30n });
  });

  it('adds payments up by day, newest first', () => {
    const p = (dayText: string, manual: boolean, amount: bigint) => ({ day: dayText, manual, amountKobo: amount, pvFeeKobo: 10n, merchantNetKobo: amount - 10n, paystackFeeKobo: 0n, refundedKobo: 0n });
    const days = byDay([p('2026-06-01', false, 100n), p('2026-06-02', false, 200n), p('2026-06-01', true, 50n), p('2026-06-01', false, 300n)]);
    expect(days.map((d) => d.day)).toEqual(['2026-06-02', '2026-06-01']);
    expect(days[1]).toMatchObject({ count: 2, amountKobo: 400n, offlineCount: 1, offlineAmountKobo: 50n, offlineFeeKobo: 10n });
  });
});

describe('eachLimit', () => {
  it('runs everything, never more than the limit at once', async () => {
    let running = 0;
    let most = 0;
    const done: number[] = [];
    await eachLimit([1, 2, 3, 4, 5, 6, 7], 3, async (x) => {
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 5));
      done.push(x);
      running--;
    });
    expect(done.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(most).toBe(3);
  });
});
```
