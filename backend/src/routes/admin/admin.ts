/*
 * The PennyVault staff console API (/v1/admin). Mounted with the IP allowlist, JSON-only writes
 * and its own CORS (ADMIN_APP_URL). Sign-in needs password AND authenticator code every time.
 *
 *   POST /auth/login  /auth/logout   GET /auth/me
 *   GET  /overview
 *   GET  /merchants  /merchants/:id
 *   POST /merchants/:id/approve|reject|suspend|reactivate   PUT /merchants/:id/fee
 *   GET  /transactions   POST /transactions/:id/resolve
 *   GET  /reconciliation   POST /reconciliation/run
 *   GET  /audit
 *   GET  /flags   PUT /flags/:key
 *
 * People (staff, merchant teams, buyers): people.ts. Health, emails, refunds, settlements: ops.ts.
 */

import { Router } from 'express';
import argon2 from 'argon2';
import { z } from 'zod';
import type { Merchant, Mode, Prisma } from '@prisma/client';
import { db } from '../../db';
import { redis } from '../../redis';
import { createSession, destroySession, getSession } from '../../lib/sessions';
import { rateLimit, resetRateLimit } from '../../lib/ratelimit';
import { randomString } from '../../lib/crypto';
import { totpValid } from '../../lib/totp';
import { AppError, conflict, notFound, unauthorized } from '../../lib/errors';
import { audit } from '../../lib/audit';
import { clearFlagCache } from '../../lib/flags';
import { emailSchema, minorUnits, modeParam } from '../../lib/validate';
import { adminCan, adminCtx, adminPermissions, requireAdmin } from '../../middleware/admin';
import { merchantChecklist } from '../../services/views';
import { approveMerchant, reactivateMerchant, rejectMerchant, setMerchantFee, suspendMerchant } from '../../services/review';
import { reconcile } from '../../services/reconciliation';
import { missingForReview } from '../../services/review-rules';
import { adminPeopleRouter, adminSetupRouter } from './people';
import { adminOpsRouter } from './ops';

export const adminRouter = Router();

const dummyHash = argon2.hash(randomString(32));

// ================================================================ sign-in

