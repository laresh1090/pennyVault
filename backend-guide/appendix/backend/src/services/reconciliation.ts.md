# backend/src/services/reconciliation.ts

Copy this file to `project/backend/src/services/reconciliation.ts`. 198 lines. Generated from the real code: do not edit here.

```ts
/*
 * Daily reconciliation with Paystack (job `reconcile.daily`, 02:00 Lagos; also "Run now" in the
 * admin console). For each mode that has a Paystack key:
 *
 *   1. Unfinished payments older than 2 hours: ask Paystack again (confirmPayment). Paid ones are
 *      applied now (a webhook we missed); declined ones are marked FAILED; ones still unfinished
 *      after a day are marked FAILED as abandoned (an automatic charge is flagged instead).
 *   2. Payments marked SUCCESS in the last 24 hours: Paystack must agree on status, amount and
 *      currency. Paystack's list of payments is read in pages of 100 (a few calls for a whole day);
 *      only a payment missing from that list is asked about on its own.
 *      Payments the store recorded by hand (manual) never went through Paystack and are skipped.
 *   3. Payments waiting for a person (needsReview) are listed every day until someone closes them.
 *
 * The result is one ReconciliationRun per mode and day (a second run that day replaces it). If
 * anything is found, OPS_EMAIL gets an alert.
 */

import type { Mode, ReconciliationRun, Transaction } from '@prisma/client';
import { db, toJson } from '../db';
import { config } from '../config';
import { logger } from '../logger';
import { accountOf, paystack, paystackAccounts, type ListedTransaction, type PaystackTarget } from '../lib/paystack';
import { today } from '../lib/dates';
import { confirmPayment, isAutoCharge } from './payments';
import { notify } from './notifications';
import { emitPaymentEvent } from './merchant-webhooks';
import { compareSuccess, eachLimit, isAbandoned, STALE_AFTER_MS, type Mismatch } from './reconcile-rules';

const BATCH = 200;
/** Paystack calls at the same time (single-payment checks). */
const PARALLEL = 5;
/** Paystack list pages read at most (100 payments each); past that, payments are checked one by one. */
const MAX_LIST_PAGES = 100;


/** One Paystack account's payments created in [from, to], by reference. null if the list could not be read whole. */
async function paystackPayments(target: PaystackTarget, from: Date, to: Date): Promise<Map<string, ListedTransaction> | null> {
  const out = new Map<string, ListedTransaction>();
  try {
    for (let page = 1; page <= MAX_LIST_PAGES; page++) {
      const r = await paystack.listTransactions(target, { from, to, page, perPage: 100 });
      for (const row of r.rows) out.set(row.reference, row);
      if (page >= r.pageCount || r.rows.length === 0) return out;
    }
    return out; // very busy day: the rest are verified one by one
  } catch (err) {
    logger.warn({ err, account: typeof target === 'string' ? 'main' : target.currency }, '[reconcile] Paystack list failed; checking payments one by one');
    return null;
  }
}

const after = (cursor: string | null) => (cursor ? { id: { gt: cursor } } : {});

/** Every row a query returns, BATCH at a time (paged by id, so a row changed on the way is never read twice). */
async function* pages<T extends { id: string }>(load: (cursor: string | null) => Promise<T[]>): AsyncGenerator<T> {
  let cursor: string | null = null;
  for (;;) {
    const rows = await load(cursor);
    yield* rows;
    if (rows.length < BATCH) return;
    cursor = rows[rows.length - 1].id;
  }
}

/** Modes we can check: test always works (mock or test key); live only with a live key. */
export function reconcilableModes(): Mode[] {
  const modes: Mode[] = ['TEST'];
  if (config.PAYSTACK_SECRET_KEY_LIVE || Object.keys(config.PAYSTACK_ACCOUNTS_LIVE).length || config.PAYSTACK_MOCK) modes.push('LIVE');
  return modes;
}

export async function reconcile(mode: Mode, now: Date = new Date()): Promise<ReconciliationRun> {
  const mismatches: Mismatch[] = [];
  let checked = 0;
  const add = (t: { id: string; paystackRef: string; merchantId: string }, kind: Mismatch['kind'], detail: string) =>
    mismatches.push({ kind, detail, reference: t.paystackRef, transactionId: t.id, merchantId: t.merchantId });

  // 1. unfinished payments, PARALLEL at a time
  const stale: Transaction[] = [];
  for await (const t of pages((cursor) =>
    db.transaction.findMany({
      where: { ...after(cursor), mode, status: 'PENDING', needsReview: false, manual: false, createdAt: { lt: new Date(now.getTime() - STALE_AFTER_MS) } },
      orderBy: { id: 'asc' },
      take: BATCH,
    }),
  ))
    stale.push(t);
  await eachLimit(stale, PARALLEL, async (t) => {
    checked++;
    try {
      const r = await confirmPayment(mode, t.paystackRef);
      if (r.outcome === 'completed' || r.outcome === 'already') add(t, 'missed_webhook', 'Paid at Paystack; applied by reconciliation');
      else if (r.outcome === 'review') add(t, 'needs_review', r.reason);
      else if (r.outcome === 'pending' && isAbandoned(t.createdAt, now)) {
        if (t.kind === 'INSTALLMENT' && isAutoCharge(t)) add(t, 'charge_stuck', 'Automatic charge still pending after a day');
        else {
          const closed = await db.transaction.updateMany({
            where: { id: t.id, status: 'PENDING' },
            data: { status: 'FAILED', failureReason: 'Not completed (abandoned)' },
          });
          // the buyer left Paystack's page without paying: the store's server hears about it
          if (closed.count) await emitPaymentEvent('payment.failed', t, { extra: { reason: 'abandoned' } });
        }
      }
    } catch (err) {
      add(t, 'verify_error', err instanceof Error ? err.message : String(err));
    }
  });

  // 2. the last 24 hours' successes, against Paystack's list (payments can be created a while
  //    before they are paid, so the list starts two days back)
  const since = new Date(now.getTime() - 24 * 3_600_000);
  //    Each Paystack account (one per currency, lib/paystack.ts) has its own list.
  const lists = new Map<string, Map<string, ListedTransaction> | null>();
  for (const a of paystackAccounts(mode)) lists.set(a.account, await paystackPayments(a.target, new Date(now.getTime() - 48 * 3_600_000), now));
  const missing: { t: Transaction; currency: string }[] = [];
  for await (const t of pages((cursor) =>
    db.transaction.findMany({
      where: { ...after(cursor), mode, status: 'SUCCESS', manual: false, paidAt: { gte: since, lt: now } },
      orderBy: { id: 'asc' },
      take: BATCH,
    }),
  )) {
    checked++;
    const theirs = lists.get(accountOf({ mode, currency: t.currency }))?.get(t.paystackRef);
    if (theirs) for (const p of compareSuccess({ amountKobo: t.amountKobo, currency: t.currency }, theirs)) add(t, p.kind, p.detail);
    else missing.push({ t, currency: t.currency });
  }
  await eachLimit(missing, PARALLEL, async ({ t, currency }) => {
    try {
      const v = await paystack.verify({ mode, currency }, t.paystackRef);
      for (const p of compareSuccess({ amountKobo: t.amountKobo, currency }, v)) add(t, p.kind, p.detail);
    } catch (err) {
      add(t, 'verify_error', err instanceof Error ? err.message : String(err));
    }
  });

  // 3. still waiting for a person
  const review = await db.transaction.findMany({ where: { mode, needsReview: true }, take: BATCH, orderBy: { createdAt: 'asc' } });
  for (const t of review) add(t, 'needs_review', t.reviewNote ?? 'Waiting for review');

  const date = today(now);
  const run = await db.reconciliationRun.upsert({
    where: { mode_date: { mode, date } },
    create: { mode, date, checked, mismatches: toJson(mismatches) },
    update: { checked, mismatches: toJson(mismatches), createdAt: now },
  });
  logger.info({ mode, checked, mismatches: mismatches.length }, '[reconcile] done');
  if (mismatches.length) await alertOps(run, mismatches);
  return run;
}

async function alertOps(run: ReconciliationRun, mismatches: Mismatch[]) {
  const counts = new Map<string, number>();
  for (const m of mismatches) counts.set(m.kind, (counts.get(m.kind) ?? 0) + 1);
  await notify({
    mode: run.mode,
    channel: 'EMAIL',
    to: config.OPS_EMAIL,
    template: 'ops_alert',
    data: {
      title: `Reconciliation (${run.mode.toLowerCase()}): ${mismatches.length} item(s) to look at`,
      summary: `Checked ${run.checked} payment(s).`,
      lines: [...counts].map(([k, n]) => `${k.replace(/_/g, ' ')}: ${n}`).join('\n'),
      link: `${config.ADMIN_APP_URL}/admin/reconciliation`,
    },
    // one alert per mode and run day
    dedupeKey: `reconcile:${run.mode}:${run.date.toISOString().slice(0, 10)}`,
  });
}

/** The scheduled job: every mode we can check. One failing mode doesn't stop the other. */
export async function runReconciliation(now: Date = new Date()): Promise<void> {
  for (const mode of reconcilableModes()) {
    try {
      await reconcile(mode, now);
    } catch (err) {
      logger.error({ err, mode }, '[reconcile] failed');
      throw err;
    }
  }
}

// ---------------------------------------------------------------- daily cleanup

/** Delivered merchant webhooks older than this are deleted (failed ones are kept for 90 days). */
export const KEEP_DELIVERED_DAYS = 30;
export const KEEP_FAILED_DAYS = 90;

/** Job `cleanup.daily` (03:00): old webhook deliveries and used or expired sign-in codes. */
export async function runCleanup(now: Date = new Date()): Promise<{ deliveries: number; otps: number }> {
  const daysAgo = (n: number) => new Date(now.getTime() - n * 24 * 3_600_000);
  const delivered = await db.webhookDelivery.deleteMany({ where: { status: 'delivered', createdAt: { lt: daysAgo(KEEP_DELIVERED_DAYS) } } });
  const failed = await db.webhookDelivery.deleteMany({ where: { status: 'failed', createdAt: { lt: daysAgo(KEEP_FAILED_DAYS) } } });
  const otps = await db.otp.deleteMany({ where: { expiresAt: { lt: daysAgo(1) } } });
  return { deliveries: delivered.count + failed.count, otps: otps.count };
}
```
