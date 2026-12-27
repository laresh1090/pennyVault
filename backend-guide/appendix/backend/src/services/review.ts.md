# backend/src/services/review.ts

Copy this file to `project/backend/src/services/review.ts`. 166 lines. Generated from the real code: do not edit here.

```ts
/*
 * Going live: a business submits itself for review, PennyVault staff approve (live mode on,
 * live Paystack subaccount created), reject (with what to fix), suspend or reactivate it, and
 * set its fee. Status moves follow review-rules.ts. Every change is audited and emailed.
 */

import type { AdminUser, Merchant, MerchantStatus, MerchantUser } from '@prisma/client';
import { db } from '../db';
import { config } from '../config';
import { audit } from '../lib/audit';
import { badRequest, conflict, notFound } from '../lib/errors';
import { destroyAllSessionsFor } from '../lib/sessions';
import { merchantChecklist } from './views';
import { notify } from './notifications';
import { upsertSubaccount } from './subaccounts';
import { missingForReview, nextMerchantStatus, reviewRefusal, type ReviewAction } from './review-rules';
import type { Template, TemplateData } from './templates';

const dashboardLink = () => `${config.MERCHANT_APP_URL}/dashboard`;
const pct = (bps: number) => `${(bps / 100).toLocaleString('en', { maximumFractionDigits: 2 })}%`;

/** Move a merchant to its next status, or refuse with a clear message. */
function next(m: Merchant, action: ReviewAction): MerchantStatus {
  const to = nextMerchantStatus(m.status, action, { approvedBefore: Boolean(m.approvedAt) });
  if (!to) throw conflict('wrong_status', reviewRefusal(m.status, action));
  return to;
}

/** Email the business's owners (and admins) about its account. */
async function tellOwners(m: Merchant, template: Template, data: TemplateData, key: string) {
  const people = await db.merchantUser.findMany({ where: { merchantId: m.id, active: true, role: { in: ['OWNER', 'ADMIN'] } } });
  for (const p of people) {
    await notify({ mode: 'LIVE', channel: 'EMAIL', to: p.email, template, data: { ...data, name: p.name.split(' ')[0], store: m.businessName }, dedupeKey: `${key}:${p.id}` });
  }
}

// ---------------------------------------------------------------- the business asks

export async function submitForReview(m: Merchant, user: MerchantUser, ip?: string): Promise<Merchant> {
  const to = next(m, 'submit');
  const missing = missingForReview(await merchantChecklist(m));
  if (missing.length) throw badRequest('not_ready', `Finish these first: ${missing.join('; ')}.`, { missing });

  // updateMany with the old status: two clicks at once submit once
  const moved = await db.merchant.updateMany({ where: { id: m.id, status: m.status }, data: { status: to, submittedAt: new Date(), reviewNote: null } });
  if (!moved.count) throw conflict('wrong_status', 'Your business changed while you were submitting. Reload the page.');
  const updated = await db.merchant.findUniqueOrThrow({ where: { id: m.id } });

  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: m.id, action: 'merchant.review.submit', before: { status: m.status }, after: { status: to }, ip });
  await notify({
    mode: 'LIVE',
    channel: 'EMAIL',
    to: config.OPS_EMAIL,
    template: 'ops_review_request',
    data: {
      store: m.businessName,
      email: m.email,
      industry: m.industry ?? 'not given',
      domains: m.allowedDomains.join(', ') || 'none',
      link: `${config.ADMIN_APP_URL}/admin/merchants/${m.id}`,
    },
    dedupeKey: `review-request:${m.id}:${updated.submittedAt!.getTime()}`,
  });
  return updated;
}

// ---------------------------------------------------------------- staff decide

async function load(merchantId: string): Promise<Merchant> {
  const m = await db.merchant.findUnique({ where: { id: merchantId } });
  if (!m) throw notFound('Merchant');
  return m;
}

export interface Decision {
  admin: AdminUser;
  ip?: string;
}

export async function approveMerchant(merchantId: string, d: Decision & { pvFeeBps?: number; note?: string }): Promise<Merchant> {
  let m = await load(merchantId);
  const to = next(m, 'approve');
  if (d.pvFeeBps !== undefined && d.pvFeeBps !== m.pvFeeBps) m = await db.merchant.update({ where: { id: m.id }, data: { pvFeeBps: d.pvFeeBps } });

  // The live subaccount first: if Paystack refuses (or no live key is set), nothing changes.
  const subaccount = await upsertSubaccount(m, 'LIVE');

  const moved = await db.merchant.updateMany({
    where: { id: m.id, status: m.status },
    data: { status: to, liveEnabled: true, approvedAt: new Date(), reviewNote: d.note?.trim() || null },
  });
  if (!moved.count) throw conflict('wrong_status', 'This business changed while you were approving it. Reload the page.');
  const updated = await db.merchant.findUniqueOrThrow({ where: { id: m.id } });

  await audit({
    actorType: 'ADMIN',
    actorId: d.admin.id,
    merchantId: m.id,
    action: 'merchant.approve',
    targetType: 'Merchant',
    targetId: m.id,
    before: { status: m.status, liveEnabled: m.liveEnabled },
    after: { status: to, liveEnabled: true, pvFeeBps: updated.pvFeeBps, subaccount },
    ip: d.ip,
  });
  await tellOwners(updated, 'merchant_review_approved', { link: dashboardLink(), fee: `Your PennyVault fee is ${pct(updated.pvFeeBps)} of each payment.` }, `approved:${m.id}:${updated.approvedAt!.getTime()}`);
  return updated;
}

export async function rejectMerchant(merchantId: string, d: Decision & { reason: string }): Promise<Merchant> {
  const m = await load(merchantId);
  const to = next(m, 'reject');
  const reason = d.reason.trim();
  const moved = await db.merchant.updateMany({ where: { id: m.id, status: m.status }, data: { status: to, reviewNote: reason } });
  if (!moved.count) throw conflict('wrong_status', 'This business changed while you were rejecting it. Reload the page.');
  const updated = await db.merchant.findUniqueOrThrow({ where: { id: m.id } });
  await audit({ actorType: 'ADMIN', actorId: d.admin.id, merchantId: m.id, action: 'merchant.reject', targetType: 'Merchant', targetId: m.id, before: { status: m.status }, after: { status: to, reason }, ip: d.ip });
  await tellOwners(updated, 'merchant_review_rejected', { link: dashboardLink(), reason }, `rejected:${m.id}:${Date.now()}`);
  return updated;
}

export async function suspendMerchant(merchantId: string, d: Decision & { reason: string }): Promise<Merchant> {
  const m = await load(merchantId);
  const to = next(m, 'suspend');
  const reason = d.reason.trim();
  const updated = await db.merchant.update({ where: { id: m.id }, data: { status: to, reviewNote: reason } });
  // Sign everyone out now: the dashboard refuses suspended businesses from the next request anyway.
  const users = await db.merchantUser.findMany({ where: { merchantId: m.id }, select: { id: true } });
  for (const u of users) await destroyAllSessionsFor('merchant', u.id);
  await audit({ actorType: 'ADMIN', actorId: d.admin.id, merchantId: m.id, action: 'merchant.suspend', targetType: 'Merchant', targetId: m.id, before: { status: m.status }, after: { status: to, reason }, ip: d.ip });
  await tellOwners(updated, 'merchant_suspended', { reason }, `suspended:${m.id}:${Date.now()}`);
  return updated;
}

export async function reactivateMerchant(merchantId: string, d: Decision): Promise<Merchant> {
  const m = await load(merchantId);
  const to = next(m, 'reactivate');
  const updated = await db.merchant.update({ where: { id: m.id }, data: { status: to, reviewNote: null } });
  await audit({ actorType: 'ADMIN', actorId: d.admin.id, merchantId: m.id, action: 'merchant.reactivate', targetType: 'Merchant', targetId: m.id, before: { status: m.status }, after: { status: to }, ip: d.ip });
  await tellOwners(updated, 'merchant_reactivated', { link: dashboardLink() }, `reactivated:${m.id}:${Date.now()}`);
  return updated;
}

/**
 * Change PennyVault's fee for a business. New payments use it straight away (each payment sends
 * its own transaction_charge); the subaccounts' backup percentage is updated to match.
 */
export async function setMerchantFee(merchantId: string, d: Decision & { pvFeeBps: number; pvFeeCapKobo: bigint | null }): Promise<Merchant> {
  const m = await load(merchantId);
  const updated = await db.merchant.update({ where: { id: m.id }, data: { pvFeeBps: d.pvFeeBps, pvFeeCapKobo: d.pvFeeCapKobo } });
  if (updated.paystackSubaccountTest) await upsertSubaccount(updated, 'TEST');
  if (updated.paystackSubaccountLive) await upsertSubaccount(updated, 'LIVE');
  await audit({
    actorType: 'ADMIN',
    actorId: d.admin.id,
    merchantId: m.id,
    action: 'merchant.fee',
    targetType: 'Merchant',
    targetId: m.id,
    before: { pvFeeBps: m.pvFeeBps, pvFeeCapKobo: m.pvFeeCapKobo },
    after: { pvFeeBps: updated.pvFeeBps, pvFeeCapKobo: updated.pvFeeCapKobo },
    ip: d.ip,
  });
  return updated;
}
```
