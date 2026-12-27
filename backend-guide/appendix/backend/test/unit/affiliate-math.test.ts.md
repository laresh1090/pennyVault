# backend/test/unit/affiliate-math.test.ts

Copy this file to `project/backend/test/unit/affiliate-math.test.ts`. 310 lines. Generated from the real code: do not edit here.

```ts
import { describe, expect, it } from 'vitest';
import {
  actionsFor,
  nextStatus,
  availableAt,
  canMoveUnder,
  codeCandidates,
  CODE_RE,
  COUPON_RE,
  commissionsForSale,
  costPerSale,
  earningLevels,
  isPayoutDay,
  lagosYear,
  MAX_TAX_BPS,
  lastWorkingDay,
  nextPayoutDay,
  normalizeCode,
  normalizeCoupon,
  payableTotals,
  placeUnder,
  rateIssues,
  rebase,
  refundActions,
  withholding,
  type CommissionRow,
  type Earner,
  type Rates,
} from '../../src/services/affiliate-math';
import { day } from '../../src/lib/dates';

const pct = (over: Partial<Rates> = {}): Rates => ({
  commissionType: 'PERCENT',
  commissionBps: 500,
  commissionKobo: 0n,
  structure: 'DIRECT',
  levels: 1,
  levelBps: [],
  levelKobo: [],
  ...over,
});
const nested = (over: Partial<Rates> = {}) => pct({ structure: 'NESTED', levels: 3, levelBps: [200, 100], ...over });
const fixed = (over: Partial<Rates> = {}) => pct({ commissionType: 'FIXED', commissionBps: 0, commissionKobo: 10_000_00n, ...over });

const person = (id: string, over: Partial<Earner> = {}): Earner => ({ id, status: 'ACTIVE', commissionBps: null, commissionKobo: null, ...over });
const SALE = 1_000_000_00n; // ₦1m

describe('commissionsForSale', () => {
  it('pays only the seller in a direct program, even with an upline', () => {
    expect(commissionsForSale(pct(), person('a'), [person('b')], SALE)).toEqual([{ affiliateId: 'a', level: 1, amountKobo: 50_000_00n }]);
  });

  it('pays each upline level its rate in a nested program', () => {
    expect(commissionsForSale(nested(), person('c'), [person('b'), person('a'), person('z')], SALE)).toEqual([
      { affiliateId: 'c', level: 1, amountKobo: 50_000_00n },
      { affiliateId: 'b', level: 2, amountKobo: 20_000_00n },
      { affiliateId: 'a', level: 3, amountKobo: 10_000_00n },
    ]);
  });

  it('stops where the upline ends', () => {
    expect(commissionsForSale(nested(), person('b'), [person('a')], SALE).map((s) => s.affiliateId)).toEqual(['b', 'a']);
  });

  it('skips levels whose affiliate is not active, without passing them up', () => {
    const shares = commissionsForSale(nested(), person('c'), [person('b', { status: 'PAUSED' }), person('a')], SALE);
    expect(shares).toEqual([
      { affiliateId: 'c', level: 1, amountKobo: 50_000_00n },
      { affiliateId: 'a', level: 3, amountKobo: 10_000_00n },
    ]);
    expect(commissionsForSale(pct(), person('c', { status: 'REMOVED' }), [], SALE)).toEqual([]);
  });

  it("uses the seller's own rate for their sale only", () => {
    const shares = commissionsForSale(nested(), person('c', { commissionBps: 1_000 }), [person('b', { commissionBps: 3_000 })], SALE);
    expect(shares.map((s) => s.amountKobo)).toEqual([100_000_00n, 20_000_00n]);
  });

  it('pays fixed amounts per level', () => {
    const r = fixed({ structure: 'NESTED', levels: 3, levelKobo: [2_000_00n, 1_000_00n] });
    expect(commissionsForSale(r, person('c'), [person('b'), person('a')], SALE).map((s) => s.amountKobo)).toEqual([10_000_00n, 2_000_00n, 1_000_00n]);
    expect(commissionsForSale(r, person('c', { commissionKobo: 15_000_00n }), [], SALE)[0].amountKobo).toBe(15_000_00n);
  });

  it('treats per-installment as a percentage of the sale', () => {
    expect(commissionsForSale(pct({ commissionType: 'PER_INSTALLMENT' }), person('a'), [], SALE)[0].amountKobo).toBe(50_000_00n);
  });

  it('earns nothing on a zero sale and leaves out zero shares', () => {
    expect(commissionsForSale(pct(), person('a'), [], 0n)).toEqual([]);
    expect(commissionsForSale(nested({ levelBps: [0, 100] }), person('c'), [person('b'), person('a')], SALE).map((s) => s.level)).toEqual([1, 3]);
    expect(commissionsForSale(nested({ levelBps: [] }), person('c'), [person('b')], SALE).map((s) => s.level)).toEqual([1]);
    expect(commissionsForSale(fixed({ structure: 'NESTED', levels: 2, levelKobo: [] }), person('c'), [person('b')], SALE).map((s) => s.level)).toEqual([1]);
  });
});

describe('earningLevels and costPerSale', () => {
  it('clamps levels', () => {
    expect(earningLevels(pct({ levels: 4 }))).toBe(1);
    expect(earningLevels(nested({ levels: 9 }))).toBe(5);
    expect(earningLevels(nested({ levels: 0 }))).toBe(1);
  });

  it('adds every level', () => {
    expect(costPerSale(nested(), SALE)).toBe(80_000_00n);
    expect(costPerSale(pct(), SALE)).toBe(50_000_00n);
  });
});

describe('rateIssues', () => {
  it('accepts sensible programs', () => {
    expect(rateIssues(pct())).toEqual({});
    expect(rateIssues(nested())).toEqual({});
    expect(rateIssues(fixed({ structure: 'NESTED', levels: 2, levelKobo: [1n] }))).toEqual({});
  });

  it('needs 2-5 levels and a rate for each upline level', () => {
    expect(rateIssues(nested({ levels: 1, levelBps: [] })).levels).toBeDefined();
    expect(rateIssues(nested({ levels: 6, levelBps: [1, 1, 1, 1, 1] })).levels).toBeDefined();
    expect(rateIssues(nested({ levels: 2.5 })).levels).toBeDefined();
    expect(rateIssues(nested({ levelBps: [200] })).levelRates).toBeDefined();
    expect(rateIssues(nested({ levelBps: [200, 0] })).levelRates).toBeDefined();
    expect(rateIssues(fixed({ structure: 'NESTED', levels: 2, levelKobo: [0n] })).levelRates).toBeDefined();
  });

  it('caps all levels together at 50%', () => {
    expect(rateIssues(nested({ commissionBps: 4_000, levelBps: [600, 500] })).levelRates).toMatch(/50%/);
    expect(rateIssues(pct({ commissionBps: 5_001 })).levelRates).toMatch(/50%/);
  });
});

describe('refundActions', () => {
  const NOW = new Date('2026-12-20T10:00:00Z');
  const LATER = new Date('2027-01-03T10:00:00Z');
  const row = (id: string, over: Partial<CommissionRow> = {}): CommissionRow => ({
    id,
    affiliateId: `aff-${id}`,
    level: 1,
    amountKobo: 50_000_00n,
    status: 'HELD',
    availableAt: LATER,
    adjustsId: null,
    ...over,
  });

  it('cancels unpaid commissions (and their unpaid adjustments) on a full refund', () => {
    const rows = [row('a'), row('b', { status: 'AVAILABLE', level: 2 }), row('x', { adjustsId: 'a', amountKobo: -1n }), row('y', { adjustsId: 'a', amountKobo: -1n, status: 'PAID' })];
    expect(refundActions(rows, SALE, SALE, NOW)).toEqual([
      { kind: 'cancel', id: 'a' },
      { kind: 'cancel', id: 'x' },
      { kind: 'cancel', id: 'b' },
    ]);
  });

  it('takes back paid commission as a negative row available now', () => {
    expect(refundActions([row('a', { status: 'PAID' })], SALE, SALE, NOW)).toEqual([
      { kind: 'adjust', adjustsId: 'a', affiliateId: 'aff-a', level: 1, amountKobo: -50_000_00n, status: 'AVAILABLE', availableAt: NOW },
    ]);
  });

  it('cuts by the refunded share, keeping the hold of unpaid commissions', () => {
    expect(refundActions([row('a')], SALE, 250_000_00n, NOW)).toEqual([
      { kind: 'adjust', adjustsId: 'a', affiliateId: 'aff-a', level: 1, amountKobo: -12_500_00n, status: 'HELD', availableAt: LATER },
    ]);
  });

  it('only takes the difference on a second part refund, and nothing when already cut', () => {
    const rows = [row('a', { status: 'IN_PAYOUT' }), row('x', { adjustsId: 'a', amountKobo: -12_500_00n, status: 'AVAILABLE' })];
    expect(refundActions(rows, SALE, 500_000_00n, NOW)).toEqual([
      { kind: 'adjust', adjustsId: 'a', affiliateId: 'aff-a', level: 1, amountKobo: -12_500_00n, status: 'AVAILABLE', availableAt: NOW },
    ]);
    expect(refundActions(rows, SALE, 250_000_00n, NOW)).toEqual([]);
  });

  it('rounds the cut half up and treats over-refunds as full', () => {
    expect(refundActions([row('a', { amountKobo: 3n, status: 'PAID' })], 2n, 1n, NOW)[0]).toMatchObject({ amountKobo: -2n });
    expect(refundActions([row('a')], SALE, SALE * 2n, NOW)).toEqual([{ kind: 'cancel', id: 'a' }]);
  });

  it('ignores cancelled rows and empty sales', () => {
    expect(refundActions([row('a', { status: 'CANCELLED' }), row('x', { adjustsId: 'a', status: 'CANCELLED' })], SALE, SALE, NOW)).toEqual([]);
    expect(refundActions([row('a')], 0n, 0n, NOW)).toEqual([]);
  });
});

describe('holds and payouts', () => {
  it('waits out the hold days', () => {
    expect(availableAt(new Date('2026-12-16T09:00:00Z'), 14).toISOString()).toBe('2026-12-30T09:00:00.000Z');
    expect(availableAt(new Date('2026-12-16T09:00:00Z'), 0).toISOString()).toBe('2026-12-16T09:00:00.000Z');
  });

  it('totals per affiliate and keeps those over the minimum', () => {
    const totals = payableTotals(
      [
        { affiliateId: 'a', amountKobo: 5_000_00n },
        { affiliateId: 'a', amountKobo: -1_000_00n },
        { affiliateId: 'b', amountKobo: 900_00n },
        { affiliateId: 'c', amountKobo: -100n },
        { affiliateId: 'd', amountKobo: 0n },
      ],
      1_000_00n,
    );
    expect([...totals]).toEqual([['a', 4_000_00n]]);
    expect([...payableTotals([{ affiliateId: 'b', amountKobo: 1n }], 0n)]).toEqual([['b', 1n]]);
  });

  it('pays weekly on Fridays', () => {
    expect(nextPayoutDay(day(2026, 12, 16), 'WEEKLY')).toEqual(day(2026, 12, 18)); // Wed → Fri
    expect(nextPayoutDay(day(2026, 12, 18), 'WEEKLY')).toEqual(day(2026, 12, 18));
    expect(nextPayoutDay(day(2026, 12, 19), 'WEEKLY')).toEqual(day(2026, 12, 25));
    expect(isPayoutDay(new Date('2026-12-18T15:00:00Z'), 'WEEKLY')).toBe(true);
    expect(isPayoutDay(day(2026, 12, 17), 'WEEKLY')).toBe(false);
  });

  it('pays monthly on the last working day', () => {
    expect(lastWorkingDay(day(2026, 1, 10))).toEqual(day(2026, 1, 30)); // 31 Jan 2026 is a Saturday
    expect(lastWorkingDay(day(2026, 5, 2))).toEqual(day(2026, 5, 29)); // 31 May is a Sunday
    expect(lastWorkingDay(day(2026, 12, 1))).toEqual(day(2026, 12, 31));
    expect(nextPayoutDay(day(2026, 12, 16), 'MONTHLY')).toEqual(day(2026, 12, 31));
    expect(nextPayoutDay(day(2026, 1, 31), 'MONTHLY')).toEqual(day(2026, 2, 27));
    expect(isPayoutDay(day(2026, 12, 31), 'MONTHLY')).toBe(true);
  });
});

describe('withholding tax', () => {
  it('keeps back the rate, rounded down to the kobo, and sends the rest', () => {
    expect(withholding(1_000_000n, 500)).toEqual({ taxKobo: 50_000n, netKobo: 950_000n });
    expect(withholding(999n, 750)).toEqual({ taxKobo: 74n, netKobo: 925n }); // 74.925 -> 74
  });
  it('keeps nothing when off, or from a zero or negative amount', () => {
    expect(withholding(10_000n, 0)).toEqual({ taxKobo: 0n, netKobo: 10_000n });
    expect(withholding(0n, 500)).toEqual({ taxKobo: 0n, netKobo: 0n });
    expect(withholding(-5_000n, 500)).toEqual({ taxKobo: 0n, netKobo: -5_000n });
  });
  it('never keeps back more than the highest rate', () => {
    expect(withholding(10_000n, 9_000).taxKobo).toBe((10_000n * BigInt(MAX_TAX_BPS)) / 10_000n);
  });
  it('a tax year runs from midnight to midnight in Lagos', () => {
    const y = lagosYear(2026);
    expect(y.from.toISOString()).toBe('2025-12-31T23:00:00.000Z');
    expect(y.to.toISOString()).toBe('2026-12-31T23:00:00.000Z');
  });
});

describe('the tree', () => {
  const a = { id: 'a', ancestorIds: [], depth: 0 };
  const b = { id: 'b', ancestorIds: ['a'], depth: 1 };
  const c = { id: 'c', ancestorIds: ['b', 'a'], depth: 2 };

  it('places recruits under their parent', () => {
    expect(placeUnder(null)).toEqual({ parentId: null, ancestorIds: [], depth: 0 });
    expect(placeUnder(b)).toEqual({ parentId: 'b', ancestorIds: ['b', 'a'], depth: 2 });
  });

  it('refuses moves into yourself or your downline', () => {
    expect(canMoveUnder(b, null)).toBe(true);
    expect(canMoveUnder(c, a)).toBe(true);
    expect(canMoveUnder(b, b)).toBe(false);
    expect(canMoveUnder(a, c)).toBe(false);
  });

  it("rewrites a downline member's ancestors after a move", () => {
    // b moves to the top: c keeps b as parent and loses a
    expect(rebase(c, 'b', [])).toEqual({ ancestorIds: ['b'], depth: 1 });
    // b moves under z (under y)
    expect(rebase(c, 'b', ['z', 'y'])).toEqual({ ancestorIds: ['b', 'z', 'y'], depth: 3 });
    expect(rebase(a, 'b', ['z'])).toEqual({ ancestorIds: [], depth: 0 });
  });
});

describe('codes', () => {
  it('suggests link codes from the name', () => {
    expect(codeCandidates('Tunde Adeyemi', 4)).toEqual(['tunde', 'tundea', 'tunde2', 'tunde3']);
    expect(codeCandidates('Ọlá', 2)).toEqual(['ola', 'ola2']);
    expect(codeCandidates('Jo', 2)).toEqual(['jopartner', 'jopartner2']);
    expect(codeCandidates('Kemi')).toHaveLength(8);
    expect(codeCandidates('!!')[0]).toBe('partner');
    codeCandidates('Chukwuemeka Obi').forEach((c) => expect(c).toMatch(CODE_RE));
  });

  it('normalizes codes and coupons', () => {
    expect(normalizeCode('  Tunde ')).toBe('tunde');
    expect(normalizeCoupon(' tunde10 ')).toBe('TUNDE10');
    expect(COUPON_RE.test('TUNDE10')).toBe(true);
    expect(COUPON_RE.test('T1')).toBe(false);
  });
});

describe('status changes', () => {
  it('moves people between statuses only along the allowed paths', () => {
    expect(nextStatus('PENDING', 'approve')).toBe('ACTIVE');
    expect(nextStatus('REJECTED', 'approve')).toBe('ACTIVE');
    expect(nextStatus('PENDING', 'reject')).toBe('REJECTED');
    expect(nextStatus('ACTIVE', 'pause')).toBe('PAUSED');
    expect(nextStatus('PAUSED', 'resume')).toBe('ACTIVE');
    expect(nextStatus('PAUSED', 'remove')).toBe('REMOVED');
    expect(nextStatus('ACTIVE', 'approve')).toBeNull();
    expect(nextStatus('REMOVED', 'resume')).toBeNull();
    expect(nextStatus('ACTIVE', 'reject')).toBeNull();
  });

  it('lists what the dashboard can offer', () => {
    expect(actionsFor('PENDING')).toEqual(['approve', 'reject', 'remove']);
    expect(actionsFor('ACTIVE')).toEqual(['pause', 'remove']);
    expect(actionsFor('PAUSED')).toEqual(['resume', 'remove']);
    expect(actionsFor('REJECTED')).toEqual(['approve']);
    expect(actionsFor('REMOVED')).toEqual([]);
  });
});
```
