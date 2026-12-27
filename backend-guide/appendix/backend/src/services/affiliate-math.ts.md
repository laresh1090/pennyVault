# backend/src/services/affiliate-math.ts

Copy this file to `project/backend/src/services/affiliate-math.ts`. 280 lines. Generated from the real code: do not edit here.

```ts
/*
 * Affiliate money and tree rules. Pure functions, no I/O (fully unit-tested).
 *
 * Commission levels:
 *   level 1   the affiliate who made the sale (their own rate if the store set one, else the program's)
 *   level 2+  their upline, nearest first, in a NESTED program only, up to `levels`
 * A level whose affiliate is not ACTIVE earns nothing and is skipped (not passed further up).
 *
 * Refunds never edit a commission's amount: they add negative "adjustment" rows (adjustsId), so
 * what was earned and what was taken back both stay on record. A full refund of a commission that
 * was not paid yet simply cancels it.
 */

import { percentOf } from '../lib/money';
import { addDays, addMonthsClamped, day, startOfDay } from '../lib/dates';

export type CommissionKind = 'PERCENT' | 'FIXED' | 'PER_INSTALLMENT';
export type Structure = 'DIRECT' | 'NESTED';
export type Status = 'PENDING' | 'ACTIVE' | 'PAUSED' | 'REMOVED' | 'REJECTED';
export type CommissionStatus = 'HELD' | 'AVAILABLE' | 'IN_PAYOUT' | 'PAID' | 'CANCELLED';
export type Schedule = 'WEEKLY' | 'MONTHLY';

export const MAX_LEVELS = 5;
/** Every level's percentage together may not pass this (bps of the sale). */
export const MAX_TOTAL_BPS = 5_000;

export interface Rates {
  commissionType: CommissionKind;
  commissionBps: number;
  commissionKobo: bigint;
  structure: Structure;
  levels: number;
  /** PERCENT: rate for level 2, 3... */
  levelBps: number[];
  /** FIXED: amount for level 2, 3... */
  levelKobo: bigint[];
}

export interface Earner {
  id: string;
  status: Status;
  commissionBps: number | null;
  commissionKobo: bigint | null;
}

export interface Share {
  affiliateId: string;
  level: number;
  amountKobo: bigint;
}

/** PER_INSTALLMENT belongs to Installments; on its own an affiliate sale is paid like PERCENT. */
const isFixed = (r: Rates) => r.commissionType === 'FIXED';

/** How many levels actually earn: always 1 for DIRECT. */
export function earningLevels(r: Rates): number {
  return r.structure === 'NESTED' ? Math.min(Math.max(r.levels, 1), MAX_LEVELS) : 1;
}

/** What each level earns on one sale of `amount`, seller first. Levels that earn 0 are left out. */
export function commissionsForSale(r: Rates, seller: Earner, upline: readonly Earner[], amount: bigint): Share[] {
  if (amount <= 0n) return [];
  const out: Share[] = [];
  const add = (who: Earner, level: number, value: bigint) => {
    if (who.status === 'ACTIVE' && value > 0n) out.push({ affiliateId: who.id, level, amountKobo: value });
  };

  add(seller, 1, isFixed(r) ? (seller.commissionKobo ?? r.commissionKobo) : percentOf(amount, seller.commissionBps ?? r.commissionBps));

  const levels = earningLevels(r);
  for (let level = 2; level <= levels; level++) {
    const who = upline[level - 2];
    if (!who) break;
    add(who, level, isFixed(r) ? (r.levelKobo[level - 2] ?? 0n) : percentOf(amount, r.levelBps[level - 2] ?? 0));
  }
  return out;
}

/** The most a store pays on one sale of `amount` if every level is filled (for the settings preview). */
export function costPerSale(r: Rates, amount: bigint): bigint {
  const all: Earner[] = Array.from({ length: MAX_LEVELS }, (_, i) => ({ id: String(i), status: 'ACTIVE', commissionBps: null, commissionKobo: null }));
  return commissionsForSale(r, all[0], all.slice(1), amount).reduce((a, s) => a + s.amountKobo, 0n);
}

/** Problems with a program's rates, as { field: message } (empty when fine). */
export function rateIssues(r: Rates): Record<string, string> {
  const issues: Record<string, string> = {};
  if (r.structure === 'NESTED') {
    if (!Number.isInteger(r.levels) || r.levels < 2 || r.levels > MAX_LEVELS) issues.levels = `Choose 2 to ${MAX_LEVELS} levels`;
    const need = Math.max(0, Math.min(r.levels, MAX_LEVELS) - 1);
    const rates = isFixed(r) ? r.levelKobo : r.levelBps;
    if (rates.length !== need || rates.some((v) => v <= 0)) issues.levelRates = 'Enter what each upline level earns';
  }
  if (!isFixed(r)) {
    const total = r.commissionBps + (r.structure === 'NESTED' ? r.levelBps.reduce((a, b) => a + b, 0) : 0);
    if (total > MAX_TOTAL_BPS) issues.levelRates = `All levels together can't pass ${MAX_TOTAL_BPS / 100}% of the sale`;
  }
  return issues;
}

