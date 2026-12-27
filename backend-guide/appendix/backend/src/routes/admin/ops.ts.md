# backend/src/routes/admin/ops.ts

Copy this file to `project/backend/src/routes/admin/ops.ts`. 365 lines. Generated from the real code: do not edit here.

```ts
/*
 * Running the platform from the staff console: system health (failed background jobs, Paystack
 * events we could not process, emails), refunds, and settlements.
 *
 *   GET  /health                               queue counts, failed jobs, failed Paystack events, email and webhook numbers
 *   POST /health/jobs/:queue/:id/retry         DELETE /health/jobs/:queue/:id
 *   POST /health/paystack-events/:id/retry
 *   GET  /emails?status=&q=&template=&mode=&page=   GET /emails/:id   POST /emails/:id/resend
 *   POST /transactions/:id/refund { amountKobo, reason, closeReview }
 *   GET  /settlements?mode=&from=&to=          per store: card payments, Paystack payouts, offline fees owed
 *   GET  /settlements/:merchantId?mode=&from=&to=   by day, the store's Paystack payouts, offline payments
 *   POST /settlements/:merchantId/fees-collected { mode, transactionIds?, note }
 */

import { Router } from 'express';
import { z } from 'zod';
import type { Mode, Prisma } from '@prisma/client';
import { db, toJson } from '../../db';
import { audit } from '../../lib/audit';
import { conflict, notFound, badRequest } from '../../lib/errors';
import { formatDay, parseDay, today, addDays } from '../../lib/dates';
import { minorUnits, modeParam } from '../../lib/validate';
import { paystack, paystackAccounts, type PaystackTarget, type Settlement } from '../../lib/paystack';
import { adminCan, adminCtx } from '../../middleware/admin';
import { enqueue, failedJobs, queueCounts, queueEnabled, removeFailedJob, retryFailedJob } from '../../jobs/queue';
import { render, renderSms, type Template, type TemplateData } from '../../services/templates';
import { refundPayment } from '../../services/plan-actions';
import { byDay, MAX_RANGE_DAYS, settlementRows, settlementTotals } from '../../services/admin-rules';
import { feeCollectedLedger, offlineMethodOf } from '../../services/offline-rules';
import { PAID_STATUSES } from '../../services/merchant-data';
import { lastHeartbeat, WORKER_STALE_MS } from '../../lib/heartbeat';

export const adminOpsRouter = Router();
const r = adminOpsRouter;

const TAKE = 50;
const page = z.coerce.number().int().min(1).max(1000).default(1);
const pages = (total: number) => Math.max(1, Math.ceil(total / TAKE));

// ================================================================ system health

r.get('/health', adminCan('read'), async (_req, res) => {
  const week = new Date(Date.now() - 7 * 24 * 3_600_000);
  const [counts, jobs, events, emails, hooks] = await Promise.all([
    queueCounts(),
    failedJobs(50),
    db.webhookEventIn.findMany({ where: { processedAt: null, error: { not: null } }, orderBy: { receivedAt: 'desc' }, take: 50 }),
    db.notification.groupBy({ by: ['status'], where: { createdAt: { gte: week } }, _count: { _all: true } }),
    db.webhookDelivery.groupBy({ by: ['status'], where: { createdAt: { gte: week } }, _count: { _all: true } }),
  ]);
  const tally = (rows: { status: string; _count: { _all: number } }[]) => Object.fromEntries(rows.map((x) => [x.status, x._count._all]));
  const beat = queueEnabled() ? await lastHeartbeat().catch(() => null) : null;
  const beatAge = beat ? Date.now() - new Date(beat.at).getTime() : null;
  res.json({
    queue: queueEnabled() ? 'redis' : 'inline',
    // the background worker's last heartbeat (lib/heartbeat.ts); null without Redis (jobs run in the API)
    worker: queueEnabled() ? { ok: beatAge !== null && beatAge < WORKER_STALE_MS, lastSeen: beat?.at ?? null, host: beat?.host ?? null } : null,
    queues: counts,
    failedJobs: jobs,
    paystackEvents: events.map((e) => ({ id: e.id, mode: e.mode.toLowerCase(), event: e.event, error: e.error, receivedAt: e.receivedAt })),
    lastWeek: { emails: tally(emails), webhooks: tally(hooks) },
  });
});

r.post('/health/jobs/:queue/:id/retry', adminCan('ops'), async (req, res) => {
  const me = adminCtx(req);
  const [queue, id] = [String(req.params.queue), String(req.params.id)];
  if (!(await retryFailedJob(queue, id))) throw notFound('Failed job');
  await audit({ actorType: 'ADMIN', actorId: me.id, action: 'job.retried', targetType: 'Job', targetId: `${queue}/${id}`, ip: req.ip });
  res.json({ ok: true });
});

r.delete('/health/jobs/:queue/:id', adminCan('ops'), async (req, res) => {
  const me = adminCtx(req);
  const [queue, id] = [String(req.params.queue), String(req.params.id)];
  if (!(await removeFailedJob(queue, id))) throw notFound('Failed job');
  await audit({ actorType: 'ADMIN', actorId: me.id, action: 'job.removed', targetType: 'Job', targetId: `${queue}/${id}`, ip: req.ip });
  res.json({ ok: true });
});

/** A Paystack event we could not process (it is stored): process it again. Safe: processing is idempotent. */
r.post('/health/paystack-events/:id/retry', adminCan('ops'), async (req, res) => {
  const me = adminCtx(req);
  const e = await db.webhookEventIn.findUnique({ where: { id: String(req.params.id) } });
  if (!e) throw notFound('Paystack event');
  if (e.processedAt) throw conflict('already_processed', 'This event was already processed.');
  await enqueue('paystack.event', { eventId: e.id }, `paystack-event-${e.id}-r${Date.now()}`);
  await audit({ actorType: 'ADMIN', actorId: me.id, action: 'paystack_event.retried', targetType: 'WebhookEventIn', targetId: e.id, ip: req.ip });
  const after = await db.webhookEventIn.findUniqueOrThrow({ where: { id: e.id } });
  res.json({ processed: Boolean(after.processedAt), error: after.error });
});

// ================================================================ emails

r.get('/emails', adminCan('read'), async (req, res) => {
  const q = z
    .object({
      status: z.enum(['queued', 'sent', 'failed']).optional(),
      q: z.string().trim().max(100).optional(),
      template: z.string().trim().max(60).optional(),
      mode: modeParam.optional(),
      page,
    })
    .parse(req.query);
  const where: Prisma.NotificationWhereInput = {
    ...(q.status ? { status: q.status } : {}),
    ...(q.mode ? { mode: q.mode } : {}),
    ...(q.template ? { template: { startsWith: q.template } } : {}),
    ...(q.q ? { OR: [{ to: { contains: q.q, mode: 'insensitive' } }, { planId: q.q }, { id: q.q }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.notification.findMany({ where, orderBy: { createdAt: 'desc' }, take: TAKE, skip: (q.page - 1) * TAKE }),
    db.notification.count({ where }),
  ]);
  res.json({
    emails: rows.map((n) => ({ id: n.id, mode: n.mode.toLowerCase(), channel: n.channel, template: n.template, to: n.to, status: n.status, error: n.error, planId: n.planId, sentAt: n.sentAt, createdAt: n.createdAt, canResend: canResend(n) })),
    total,
    page: q.page,
    pages: pages(total),
  });
});

r.get('/emails/:id', adminCan('read'), async (req, res) => {
  const n = await db.notification.findUnique({ where: { id: String(req.params.id) } });
  if (!n) throw notFound('Email');
  let subject = '';
  let text = '';
  try {
    if (n.channel === 'SMS') {
      subject = 'Text message (SMS)';
      text = renderSms(n.template as Template, n.data as TemplateData) ?? '';
    } else {
      const m = render(n.template as Template, n.data as TemplateData);
      subject = m.subject;
      text = m.text;
    }
    // sign-in and pay links in buyer messages stay out of the console: anyone holding one could use it
    text = text.replace(/https?:\/\/\S*(token|code)=\S+/gi, '[link hidden]').replace(/https?:\/\/\S*\/(?:m|pay)\/[A-Za-z0-9.]+\S*/g, '[link hidden]');
  } catch {
    text = 'This email can no longer be shown (its template changed).';
  }
  res.json({ id: n.id, mode: n.mode.toLowerCase(), channel: n.channel, template: n.template, to: n.to, status: n.status, error: n.error, providerId: n.providerId, sentAt: n.sentAt, createdAt: n.createdAt, subject, text });
});

/** A failed email, or one stuck in the queue for over 10 minutes, can be sent again. A sent email never is. */
const canResend = (n: { status: string; createdAt: Date }) => n.status === 'failed' || (n.status === 'queued' && n.createdAt < new Date(Date.now() - 10 * 60_000));

r.post('/emails/:id/resend', adminCan('ops'), async (req, res) => {
  const me = adminCtx(req);
  const n = await db.notification.findUnique({ where: { id: String(req.params.id) } });
  if (!n) throw notFound('Email');
  if (!canResend(n)) throw conflict('not_failed', n.status === 'sent' ? 'This email was already sent.' : 'This email is still in the queue.');
  await db.notification.update({ where: { id: n.id }, data: { status: 'queued', error: null } });
  await enqueue('notify.send', { notificationId: n.id }, `notify-${n.id}-r${Date.now()}`);
  await audit({ actorType: 'ADMIN', actorId: me.id, action: 'email.resent', targetType: 'Notification', targetId: n.id, ip: req.ip });
  const after = await db.notification.findUniqueOrThrow({ where: { id: n.id } });
  res.json({ status: after.status, error: after.error });
});

// ================================================================ refunds

r.post('/transactions/:id/refund', adminCan('payments'), async (req, res) => {
  const body = z
    .object({ amountKobo: minorUnits, reason: z.string().trim().min(5, 'Say why (at least 5 characters)').max(300), closeReview: z.boolean().default(false) })
    .parse(req.body);
  const me = adminCtx(req);
  res.json(await refundPayment(String(req.params.id), body, { id: me.id, name: me.name, ip: req.ip }));
});

// ================================================================ settlements

const rangeQuery = z.object({
  mode: modeParam.default('live'),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

/** [from, to) as times, from Lagos days. Default: the last 30 days. */
function range(q: z.infer<typeof rangeQuery>) {
  let to: Date;
  let from: Date;
  try {
    to = q.to ? parseDay(q.to) : today();
    from = q.from ? parseDay(q.from) : addDays(to, -29);
  } catch {
    throw badRequest('bad_date', 'Enter real dates.');
  }
  if (from > to) throw badRequest('bad_range', 'The start date is after the end date.');
  if ((to.getTime() - from.getTime()) / 86_400_000 > MAX_RANGE_DAYS) throw badRequest('range_too_long', `Pick at most ${MAX_RANGE_DAYS} days.`);
  // days are Lagos days (UTC+1): a day starts at 23:00 UTC the evening before
  const start = new Date(from.getTime() - 3_600_000);
  const end = new Date(addDays(to, 1).getTime() - 3_600_000);
  return { from: formatDay(from), to: formatDay(to), start, end };
}

const paidIn = (mode: Mode, start: Date, end: Date): Prisma.TransactionWhereInput => ({ mode, status: { in: PAID_STATUSES }, paidAt: { gte: start, lt: end } });

/** Every Paystack payout between start and end (pages of 100, at most 20 pages). */
/**
 * Payouts Paystack made between start and end. With a store (subaccount + its currency), only
 * that store's, from the Paystack account of its currency; without, every account's.
 */
async function payouts(mode: Mode, start: Date, end: Date, store?: { subaccount: string; currency: string }): Promise<{ rows: Settlement[]; error: string | null }> {
  const rows: Settlement[] = [];
  const targets: PaystackTarget[] = store ? [{ mode, currency: store.currency }] : paystackAccounts(mode).map((a) => a.target);
  const errors: string[] = [];
  for (const target of targets) {
    try {
      for (let p = 1; p <= 20; p++) {
        const res = await paystack.listSettlements(target, { from: start, to: end, page: p, perPage: 100, subaccount: store?.subaccount });
        rows.push(...res.rows);
        if (p >= res.pageCount || !res.rows.length) break;
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : 'Paystack could not be reached');
    }
  }
  return { rows, error: errors.length ? errors.join('; ') : null };
}

const payoutView = (s: Settlement, names: Map<string, { id: string; name: string }>) => {
  const code = s.subaccount?.subaccount_code ?? null;
  const m = code ? names.get(code) : undefined;
  return {
    id: String(s.id),
    date: (s.settlement_date ?? s.createdAt ?? '').slice(0, 10) || null,
    subaccount: code,
    merchantId: m?.id ?? null,
    merchant: m?.name ?? null,
    currency: s.currency,
    amountKobo: BigInt(Math.round(s.total_amount ?? 0)),
    processedKobo: s.total_processed != null ? BigInt(Math.round(s.total_processed)) : null,
    status: s.status,
  };
};

const subaccountField = (mode: Mode) => (mode === 'LIVE' ? 'paystackSubaccountLive' : 'paystackSubaccountTest');

r.get('/settlements', adminCan('read'), async (req, res) => {
  const q = rangeQuery.parse(req.query);
  const { from, to, start, end } = range(q);
  const [groups, owed, paid] = await Promise.all([
    db.transaction.groupBy({
      by: ['merchantId', 'manual'],
      where: paidIn(q.mode, start, end),
      _count: { _all: true },
      _sum: { amountKobo: true, paystackFeeKobo: true, pvFeeKobo: true, merchantNetKobo: true, refundedKobo: true },
    }),
    // owed whatever the dates: every offline fee not collected yet
    db.transaction.groupBy({ by: ['merchantId'], where: { mode: q.mode, manual: true, status: 'SUCCESS', feeCollectedAt: null, pvFeeKobo: { gt: 0 } }, _sum: { pvFeeKobo: true }, _count: { _all: true } }),
    payouts(q.mode, start, end),
  ]);
  const rows = settlementRows(
    groups.map((g) => ({
      merchantId: g.merchantId,
      manual: g.manual,
      count: g._count._all,
      amountKobo: g._sum.amountKobo ?? 0n,
      paystackFeeKobo: g._sum.paystackFeeKobo ?? 0n,
      pvFeeKobo: g._sum.pvFeeKobo ?? 0n,
      merchantNetKobo: g._sum.merchantNetKobo ?? 0n,
      refundedKobo: g._sum.refundedKobo ?? 0n,
    })),
  );
  const ids = [...new Set([...rows.map((x) => x.merchantId), ...owed.map((o) => o.merchantId)])];
  const field = subaccountField(q.mode);
  const merchants = await db.merchant.findMany({
    where: { OR: [{ id: { in: ids } }, { [field]: { in: paid.rows.map((s) => s.subaccount?.subaccount_code).filter((c): c is string => Boolean(c)) } }] },
    select: { id: true, businessName: true, currency: true, paystackSubaccountLive: true, paystackSubaccountTest: true },
  });
  const byId = new Map(merchants.map((m) => [m.id, m]));
  const bySub = new Map(merchants.flatMap((m) => (m[field] ? [[m[field]!, { id: m.id, name: m.businessName }] as const] : [])));
  const owedBy = new Map(owed.map((o) => [o.merchantId, { kobo: o._sum.pvFeeKobo ?? 0n, payments: o._count._all }]));
  const currencyOf = (merchantId: string) => byId.get(merchantId)?.currency ?? 'NGN';
  const currenciesOf = (xs: { merchantId: string }[]) => [...new Set(xs.map((x) => currencyOf(x.merchantId)))].sort();
  for (const id of owedBy.keys()) if (!rows.some((x) => x.merchantId === id)) rows.push({ merchantId: id, card: { count: 0, amountKobo: 0n, paystackFeeKobo: 0n, pvFeeKobo: 0n, merchantNetKobo: 0n, refundedKobo: 0n }, offline: { count: 0, amountKobo: 0n, pvFeeKobo: 0n } });
  res.json({
    mode: q.mode.toLowerCase(),
    from,
    to,
    merchants: rows.map((x) => ({ ...x, merchant: byId.get(x.merchantId)?.businessName ?? x.merchantId, currency: byId.get(x.merchantId)?.currency ?? 'NGN', feesOwed: owedBy.get(x.merchantId) ?? { kobo: 0n, payments: 0 } })),
    // amounts in different currencies are never added together: one total per currency
    totals: currenciesOf(rows).map((c) => ({
      currency: c,
      ...settlementTotals(rows.filter((x) => currencyOf(x.merchantId) === c)),
      feesOwedKobo: owed.filter((o) => currencyOf(o.merchantId) === c).reduce((n, o) => n + (o._sum.pvFeeKobo ?? 0n), 0n),
    })),
    payouts: paid.rows.map((s) => payoutView(s, bySub)),
    payoutsError: paid.error,
  });
});

r.get('/settlements/:merchantId', adminCan('read'), async (req, res) => {
  const q = rangeQuery.parse(req.query);
  const { from, to, start, end } = range(q);
  const m = await db.merchant.findUnique({ where: { id: String(req.params.merchantId) } });
  if (!m) throw notFound('Merchant');
  const sub = m[subaccountField(q.mode)];
  const [txns, owed, paid] = await Promise.all([
    db.transaction.findMany({
      where: { ...paidIn(q.mode, start, end), merchantId: m.id },
      select: { paidAt: true, manual: true, amountKobo: true, pvFeeKobo: true, merchantNetKobo: true, paystackFeeKobo: true, refundedKobo: true },
    }),
    db.transaction.findMany({
      where: { mode: q.mode, merchantId: m.id, manual: true, status: 'SUCCESS', feeCollectedAt: null, pvFeeKobo: { gt: 0 } },
      orderBy: { paidAt: 'asc' },
      take: 500,
      include: { plan: { select: { itemName: true } }, installment: { select: { sequence: true } }, customer: { select: { firstName: true, lastName: true } } },
    }),
    sub ? payouts(q.mode, start, end, { subaccount: sub, currency: m.currency }) : Promise.resolve({ rows: [] as Settlement[], error: null }),
  ]);
  const names = new Map(sub ? [[sub, { id: m.id, name: m.businessName }]] : []);
  res.json({
    merchantId: m.id,
    merchant: m.businessName,
    currency: m.currency,
    subaccount: sub,
    mode: q.mode.toLowerCase(),
    from,
    to,
    days: byDay(txns.map((t) => ({ ...t, day: formatDay(today(t.paidAt!)) }))),
    payouts: paid.rows.map((s) => payoutView(s, names)),
    payoutsError: paid.error,
    feesOwed: owed.map((t) => ({
      id: t.id,
      reference: t.paystackRef,
      paidAt: t.paidAt,
      method: offlineMethodOf(t.channel),
      item: t.plan?.itemName ?? null,
      sequence: t.installment?.sequence ?? null,
      buyer: `${t.customer.firstName} ${t.customer.lastName}`.trim(),
      amountKobo: t.amountKobo,
      pvFeeKobo: t.pvFeeKobo,
    })),
  });
});

/** The store paid PennyVault the fees on its offline payments (invoice, transfer...). */
r.post('/settlements/:merchantId/fees-collected', adminCan('fee'), async (req, res) => {
  const body = z
    .object({ mode: modeParam.default('live'), transactionIds: z.array(z.string().max(40)).max(500).optional(), note: z.string().trim().min(3, 'Say how it was paid (at least 3 characters)').max(300) })
    .parse(req.body);
  const me = adminCtx(req);
  const m = await db.merchant.findUnique({ where: { id: String(req.params.merchantId) }, select: { id: true } });
  if (!m) throw notFound('Merchant');
  const now = new Date();
  const done = await db.$transaction(async (tx) => {
    const rows = await tx.transaction.findMany({
      where: { mode: body.mode, merchantId: m.id, manual: true, status: 'SUCCESS', feeCollectedAt: null, pvFeeKobo: { gt: 0 }, ...(body.transactionIds ? { id: { in: body.transactionIds } } : {}) },
      select: { id: true, pvFeeKobo: true, meta: true },
    });
    for (const t of rows) {
      const updated = await tx.transaction.updateMany({
        where: { id: t.id, feeCollectedAt: null },
        data: { feeCollectedAt: now, meta: toJson({ ...((t.meta ?? {}) as object), feeCollected: { by: me.id, note: body.note, at: now.toISOString() } }) },
      });
      if (updated.count) await tx.ledgerEntry.createMany({ data: feeCollectedLedger(t.pvFeeKobo).map((l) => ({ mode: body.mode, transactionId: t.id, ...l })) });
    }
    return { count: rows.length, kobo: rows.reduce((n, t) => n + t.pvFeeKobo, 0n) };
  });
  if (!done.count) throw conflict('nothing_owed', 'There are no unpaid offline fees to mark.');
  await audit({ actorType: 'ADMIN', actorId: me.id, merchantId: m.id, action: 'offline_fees.collected', after: { mode: body.mode, payments: done.count, kobo: done.kobo.toString(), note: body.note }, ip: req.ip });
  res.json({ payments: done.count, kobo: done.kobo });
});
```