adminRouter.post('/auth/login', async (req, res) => {
  const body = z
    .object({ email: emailSchema, password: z.string().min(1, 'Enter your password').max(200), totp: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code') })
    .parse(req.body);
  await rateLimit(`admin-login-ip:${req.ip}`, 20, 15 * 60);
  await rateLimit(`admin-login:${body.email}`, 5, 15 * 60);

  const admin = await db.adminUser.findUnique({ where: { email: body.email } });
  const passwordOk = await argon2.verify(admin?.passwordHash ?? (await dummyHash), body.password);
  // an invited person who hasn't opened their setup link has no password or authenticator yet
  const codeOk = Boolean(admin?.totpSecretEnc && passwordOk && totpValid(body.totp, admin.totpSecretEnc));
  if (!admin || !admin.active || !codeOk) throw unauthorized('Email, password or authenticator code is incorrect.');
  // A code works once: someone who saw it can't sign in with it while it is still valid.
  if ((await redis.set(`admin-totp:${admin.id}:${body.totp}`, '1', 'EX', 120, 'NX')) !== 'OK') {
    throw unauthorized('That code was already used. Wait for the next one.');
  }

  await resetRateLimit(`admin-login:${body.email}`);
  await createSession({ kind: 'admin', adminId: admin.id, twoFactorPassed: true }, res);
  await db.adminUser.update({ where: { id: admin.id }, data: { lastLoginAt: new Date() } });
  await audit({ actorType: 'ADMIN', actorId: admin.id, action: 'admin.login', ip: req.ip });
  res.json({ admin: adminView(admin) });
});

adminRouter.post('/auth/logout', async (req, res) => {
  const session = await getSession(req, 'admin');
  if (session) await destroySession(session.token, 'admin', res);
  res.json({ ok: true });
});

// A new staff member's setup link (public: they have no password yet).
adminRouter.use(adminSetupRouter);

// Everything below needs a signed-in admin.
adminRouter.use(requireAdmin);
adminRouter.use(adminPeopleRouter);
adminRouter.use(adminOpsRouter);

const adminView = (a: { id: string; email: string; name: string; role: Parameters<typeof adminPermissions>[0] }) => ({
  id: a.id,
  email: a.email,
  name: a.name,
  role: a.role,
  permissions: adminPermissions(a.role),
});

adminRouter.get('/auth/me', (req, res) => {
  res.json({ admin: adminView(adminCtx(req)) });
});

// ================================================================ overview

const sum = (v: bigint | null | undefined) => v ?? 0n;

adminRouter.get('/overview', adminCan('read'), async (_req, res) => {
  const since30 = new Date(Date.now() - 30 * 24 * 3_600_000);
  const week = new Date(Date.now() - 7 * 24 * 3_600_000);
  const [byStatus, live, volume, volume30, review, failedHooks, failedEmails, runs, feesOwed] = await Promise.all([
    db.merchant.groupBy({ by: ['status'], _count: { _all: true } }),
    db.merchant.count({ where: { liveEnabled: true } }),
    // through Paystack only; payments stores recorded by hand are on the Settlements page
    db.transaction.aggregate({ where: { mode: 'LIVE', manual: false, status: { in: ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'] } }, _sum: { amountKobo: true, pvFeeKobo: true, paystackFeeKobo: true } }),
    db.transaction.aggregate({ where: { mode: 'LIVE', manual: false, status: { in: ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'] }, paidAt: { gte: since30 } }, _sum: { amountKobo: true, pvFeeKobo: true } }),
    db.transaction.groupBy({ by: ['mode'], where: { needsReview: true }, _count: { _all: true } }),
    db.webhookDelivery.count({ where: { status: 'failed', createdAt: { gte: week } } }),
    db.notification.count({ where: { status: 'failed', createdAt: { gte: week } } }),
    db.reconciliationRun.findMany({ orderBy: { createdAt: 'desc' }, take: 2 }),
    db.transaction.aggregate({ where: { mode: 'LIVE', manual: true, status: 'SUCCESS', feeCollectedAt: null }, _sum: { pvFeeKobo: true }, _count: { _all: true } }),
  ]);
  const statuses = Object.fromEntries(byStatus.map((s) => [s.status, s._count._all]));
  res.json({
    merchants: { total: byStatus.reduce((n, s) => n + s._count._all, 0), live, byStatus: statuses, waitingForReview: statuses.PENDING_REVIEW ?? 0 },
    live: {
      volumeKobo: sum(volume._sum.amountKobo),
      pvRevenueKobo: sum(volume._sum.pvFeeKobo),
      paystackFeesKobo: sum(volume._sum.paystackFeeKobo),
      volume30dKobo: sum(volume30._sum.amountKobo),
      pvRevenue30dKobo: sum(volume30._sum.pvFeeKobo),
    },
    paymentsNeedingReview: Object.fromEntries(review.map((r) => [r.mode.toLowerCase(), r._count._all])),
    lastWeek: { failedWebhookDeliveries: failedHooks, failedEmails },
    offlineFeesOwed: { kobo: sum(feesOwed._sum.pvFeeKobo), payments: feesOwed._count._all },
    reconciliation: runs.map(runView),
  });
});

// ================================================================ merchants

const STATUS = z.enum(['ONBOARDING', 'PENDING_REVIEW', 'ACTIVE', 'SUSPENDED', 'REJECTED']);

const merchantRow = (m: Merchant) => ({
  id: m.id,
  businessName: m.businessName,
  email: m.email,
  industry: m.industry,
  country: m.country,
  currency: m.currency,
  status: m.status,
  liveEnabled: m.liveEnabled,
  enabledProducts: m.enabledProducts,
  pvFeeBps: m.pvFeeBps,
  submittedAt: m.submittedAt,
  approvedAt: m.approvedAt,
  createdAt: m.createdAt,
});

adminRouter.get('/merchants', adminCan('read'), async (req, res) => {
  const q = z
    .object({ status: STATUS.optional(), q: z.string().trim().max(100).optional(), page: z.coerce.number().int().min(1).max(1000).default(1) })
    .parse(req.query);
  const where: Prisma.MerchantWhereInput = {
    ...(q.status ? { status: q.status } : {}),
    ...(q.q ? { OR: [{ businessName: { contains: q.q, mode: 'insensitive' } }, { email: { contains: q.q, mode: 'insensitive' } }, { id: q.q }] } : {}),
  };
  const take = 50;
  const [rows, total] = await Promise.all([
    // the review queue first: oldest submission first, then newest sign-ups
    db.merchant.findMany({ where, orderBy: [{ submittedAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'desc' }], take, skip: (q.page - 1) * take }),
    db.merchant.count({ where }),
  ]);
  res.json({ merchants: rows.map(merchantRow), total, page: q.page, pages: Math.max(1, Math.ceil(total / take)) });
});

async function merchantDetail(m: Merchant) {
  const [checklist, users, plans, volume, recent] = await Promise.all([
    merchantChecklist(m),
    db.merchantUser.findMany({ where: { merchantId: m.id }, orderBy: { createdAt: 'asc' } }),
    db.plan.groupBy({ by: ['mode', 'status'], where: { merchantId: m.id }, _count: { _all: true } }),
    db.transaction.groupBy({ by: ['mode'], where: { merchantId: m.id, status: 'SUCCESS' }, _sum: { amountKobo: true, pvFeeKobo: true } }),
    db.auditLog.findMany({ where: { merchantId: m.id }, orderBy: { createdAt: 'desc' }, take: 20 }),
  ]);
  const rules = await db.planRules.findUnique({ where: { merchantId: m.id } });
  return {
    ...merchantRow(m),
    phone: m.phone,
    rcNumber: m.rcNumber,
    supportEmail: m.supportEmail,
    reviewNote: m.reviewNote,
    pvFeeCapKobo: m.pvFeeCapKobo,
    allowedDomains: m.allowedDomains,
    bank: m.settlementAccountNo
      ? { bankName: m.settlementBankName, bankCode: m.settlementBankCode, accountName: m.settlementAccountName, accountNumberLast4: m.settlementAccountNo.slice(-4) }
      : null,
    subaccounts: { test: m.paystackSubaccountTest, live: m.paystackSubaccountLive },
    checklist: { ...checklist, missing: missingForReview(checklist) },
    rules: rules
      ? {
          allowedTenures: rules.allowedTenures,
          markupBpsByTenure: rules.markupBpsByTenure,
          minFirstPaymentBps: rules.minFirstPaymentBps,
          releasePolicy: rules.releasePolicy,
          priceSource: rules.priceSource,
          graceDays: rules.graceDays,
          lateFeeKobo: rules.lateFeeKobo,
          termsText: rules.termsText,
        }
      : null,
    users: users.map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, active: u.active, emailVerified: u.emailVerified, twoFactor: Boolean(u.totpSecretEnc), lastLoginAt: u.lastLoginAt })),
    plans: plans.map((p) => ({ mode: p.mode.toLowerCase(), status: p.status, count: p._count._all })),
    paid: volume.map((v) => ({ mode: v.mode.toLowerCase(), amountKobo: sum(v._sum.amountKobo), pvFeeKobo: sum(v._sum.pvFeeKobo) })),
    activity: recent.map(auditView),
  };
}

async function findMerchant(id: string) {
  const m = await db.merchant.findUnique({ where: { id } });
  if (!m) throw notFound('Merchant');
  return m;
}

adminRouter.get('/merchants/:id', adminCan('read'), async (req, res) => {
  res.json(await merchantDetail(await findMerchant(String(req.params.id))));
});

const feeBps = z.coerce.number().int().min(0, 'Fee can\'t be negative').max(1000, 'Fee can be at most 10% (1000 basis points)');
const reason = z.string().trim().min(5, 'Say what the business needs to know (at least 5 characters)').max(2000);

adminRouter.post('/merchants/:id/approve', adminCan('review'), async (req, res) => {
  const body = z.object({ pvFeeBps: feeBps.optional(), note: z.string().trim().max(2000).optional() }).parse(req.body);
  const admin = adminCtx(req);
  // Approving with a different fee needs fee permission too.
  if (body.pvFeeBps !== undefined && !adminPermissions(admin.role).includes('fee')) {
    const m = await findMerchant(String(req.params.id));
    if (m.pvFeeBps !== body.pvFeeBps) throw new AppError(403, 'forbidden', 'Only finance can change the fee. Approve without changing it.');
  }
  const m = await approveMerchant(String(req.params.id), { admin, ip: req.ip, ...body });
  res.json(await merchantDetail(m));
});

adminRouter.post('/merchants/:id/reject', adminCan('review'), async (req, res) => {
  const body = z.object({ reason }).parse(req.body);
  const m = await rejectMerchant(String(req.params.id), { admin: adminCtx(req), ip: req.ip, reason: body.reason });
  res.json(await merchantDetail(m));
});

adminRouter.post('/merchants/:id/suspend', adminCan('review'), async (req, res) => {
  const body = z.object({ reason }).parse(req.body);
  const m = await suspendMerchant(String(req.params.id), { admin: adminCtx(req), ip: req.ip, reason: body.reason });
  res.json(await merchantDetail(m));
});

adminRouter.post('/merchants/:id/reactivate', adminCan('review'), async (req, res) => {
  const m = await reactivateMerchant(String(req.params.id), { admin: adminCtx(req), ip: req.ip });
  res.json(await merchantDetail(m));
});

adminRouter.put('/merchants/:id/fee', adminCan('fee'), async (req, res) => {
  const body = z.object({ pvFeeBps: feeBps, pvFeeCapKobo: minorUnits.nullable().default(null) }).parse(req.body);
  const m = await setMerchantFee(String(req.params.id), { admin: adminCtx(req), ip: req.ip, ...body });
  res.json(await merchantDetail(m));
});

// ================================================================ payments

adminRouter.get('/transactions', adminCan('read'), async (req, res) => {
  const q = z
    .object({
      mode: modeParam.optional(),
      review: z.enum(['true', 'false']).optional(),
      status: z.enum(['PENDING', 'SUCCESS', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED']).optional(),
      merchantId: z.string().max(40).optional(),
      q: z.string().trim().max(100).optional(),
      page: z.coerce.number().int().min(1).max(1000).default(1),
    })
    .parse(req.query);
  const where: Prisma.TransactionWhereInput = {
    ...(q.mode ? { mode: q.mode } : {}),
    ...(q.review ? { needsReview: q.review === 'true' } : {}),
    ...(q.status ? { status: q.status } : {}),
    ...(q.merchantId ? { merchantId: q.merchantId } : {}),
    ...(q.q ? { OR: [{ paystackRef: { contains: q.q } }, { id: q.q }, { planId: q.q }] } : {}),
  };
  const take = 50;
  const [rows, total] = await Promise.all([
    db.transaction.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take,
      skip: (q.page - 1) * take,
      include: { merchant: { select: { businessName: true, currency: true } }, customer: { select: { email: true, firstName: true, lastName: true } } },
    }),
    db.transaction.count({ where }),
  ]);
  res.json({
    transactions: rows.map((t) => ({
      id: t.id,
      mode: t.mode.toLowerCase(),
      kind: t.kind,
      status: t.status,
      reference: t.paystackRef,
      amountKobo: t.amountKobo,
      paystackFeeKobo: t.paystackFeeKobo,
      pvFeeKobo: t.pvFeeKobo,
      merchantNetKobo: t.merchantNetKobo,
      refundedKobo: t.refundedKobo,
      currency: t.merchant.currency,
      merchantId: t.merchantId,
      merchant: t.merchant.businessName,
      customer: { name: `${t.customer.firstName} ${t.customer.lastName}`.trim(), email: t.customer.email },
      planId: t.planId,
      offline: t.manual,
      needsReview: t.needsReview,
      reviewNote: t.reviewNote,
      failureReason: t.failureReason,
      paidAt: t.paidAt,
      createdAt: t.createdAt,
    })),
    total,
    page: q.page,
    pages: Math.max(1, Math.ceil(total / take)),
  });
});

/**
 * Close a payment that was waiting for a person, after sorting it out (a refund in the Paystack
 * dashboard, a word with the store...). The note says what was done; it is kept on the payment.
 */
adminRouter.post('/transactions/:id/resolve', adminCan('payments'), async (req, res) => {
  const { note } = z.object({ note: z.string().trim().min(5, 'Say what was done (at least 5 characters)').max(2000) }).parse(req.body);
  const admin = adminCtx(req);
  const t = await db.transaction.findUnique({ where: { id: String(req.params.id) } });
  if (!t) throw notFound('Payment');
  if (!t.needsReview) throw conflict('not_in_review', 'This payment is not waiting for review.');
  const reviewNote = `${t.reviewNote ?? ''}\nResolved by ${admin.name} on ${new Date().toISOString().slice(0, 10)}: ${note}`.trim();
  await db.transaction.update({ where: { id: t.id }, data: { needsReview: false, reviewNote } });
  await audit({ actorType: 'ADMIN', actorId: admin.id, merchantId: t.merchantId, action: 'transaction.review_resolved', targetType: 'Transaction', targetId: t.id, after: { note }, ip: req.ip });
  res.json({ ok: true, reviewNote });
});

// ================================================================ reconciliation

const runView = (r: { id: string; mode: Mode; date: Date; checked: number; mismatches: unknown; createdAt: Date }) => ({
  id: r.id,
  mode: r.mode.toLowerCase(),
  date: r.date.toISOString().slice(0, 10),
  checked: r.checked,
  mismatches: r.mismatches,
  ranAt: r.createdAt,
});

adminRouter.get('/reconciliation', adminCan('read'), async (req, res) => {
  const q = z.object({ mode: modeParam.optional() }).parse(req.query);
  const runs = await db.reconciliationRun.findMany({ where: q.mode ? { mode: q.mode } : {}, orderBy: [{ date: 'desc' }, { mode: 'asc' }], take: 60 });
  res.json(runs.map(runView));
});

adminRouter.post('/reconciliation/run', adminCan('payments'), async (req, res) => {
  const { mode } = z.object({ mode: modeParam }).parse(req.body);
  const admin = adminCtx(req);
  await rateLimit(`admin-reconcile:${mode}`, 6, 3600);
  const run = await reconcile(mode);
  await audit({ actorType: 'ADMIN', actorId: admin.id, action: 'reconciliation.run', after: { mode, checked: run.checked }, ip: req.ip });
  res.json(runView(run));
});

// ================================================================ audit log

const auditView = (a: { id: string; actorType: string; actorId: string | null; merchantId: string | null; action: string; targetType: string | null; targetId: string | null; before: unknown; after: unknown; ip: string | null; createdAt: Date }) => ({
  id: a.id,
  actorType: a.actorType,
  actorId: a.actorId,
  merchantId: a.merchantId,
  action: a.action,
  targetType: a.targetType,
  targetId: a.targetId,
  before: a.before,
  after: a.after,
  ip: a.ip,
  createdAt: a.createdAt,
});

adminRouter.get('/audit', adminCan('read'), async (req, res) => {
  const q = z
    .object({
      merchantId: z.string().max(40).optional(),
      action: z.string().trim().max(60).optional(),
      actorType: z.enum(['SYSTEM', 'ADMIN', 'MERCHANT_USER', 'CUSTOMER', 'API_KEY']).optional(),
      before: z.string().datetime().optional(), // older than this (next page)
    })
    .parse(req.query);
  const rows = await db.auditLog.findMany({
    where: {
      ...(q.merchantId ? { merchantId: q.merchantId } : {}),
      ...(q.action ? { action: { startsWith: q.action } } : {}),
      ...(q.actorType ? { actorType: q.actorType } : {}),
      ...(q.before ? { createdAt: { lt: new Date(q.before) } } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  // names for the people in this page
  const adminIds = [...new Set(rows.filter((r) => r.actorType === 'ADMIN' && r.actorId).map((r) => r.actorId!))];
  const userIds = [...new Set(rows.filter((r) => r.actorType === 'MERCHANT_USER' && r.actorId).map((r) => r.actorId!))];
  const merchantIds = [...new Set(rows.filter((r) => r.merchantId).map((r) => r.merchantId!))];
  const [admins, users, merchants] = await Promise.all([
    db.adminUser.findMany({ where: { id: { in: adminIds } }, select: { id: true, name: true } }),
    db.merchantUser.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }),
    db.merchant.findMany({ where: { id: { in: merchantIds } }, select: { id: true, businessName: true } }),
  ]);
  const names = new Map<string, string>([...admins, ...users].map((p) => [p.id, p.name]));
  const stores = new Map(merchants.map((m) => [m.id, m.businessName]));
  res.json({
    entries: rows.map((r) => ({ ...auditView(r), actorName: r.actorId ? (names.get(r.actorId) ?? null) : null, merchant: r.merchantId ? (stores.get(r.merchantId) ?? null) : null })),
    next: rows.length === 50 ? rows[rows.length - 1].createdAt.toISOString() : null,
  });
});

// ================================================================ feature flags

adminRouter.get('/flags', adminCan('read'), async (_req, res) => {
  res.json(await db.featureFlag.findMany({ orderBy: { key: 'asc' } }));
});

adminRouter.put('/flags/:key', adminCan('flags'), async (req, res) => {
  const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
  const admin = adminCtx(req);
  const before = await db.featureFlag.findUnique({ where: { key: String(req.params.key) } });
  if (!before) throw notFound('Flag');
  const row = await db.featureFlag.update({ where: { key: before.key }, data: { enabled } });
  clearFlagCache();
  await audit({ actorType: 'ADMIN', actorId: admin.id, action: 'flag.update', targetType: 'FeatureFlag', targetId: row.key, before: { enabled: before.enabled }, after: { enabled }, ip: req.ip });
  res.json(row);
});