// ---------------------------------------------------------------- refunds

export interface CommissionRow {
  id: string;
  affiliateId: string;
  level: number;
  amountKobo: bigint;
  status: CommissionStatus;
  availableAt: Date;
  adjustsId: string | null;
}

export type RefundAction =
  | { kind: 'cancel'; id: string }
  | { kind: 'adjust'; adjustsId: string; affiliateId: string; level: number; amountKobo: bigint; status: 'HELD' | 'AVAILABLE'; availableAt: Date };

const unpaid = (s: CommissionStatus) => s === 'HELD' || s === 'AVAILABLE';

/**
 * What to change on a sale's commissions after its refunds now total `refundedKobo` of `saleKobo`.
 * Each commission is cut by the same share as the sale (rounded half up), less any cut already made.
 */
export function refundActions(rows: readonly CommissionRow[], saleKobo: bigint, refundedKobo: bigint, now: Date): RefundAction[] {
  if (saleKobo <= 0n) return [];
  const refunded = refundedKobo > saleKobo ? saleKobo : refundedKobo;
  const full = refunded === saleKobo;
  const out: RefundAction[] = [];

  for (const base of rows) {
    if (base.adjustsId || base.status === 'CANCELLED') continue;
    const adjustments = rows.filter((a) => a.adjustsId === base.id && a.status !== 'CANCELLED');

    if (full && unpaid(base.status)) {
      // nothing paid yet: cancel it and whatever was already taken off it (if those are unpaid too)
      out.push({ kind: 'cancel', id: base.id });
      for (const a of adjustments) if (unpaid(a.status)) out.push({ kind: 'cancel', id: a.id });
      continue;
    }

    const cut = (base.amountKobo * refunded * 2n + saleKobo) / (saleKobo * 2n); // round half up
    const effective = adjustments.reduce((sum, a) => sum + a.amountKobo, base.amountKobo);
    const delta = base.amountKobo - cut - effective;
    if (delta >= 0n) continue;
    out.push(
      unpaid(base.status)
        ? { kind: 'adjust', adjustsId: base.id, affiliateId: base.affiliateId, level: base.level, amountKobo: delta, status: base.status as 'HELD' | 'AVAILABLE', availableAt: base.availableAt }
        : { kind: 'adjust', adjustsId: base.id, affiliateId: base.affiliateId, level: base.level, amountKobo: delta, status: 'AVAILABLE', availableAt: now },
    );
  }
  return out;
}

// ---------------------------------------------------------------- holds and payouts

/** When a commission from a sale at `occurredAt` can be paid. */
export function availableAt(occurredAt: Date, holdDays: number): Date {
  return new Date(occurredAt.getTime() + holdDays * 86_400_000);
}

/**
 * Who gets paid from their AVAILABLE rows: one line per affiliate whose total is at least
 * `minPayout` (and above zero). A negative total (refunds after payment) waits for more sales.
 */
export function payableTotals(rows: readonly { affiliateId: string; amountKobo: bigint }[], minPayout: bigint): Map<string, bigint> {
  const totals = new Map<string, bigint>();
  for (const r of rows) totals.set(r.affiliateId, (totals.get(r.affiliateId) ?? 0n) + r.amountKobo);
  const floor = minPayout > 1n ? minPayout : 1n;
  for (const [id, total] of totals) if (total < floor) totals.delete(id);
  return totals;
}

// ---------------------------------------------------------------- withholding tax (E2)

/** A store may keep back 0.5% to 25% of each payout line as withholding tax (0 = off). */
export const MIN_TAX_BPS = 50;
export const MAX_TAX_BPS = 2_500;

/**
 * Split one payout line into the tax the store keeps back (rounded down to the kobo) and what is
 * sent. Nothing is kept back from a zero or negative amount.
 */
export function withholding(grossKobo: bigint, bps: number): { taxKobo: bigint; netKobo: bigint } {
  if (grossKobo <= 0n || bps <= 0) return { taxKobo: 0n, netKobo: grossKobo };
  const taxKobo = (grossKobo * BigInt(Math.min(bps, MAX_TAX_BPS))) / 10_000n;
  return { taxKobo, netKobo: grossKobo - taxKobo };
}

