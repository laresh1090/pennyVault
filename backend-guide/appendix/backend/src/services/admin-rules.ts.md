# backend/src/services/admin-rules.ts

Copy this file to `project/backend/src/services/admin-rules.ts`. 141 lines. Generated from the real code: do not edit here.

```ts
/*
 * Rules for the staff console's people pages and money pages (pure, unit-tested).
 *
 * People: nobody can lock PennyVault out of its own console (the last active super admin can't be
 * disabled or demoted, and nobody changes their own account here), and no business can be left
 * without an active owner.
 */

import type { AdminRole, MerchantRole } from '@prisma/client';

// ---------------------------------------------------------------- staff

export type StaffChange = 'role' | 'deactivate' | 'reset';

/** Why a change to a staff account is refused (null: allowed). */
export function staffRefusal(input: {
  actorId: string;
  target: { id: string; role: AdminRole; active: boolean };
  change: StaffChange;
  newRole?: AdminRole;
  /** active super admins, the target included */
  activeSuperAdmins: number;
}): string | null {
  const { target, change } = input;
  if (input.actorId === target.id) return 'You can\'t change your own account here. Ask another super admin.';
  const losesSuperAdmin = target.role === 'SUPER_ADMIN' && target.active && (change === 'deactivate' || (change === 'role' && input.newRole !== 'SUPER_ADMIN'));
  if (losesSuperAdmin && input.activeSuperAdmins <= 1) return 'This is the last active super admin. Make someone else super admin first.';
  if (change === 'role' && input.newRole === target.role) return 'They already have this role.';
  return null;
}

// ---------------------------------------------------------------- people on a business's team

export type MemberChange = 'deactivate' | 'role';

/** Why a change to someone on a business's team is refused (null: allowed). */
export function memberRefusal(input: {
  target: { role: MerchantRole; active: boolean };
  change: MemberChange;
  newRole?: MerchantRole;
  /** active owners of that business, the target included */
  activeOwners: number;
}): string | null {
  const { target, change } = input;
  const losesOwner = target.role === 'OWNER' && target.active && (change === 'deactivate' || (change === 'role' && input.newRole !== 'OWNER'));
  if (losesOwner && input.activeOwners <= 1) return 'This is the business\'s only owner. Make someone else owner first.';
  if (change === 'role' && input.newRole === target.role) return 'They already have this role.';
  return null;
}

// ---------------------------------------------------------------- settlements

export interface SettlementGroup {
  merchantId: string;
  manual: boolean;
  count: number;
  amountKobo: bigint;
  paystackFeeKobo: bigint;
  pvFeeKobo: bigint;
  merchantNetKobo: bigint;
  refundedKobo: bigint;
}

export interface SettlementRow {
  merchantId: string;
  /** paid by card through Paystack: Paystack paid the store's share into their bank */
  card: { count: number; amountKobo: bigint; paystackFeeKobo: bigint; pvFeeKobo: bigint; merchantNetKobo: bigint; refundedKobo: bigint };
  /** recorded by the store by hand: they hold all the money and owe our fee */
  offline: { count: number; amountKobo: bigint; pvFeeKobo: bigint };
}

const zeroRow = (merchantId: string): SettlementRow => ({
  merchantId,
  card: { count: 0, amountKobo: 0n, paystackFeeKobo: 0n, pvFeeKobo: 0n, merchantNetKobo: 0n, refundedKobo: 0n },
  offline: { count: 0, amountKobo: 0n, pvFeeKobo: 0n },
});

/** One row per store from payment totals grouped by store and manual, biggest card volume first. */
export function settlementRows(groups: readonly SettlementGroup[]): SettlementRow[] {
  const rows = new Map<string, SettlementRow>();
  for (const g of groups) {
    const r = rows.get(g.merchantId) ?? zeroRow(g.merchantId);
    if (g.manual) {
      r.offline.count += g.count;
      r.offline.amountKobo += g.amountKobo;
      r.offline.pvFeeKobo += g.pvFeeKobo;
    } else {
      r.card.count += g.count;
      r.card.amountKobo += g.amountKobo;
      r.card.paystackFeeKobo += g.paystackFeeKobo;
      r.card.pvFeeKobo += g.pvFeeKobo;
      r.card.merchantNetKobo += g.merchantNetKobo;
      r.card.refundedKobo += g.refundedKobo;
    }
    rows.set(g.merchantId, r);
  }
  return [...rows.values()].sort((a, b) => (b.card.amountKobo > a.card.amountKobo ? 1 : b.card.amountKobo < a.card.amountKobo ? -1 : b.offline.amountKobo > a.offline.amountKobo ? 1 : -1));
}

/** All rows added up. */
export function settlementTotals(rows: readonly SettlementRow[]): Omit<SettlementRow, 'merchantId'> {
  const t = zeroRow('');
  for (const r of rows) {
    t.card.count += r.card.count;
    t.card.amountKobo += r.card.amountKobo;
    t.card.paystackFeeKobo += r.card.paystackFeeKobo;
    t.card.pvFeeKobo += r.card.pvFeeKobo;
    t.card.merchantNetKobo += r.card.merchantNetKobo;
    t.card.refundedKobo += r.card.refundedKobo;
    t.offline.count += r.offline.count;
    t.offline.amountKobo += r.offline.amountKobo;
    t.offline.pvFeeKobo += r.offline.pvFeeKobo;
  }
  return { card: t.card, offline: t.offline };
}

/** Payments by day (Lagos days, YYYY-MM-DD), newest first. */
export function byDay<T extends { day: string; manual: boolean; amountKobo: bigint; pvFeeKobo: bigint; merchantNetKobo: bigint; paystackFeeKobo: bigint; refundedKobo: bigint }>(payments: readonly T[]) {
  const days = new Map<string, { day: string; count: number; amountKobo: bigint; paystackFeeKobo: bigint; pvFeeKobo: bigint; merchantNetKobo: bigint; refundedKobo: bigint; offlineCount: number; offlineAmountKobo: bigint; offlineFeeKobo: bigint }>();
  for (const p of payments) {
    const d = days.get(p.day) ?? { day: p.day, count: 0, amountKobo: 0n, paystackFeeKobo: 0n, pvFeeKobo: 0n, merchantNetKobo: 0n, refundedKobo: 0n, offlineCount: 0, offlineAmountKobo: 0n, offlineFeeKobo: 0n };
    if (p.manual) {
      d.offlineCount++;
      d.offlineAmountKobo += p.amountKobo;
      d.offlineFeeKobo += p.pvFeeKobo;
    } else {
      d.count++;
      d.amountKobo += p.amountKobo;
      d.paystackFeeKobo += p.paystackFeeKobo;
      d.pvFeeKobo += p.pvFeeKobo;
      d.merchantNetKobo += p.merchantNetKobo;
      d.refundedKobo += p.refundedKobo;
    }
    days.set(p.day, d);
  }
  return [...days.values()].sort((a, b) => b.day.localeCompare(a.day));
}

/** Longest date range the settlement pages read at once. */
export const MAX_RANGE_DAYS = 92;
```
