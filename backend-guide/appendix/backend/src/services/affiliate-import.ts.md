# backend/src/services/affiliate-import.ts

Copy this file to `project/backend/src/services/affiliate-import.ts`. 95 lines. Generated from the real code: do not edit here.

```ts
import type { Affiliate, Merchant } from '@prisma/client';
import { db, isUniqueError } from '../db';
import { badRequest, conflict } from '../lib/errors';
import { placeUnder } from './affiliate-math';
import { checkImport, type RowResult } from './affiliate-import-rules';
import { isReservedCode, sendWelcome } from './affiliates';
import { emitAffiliateEvent, ensureDefaultCoupon } from './referrals';

/*
 * E1: a store brings its existing partners in from a CSV. The same file is sent twice: first to
 * preview (every row with what is wrong), then to import. Only the rows that are ok are created;
 * people already in the program are left as they are. Rules: affiliate-import-rules.ts.
 *
 * Imported people are ACTIVE at once (the store already works with them), get their default coupon
 * and the `affiliate.approved` webhook, and, if the store ticks it, the usual welcome email with
 * their link and the partner portal. Their email isn't proved yet: the portal asks for a code at
 * sign-in anyway.
 */

const rowView = (r: RowResult) => ({
  line: r.line,
  name: r.name,
  email: r.email,
  code: r.code,
  phone: r.phone,
  upline: r.upline,
  commissionBps: r.commissionBps,
  commissionKobo: r.commissionKobo?.toString() ?? null,
  status: r.status,
  problems: r.problems,
  warnings: r.warnings,
});

export async function importAffiliates(m: Merchant, csv: string, opts: { commit: boolean; welcome: boolean }) {
  const program = await db.affiliateProgram.findUnique({ where: { merchantId: m.id } });
  if (!program) throw badRequest('no_program', 'Set up your partner program first.');
  const existing = await db.affiliate.findMany({ where: { merchantId: m.id }, select: { id: true, email: true, code: true, status: true, ancestorIds: true, depth: true } });
  const check = checkImport(csv, {
    commissionType: program.commissionType,
    nested: program.structure === 'NESTED',
    uplineBps: program.structure === 'NESTED' && program.commissionType !== 'FIXED' ? program.levelBps.reduce((s, b) => s + b, 0) : 0,
    existing,
    reserved: isReservedCode,
  });
  if (check.fileError) throw badRequest('invalid_file', check.fileError);
  const preview = { counts: check.counts, rows: check.rows.map(rowView) };
  if (!opts.commit) return { ...preview, imported: 0 };
  if (!check.order.length) throw badRequest('nothing_to_import', 'No row can be imported. Fix the rows marked with a problem and try again.');

  const fixed = program.commissionType === 'FIXED';
  const byLine = new Map(check.rows.map((r) => [r.line, r]));
  const byId = new Map(existing.map((e) => [e.id, e]));
  const now = new Date();
  // uplines first, so each person's place in the tree is known when they are created
  const created = await db.$transaction(
    async (tx) => {
      const made = new Map<number, Affiliate>();
      for (const line of check.order) {
        const r = byLine.get(line)!;
        const parent = !r.parent ? null : 'id' in r.parent ? byId.get(r.parent.id)! : made.get(r.parent.line)!;
        const a = await tx.affiliate.create({
          data: {
            merchantId: m.id,
            email: r.email,
            code: r.code!,
            name: r.name,
            phone: r.phone,
            note: r.note,
            status: 'ACTIVE',
            approvedAt: now,
            commissionBps: fixed ? null : r.commissionBps,
            commissionKobo: fixed ? r.commissionKobo : null,
            ...placeUnder(parent),
          },
        });
        made.set(line, a);
      }
      return [...made.values()];
    },
    { timeout: 120_000 },
  ).catch((e) => {
    // someone joined (or was added) with one of these emails or codes since the check above
    if (isUniqueError(e)) throw conflict('changed', 'Someone in this file joined while you were importing. Check the file again.');
    throw e;
  });

  const store = { ...m, affiliateProgram: program };
  for (const a of created) {
    await ensureDefaultCoupon(a);
    await emitAffiliateEvent('affiliate.approved', a, now);
    if (opts.welcome) await sendWelcome(store, a, `aff-welcome:${a.id}:import`);
  }
  return { ...preview, imported: created.length };
}
```