/** A calendar year in Lagos time (UTC+1, no daylight saving), as [from, to) instants. */
export function lagosYear(year: number): { from: Date; to: Date } {
  const hour = 3_600_000;
  return { from: new Date(Date.UTC(year, 0, 1) - hour), to: new Date(Date.UTC(year + 1, 0, 1) - hour) };
}

const FRIDAY = 5;

/** The last Monday-to-Friday of the month that `d` is in. */
export function lastWorkingDay(d: Date): Date {
  let last = addDays(addMonthsClamped(day(d.getUTCFullYear(), d.getUTCMonth() + 1, 1), 1), -1);
  while (last.getUTCDay() === 0 || last.getUTCDay() === 6) last = addDays(last, -1);
  return last;
}

/** The next payout day on or after `from` (a calendar day): Fridays, or each month's last working day. */
export function nextPayoutDay(from: Date, schedule: Schedule): Date {
  const d = startOfDay(from);
  if (schedule === 'WEEKLY') return addDays(d, (FRIDAY - d.getUTCDay() + 7) % 7);
  const thisMonth = lastWorkingDay(d);
  return thisMonth >= d ? thisMonth : lastWorkingDay(addMonthsClamped(day(d.getUTCFullYear(), d.getUTCMonth() + 1, 1), 1));
}

export const isPayoutDay = (d: Date, schedule: Schedule): boolean => nextPayoutDay(d, schedule).getTime() === startOfDay(d).getTime();

// ---------------------------------------------------------------- the tree

export interface Node {
  id: string;
  ancestorIds: string[];
  depth: number;
}

/** Upline fields for someone joining under `parent` (or directly with the store). */
export function placeUnder(parent: Node | null): { parentId: string | null; ancestorIds: string[]; depth: number } {
  if (!parent) return { parentId: null, ancestorIds: [], depth: 0 };
  return { parentId: parent.id, ancestorIds: [parent.id, ...parent.ancestorIds], depth: parent.depth + 1 };
}

/** Moving `who` under `to` must not put them under themself or under their own downline. */
export const canMoveUnder = (who: Node, to: Node | null): boolean => !to || (to.id !== who.id && !to.ancestorIds.includes(who.id));

/** A downline member's new ancestors after `moved` was given `movedAncestors`. */
export function rebase(member: Node, movedId: string, movedAncestors: string[]): { ancestorIds: string[]; depth: number } {
  const at = member.ancestorIds.indexOf(movedId);
  if (at < 0) return { ancestorIds: member.ancestorIds, depth: member.depth };
  const ancestorIds = [...member.ancestorIds.slice(0, at + 1), ...movedAncestors];
  return { ancestorIds, depth: ancestorIds.length };
}

// ---------------------------------------------------------------- link codes and coupons

export const CODE_RE = /^[a-z0-9][a-z0-9_-]{2,29}$/;
export const COUPON_RE = /^[A-Z0-9][A-Z0-9_-]{2,29}$/;

export const normalizeCode = (s: string): string => s.trim().toLowerCase();
export const normalizeCoupon = (s: string): string => s.trim().toUpperCase();

/** Link codes to try for a new affiliate, best first: "tunde", "tundea", "tunde2", "tunde3"... */
export function codeCandidates(name: string, count = 8): string[] {
  const words = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  let base = (words[0] ?? '').slice(0, 20);
  if (base.length < 3) base = (words.join('') + 'partner').slice(0, 20);
  const out = [base];
  if (words[1]) out.push(base + words[1][0]);
  for (let n = 2; out.length < count; n++) out.push(`${base}${n}`);
  return out.slice(0, count);
}

// ---------------------------------------------------------------- what the store can do to an affiliate

export type AffiliateAction = 'approve' | 'reject' | 'pause' | 'resume' | 'remove';

const MOVES: Record<AffiliateAction, readonly Status[]> = {
  approve: ['PENDING', 'REJECTED'], // a rejected applicant can still be let in later
  reject: ['PENDING'],
  pause: ['ACTIVE'],
  resume: ['PAUSED'],
  remove: ['PENDING', 'ACTIVE', 'PAUSED'],
};
const RESULT: Record<AffiliateAction, Status> = { approve: 'ACTIVE', reject: 'REJECTED', pause: 'PAUSED', resume: 'ACTIVE', remove: 'REMOVED' };

/** The status after an action, or null if the action doesn't apply to someone in `from`. */
export const nextStatus = (from: Status, action: AffiliateAction): Status | null => (MOVES[action].includes(from) ? RESULT[action] : null);

/** Actions the dashboard offers for someone in this status. */
export const actionsFor = (from: Status): AffiliateAction[] => (Object.keys(MOVES) as AffiliateAction[]).filter((a) => MOVES[a].includes(from));
```
