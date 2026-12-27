# backend/test/integration/admin-ops.test.ts

Copy this file to `project/backend/test/integration/admin-ops.test.ts`. 313 lines. Generated from the real code: do not edit here.

```ts
import request from 'supertest';
import { authenticator } from 'otplib';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db';
import { addDays, formatDay, today } from '../../src/lib/dates';
import { app, json, signUpMerchant } from './helpers';
import { clearLimits, PASSWORD, readyMerchant, signInAdmin, testPlan, uniq } from './admin-helpers';

/*
 * Payments a store records by hand, and the staff console's people and money pages: staff
 * invites, merchant team members, buyers, refunds, system health, emails and settlements.
 */

beforeEach(clearLimits);

/** A business with one paid test plan (3 months: payment 1 paid, 2 and 3 to go). */
async function storeWithPlan() {
  const m = await readyMerchant();
  const { reference } = await testPlan(m.secretKey);
  const planId = (await db.transaction.findUniqueOrThrow({ where: { paystackRef: reference } })).planId!;
  return { m, planId, reference };
}

const detail = async (m: Awaited<ReturnType<typeof readyMerchant>>, planId: string) => (await m.agent.get(`/v1/merchant/plans/${planId}`)).body;
const todayText = () => formatDay(today());

// ================================================================ offline payments

describe('payments the store records by hand', () => {
  it('marks the installment paid, keeps the money out of Paystack refunds, and can be undone', async () => {
    const { m, planId } = await storeWithPlan();
    const before = await detail(m, planId);
    const second = before.installments.find((i: { sequence: number }) => i.sequence === 2);

    const rec = await json.post(m.agent, `/v1/merchant/plans/${planId}/payments/offline`, { sequence: 2, method: 'cash', paidOn: todayText(), reference: 'RCPT-77', note: 'Paid at the shop' });
    expect(rec.status).toBe(200);
    expect(rec.body).toMatchObject({ sequence: 2, planStatus: 'ACTIVE', amountKobo: second.chargeKobo });

    const after = await detail(m, planId);
    expect(after.installments.find((i: { sequence: number }) => i.sequence === 2).status).toBe('PAID');
    expect(BigInt(after.plan.amountPaidKobo)).toBe(BigInt(before.plan.amountPaidKobo) + BigInt(second.amountKobo));
    // the card can still be refunded for the first payment only
    expect(after.refundableKobo).toBe(before.refundableKobo);
    const row = after.payments.find((p: { reference: string }) => p.reference === rec.body.reference);
    expect(row.offline).toMatchObject({ method: 'cash', reference: 'RCPT-77', voided: false, canVoid: true });

    const txn = await db.transaction.findUniqueOrThrow({ where: { paystackRef: rec.body.reference }, include: { ledger: true } });
    expect(txn).toMatchObject({ manual: true, status: 'SUCCESS', channel: 'offline:cash', paystackFeeKobo: 0n });
    expect(txn.ledger.reduce((n, l) => n + l.amountKobo, 0n)).toBe(0n);
    expect(txn.ledger.find((l) => l.account === 'PV_FEE_DUE')?.amountKobo).toBe(txn.pvFeeKobo);
    expect(await db.notification.count({ where: { dedupeKey: `receipt-${txn.id}` } })).toBe(1);

    // the same installment twice, a date in the future, a closed reason
    expect((await json.post(m.agent, `/v1/merchant/plans/${planId}/payments/offline`, { sequence: 2, method: 'cash', paidOn: todayText() })).status).toBe(409);
    expect((await json.post(m.agent, `/v1/merchant/plans/${planId}/payments/offline`, { sequence: 3, method: 'pos', paidOn: formatDay(addDays(today(), 1)) })).body.error.code).toBe('bad_date');
    expect((await json.post(m.agent, `/v1/merchant/plans/${planId}/payments/offline`, { sequence: 9, method: 'pos', paidOn: todayText() })).status).toBe(400);

    // undo
    const v = await json.post(m.agent, `/v1/merchant/plans/${planId}/payments/${txn.id}/void`, { reason: 'Wrong plan' });
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ sequence: 2, installmentStatus: 'UPCOMING', planStatus: 'ACTIVE' });
    const undone = await detail(m, planId);
    expect(undone.plan.amountPaidKobo).toBe(before.plan.amountPaidKobo);
    expect(undone.installments.find((i: { sequence: number }) => i.sequence === 2).status).toBe('UPCOMING');
    const ledger = await db.ledgerEntry.findMany({ where: { transactionId: txn.id } });
    expect(ledger).toHaveLength(8);
    expect(ledger.reduce((n, l) => n + l.amountKobo, 0n)).toBe(0n);
    expect((await json.post(m.agent, `/v1/merchant/plans/${planId}/payments/${txn.id}/void`, { reason: 'again' })).status).toBe(409);
  });

  it('the last payment completes the plan, which then can\'t be undone here', async () => {
    const { m, planId } = await storeWithPlan();
    await json.post(m.agent, `/v1/merchant/plans/${planId}/payments/offline`, { sequence: 2, method: 'bank_transfer', paidOn: todayText() });
    const last = await json.post(m.agent, `/v1/merchant/plans/${planId}/payments/offline`, { sequence: 3, method: 'pos', paidOn: todayText() });
    expect(last.body.planStatus).toBe('COMPLETED');
    const txn = await db.transaction.findUniqueOrThrow({ where: { paystackRef: last.body.reference } });
    const v = await json.post(m.agent, `/v1/merchant/plans/${planId}/payments/${txn.id}/void`, { reason: 'Mistake' });
    expect(v.status).toBe(409);
    expect(v.body.error.code).toBe('plan_finished');
  });

  it('only owners, admins and finance can record', async () => {
    const { m, planId } = await storeWithPlan();
    const user = await db.merchantUser.findFirstOrThrow({ where: { merchantId: m.merchantId } });
    await db.merchantUser.update({ where: { id: user.id }, data: { role: 'SUPPORT' } });
    expect((await json.post(m.agent, `/v1/merchant/plans/${planId}/payments/offline`, { sequence: 2, method: 'cash', paidOn: todayText() })).status).toBe(403);
    await db.merchantUser.update({ where: { id: user.id }, data: { role: 'OWNER' } });
  });
});

// ================================================================ settlements

describe('settlements and offline fees', () => {
  it('lists card money and offline fees owed per store; finance marks the fees collected', async () => {
    const { m, planId } = await storeWithPlan();
    const rec = await json.post(m.agent, `/v1/merchant/plans/${planId}/payments/offline`, { sequence: 2, method: 'cash', paidOn: todayText() });
    const fee = BigInt(rec.body.pvFeeKobo);
    expect(fee).toBeGreaterThan(0n);

    const ops = await signInAdmin('OPS');
    const list = await ops.agent.get('/v1/admin/settlements?mode=test');
    expect(list.status).toBe(200);
    const row = list.body.merchants.find((x: { merchantId: string }) => x.merchantId === m.merchantId);
    // two card payments: the plan made while getting ready for review, and this one
    expect(row.card.count).toBe(2);
    expect(row.offline.count).toBe(1);
    expect(BigInt(row.feesOwed.kobo)).toBe(fee);
    expect(list.body.payoutsError).toBeNull();
    expect(list.body.payouts.some((p: { merchantId: string }) => p.merchantId === m.merchantId)).toBe(true);

    const one = await ops.agent.get(`/v1/admin/settlements/${m.merchantId}?mode=test`);
    expect(one.body.days[0]).toMatchObject({ day: todayText(), count: 2, offlineCount: 1 });
    expect(one.body.feesOwed).toHaveLength(1);
    expect(one.body.payouts.length).toBeGreaterThan(0);
    expect((await ops.agent.get('/v1/admin/settlements?mode=test&from=2026-01-01&to=2026-12-31')).body.error.code).toBe('range_too_long');

    // OPS can't mark fees; finance can
    expect((await json.post(ops.agent, `/v1/admin/settlements/${m.merchantId}/fees-collected`, { mode: 'test', note: 'Bank transfer' })).status).toBe(403);
    const fin = await signInAdmin('FINANCE');
    const done = await json.post(fin.agent, `/v1/admin/settlements/${m.merchantId}/fees-collected`, { mode: 'test', note: 'Bank transfer 12 Dec' });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ payments: 1, kobo: fee.toString() });
    expect((await fin.agent.get(`/v1/admin/settlements/${m.merchantId}?mode=test`)).body.feesOwed).toHaveLength(0);
    expect((await json.post(fin.agent, `/v1/admin/settlements/${m.merchantId}/fees-collected`, { mode: 'test', note: 'again' })).status).toBe(409);

    // a collected fee means the store can no longer undo that payment itself
    const txn = await db.transaction.findUniqueOrThrow({ where: { paystackRef: rec.body.reference } });
    expect((await json.post(m.agent, `/v1/merchant/plans/${planId}/payments/${txn.id}/void`, { reason: 'Mistake' })).body.error.code).toBe('fee_collected');
  });
});

// ================================================================ staff

describe('staff accounts', () => {
  it('a super admin invites; the person sets their own password and authenticator', async () => {
    const boss = await signInAdmin('SUPER_ADMIN');
    const email = `new.staff.${uniq()}@pennyvault.test`;
    const inv = await json.post(boss.agent, '/v1/admin/staff', { email, name: 'New Person', role: 'FINANCE' });
    expect(inv.status).toBe(201);
    expect(inv.body.staff).toMatchObject({ email, role: 'FINANCE', setUp: false });
    const token = new URL(inv.body.setupLink).searchParams.get('token')!;
    expect((await json.post(boss.agent, '/v1/admin/staff', { email, name: 'Again', role: 'OPS' })).status).toBe(409);

    // can't sign in before setting up
    expect((await json.post(request.agent(app), '/v1/admin/auth/login', { email, password: PASSWORD, totp: '123456' })).status).toBe(401);

    const setup = await request(app).get(`/v1/admin/auth/setup/${token}`);
    expect(setup.status).toBe(200);
    expect(setup.body).toMatchObject({ email, role: 'FINANCE' });
    const secret = setup.body.secret as string;
    expect((await json.post(request.agent(app), '/v1/admin/auth/setup', { token, password: PASSWORD, totp: '000000' })).body.error.code).toBe('bad_code');
    const done = await json.post(request.agent(app), '/v1/admin/auth/setup', { token, password: PASSWORD, totp: authenticator.generate(secret) });
    expect(done.status).toBe(200);
    // the link works once
    expect((await request(app).get(`/v1/admin/auth/setup/${token}`)).status).toBe(400);

    const id = inv.body.staff.id as string;
    const a = await db.adminUser.findUniqueOrThrow({ where: { id } });
    expect(a.passwordHash && a.totpSecretEnc).toBeTruthy();

    // other roles can't manage staff
    const ops = await signInAdmin('OPS');
    expect((await json.post(ops.agent, '/v1/admin/staff', { email: `x.${uniq()}@pennyvault.test`, name: 'X', role: 'OPS' })).status).toBe(403);
    expect((await ops.agent.get('/v1/admin/staff')).status).toBe(200);

    // role change, reset (new link, old password gone), disable
    expect((await json.put(boss.agent, `/v1/admin/staff/${id}`, { role: 'OPS' })).body.role).toBe('OPS');
    const reset = await json.post(boss.agent, `/v1/admin/staff/${id}/reset`);
    expect(reset.body.staff.setUp).toBe(false);
    expect(reset.body.setupLink).toContain('/admin/setup?token=');
    const off = await json.post(boss.agent, `/v1/admin/staff/${id}/deactivate`);
    expect(off.body.active).toBe(false);
    // a disabled person's link stops working
    const newToken = new URL(reset.body.setupLink).searchParams.get('token')!;
    expect((await request(app).get(`/v1/admin/auth/setup/${newToken}`)).status).toBe(400);

    // nobody changes their own account
    expect((await json.post(boss.agent, `/v1/admin/staff/${boss.id}/deactivate`)).body.error.code).toBe('not_allowed');
  });
});

// ================================================================ people on merchant teams, buyers

describe('people on merchant teams', () => {
  it('support finds a person, signs them out, resets 2FA, and the only owner stays', async () => {
    const m = await signUpMerchant();
    const user = await db.merchantUser.findFirstOrThrow({ where: { merchantId: m.merchantId } });
    const s = await signInAdmin('SUPPORT');

    const found = await s.agent.get(`/v1/admin/users?q=${encodeURIComponent(user.email)}`);
    expect(found.body.users[0]).toMatchObject({ id: user.id, role: 'OWNER', merchantId: m.merchantId });

    expect((await json.post(s.agent, `/v1/admin/users/${user.id}/deactivate`)).body.error.code).toBe('not_allowed');
    expect((await json.put(s.agent, `/v1/admin/users/${user.id}/role`, { role: 'ADMIN' })).body.error.code).toBe('not_allowed');
    expect((await json.post(s.agent, `/v1/admin/users/${user.id}/reset-2fa`)).status).toBe(409);

    await db.merchantUser.update({ where: { id: user.id }, data: { totpSecretEnc: 'x' } });
    const r = await json.post(s.agent, `/v1/admin/users/${user.id}/reset-2fa`);
    expect(r.body.twoFactor).toBe(false);
    // reset-2fa signs them out everywhere
    expect((await m.agent.get('/v1/auth/me')).status).toBe(401);

    expect((await json.post(s.agent, `/v1/admin/users/${user.id}/send-password-reset`)).status).toBe(200);
    expect((await json.post(s.agent, `/v1/admin/users/${user.id}/sign-out`)).status).toBe(200);
    expect((await s.agent.get('/v1/admin/audit?action=member.')).body.entries.some((e: { targetId: string }) => e.targetId === user.id)).toBe(true);

    // finance only reads
    const fin = await signInAdmin('FINANCE');
    expect((await json.post(fin.agent, `/v1/admin/users/${user.id}/sign-out`)).status).toBe(403);
  });

  it('a second owner can be made admin, then disabled', async () => {
    const m = await signUpMerchant();
    const second = await db.merchantUser.create({ data: { merchantId: m.merchantId, email: `owner2.${uniq()}@example.com`, name: 'Second', role: 'OWNER', passwordHash: 'x' } });
    const s = await signInAdmin('OPS');
    expect((await json.put(s.agent, `/v1/admin/users/${second.id}/role`, { role: 'ADMIN' })).body.role).toBe('ADMIN');
    expect((await json.post(s.agent, `/v1/admin/users/${second.id}/deactivate`)).body.active).toBe(false);
    expect((await json.post(s.agent, `/v1/admin/users/${second.id}/activate`)).body.active).toBe(true);
  });
});

describe('buyers', () => {
  it('support finds a buyer, sees their plans, fixes their email, and can\'t take another buyer\'s', async () => {
    const { planId } = await storeWithPlan();
    const plan = await db.plan.findUniqueOrThrow({ where: { id: planId }, include: { customer: true } });
    const s = await signInAdmin('SUPPORT');
    const list = await s.agent.get(`/v1/admin/customers?q=${encodeURIComponent(plan.customer.email)}`);
    expect(list.body.customers[0]).toMatchObject({ id: plan.customerId, plans: 1 });
    const one = await s.agent.get(`/v1/admin/customers/${plan.customerId}`);
    expect(one.body.plans[0]).toMatchObject({ id: planId });
    expect(one.body.payments.length).toBeGreaterThan(0);

    const fixed = `fixed.${uniq()}@example.com`;
    const upd = await json.put(s.agent, `/v1/admin/customers/${plan.customerId}`, { firstName: 'Ada', lastName: 'Buyer', email: fixed, phone: '08031234567' });
    expect(upd.status).toBe(200);
    expect(upd.body).toMatchObject({ email: fixed, phone: '2348031234567' });

    const other = await storeWithPlan();
    const otherEmail = (await db.plan.findUniqueOrThrow({ where: { id: other.planId }, include: { customer: true } })).customer.email;
    expect((await json.put(s.agent, `/v1/admin/customers/${plan.customerId}`, { firstName: 'Ada', lastName: 'Buyer', email: otherEmail })).body.error.code).toBe('email_taken');
    expect((await json.post(s.agent, `/v1/admin/customers/${plan.customerId}/sign-out`)).status).toBe(200);
  });
});

// ================================================================ refunds

describe('refunds from the console', () => {
  it('refunds part of a card payment, never an offline one', async () => {
    const { m, planId, reference } = await storeWithPlan();
    const txn = await db.transaction.findUniqueOrThrow({ where: { paystackRef: reference } });
    const fin = await signInAdmin('FINANCE');

    expect((await json.post(fin.agent, `/v1/admin/transactions/${txn.id}/refund`, { amountKobo: (txn.amountKobo + 1n).toString(), reason: 'Too much' })).body.error.code).toBe('refund_too_large');
    const r = await json.post(fin.agent, `/v1/admin/transactions/${txn.id}/refund`, { amountKobo: '10000', reason: 'Goodwill refund' });
    expect(r.status).toBe(200);
    const after = await db.transaction.findUniqueOrThrow({ where: { id: txn.id } });
    expect(after).toMatchObject({ status: 'PARTIALLY_REFUNDED', refundedKobo: 10000n });
    expect(await db.notification.count({ where: { template: 'customer_refund', to: (await db.customer.findUniqueOrThrow({ where: { id: txn.customerId } })).email } })).toBe(1);

    const rec = await json.post(m.agent, `/v1/merchant/plans/${planId}/payments/offline`, { sequence: 2, method: 'cash', paidOn: todayText() });
    const off = await db.transaction.findUniqueOrThrow({ where: { paystackRef: rec.body.reference } });
    expect((await json.post(fin.agent, `/v1/admin/transactions/${off.id}/refund`, { amountKobo: '100', reason: 'Not possible' })).body.error.code).toBe('offline_payment');

    const support = await signInAdmin('SUPPORT');
    expect((await json.post(support.agent, `/v1/admin/transactions/${txn.id}/refund`, { amountKobo: '100', reason: 'No permission' })).status).toBe(403);
  });

  it('refunding a flagged payment can close its review', async () => {
    const { reference } = await storeWithPlan();
    const txn = await db.transaction.update({ where: { paystackRef: reference }, data: { needsReview: true, reviewNote: 'Paid twice' } });
    const ops = await signInAdmin('OPS');
    const r = await json.post(ops.agent, `/v1/admin/transactions/${txn.id}/refund`, { amountKobo: txn.amountKobo.toString(), reason: 'Duplicate payment', closeReview: true });
    expect(r.body.closedReview).toBe(true);
    const after = await db.transaction.findUniqueOrThrow({ where: { id: txn.id } });
    expect(after).toMatchObject({ status: 'REFUNDED', needsReview: false });
    expect(after.reviewNote).toContain('refunded');
  });
});

// ================================================================ system health, emails

describe('system health and emails', () => {
  it('shows failures and sends a failed email again', async () => {
    const n = await db.notification.create({
      data: { mode: 'TEST', channel: 'EMAIL', to: `someone.${uniq()}@example.com`, template: 'ops_alert', data: { title: 'T', summary: 'S', lines: '' }, dedupeKey: `test-failed-${uniq()}`, status: 'failed', error: 'Provider down' },
    });
    const ev = await db.webhookEventIn.create({ data: { mode: 'TEST', dedupeKey: `test-event-${uniq()}`, event: 'charge.success', payload: { event: 'charge.success', data: { reference: 'nope_unknown' } }, error: 'boom' } });

    const ops = await signInAdmin('OPS');
    const h = await ops.agent.get('/v1/admin/health');
    expect(h.status).toBe(200);
    expect(h.body.queue).toBe('inline');
    expect(h.body.failedJobs).toEqual([]);
    expect(h.body.paystackEvents.some((e: { id: string }) => e.id === ev.id)).toBe(true);

    const list = await ops.agent.get('/v1/admin/emails?status=failed');
    expect(list.body.emails.some((e: { id: string }) => e.id === n.id)).toBe(true);
    const one = await ops.agent.get(`/v1/admin/emails/${n.id}`);
    expect(one.body.subject).toContain('[PennyVault alert]');

    const re = await json.post(ops.agent, `/v1/admin/emails/${n.id}/resend`);
    expect(re.body.status).toBe('sent');
    expect((await json.post(ops.agent, `/v1/admin/emails/${n.id}/resend`)).body.error.code).toBe('not_failed');

    const again = await json.post(ops.agent, `/v1/admin/health/paystack-events/${ev.id}/retry`);
    expect(again.status).toBe(200);
    expect(again.body.processed).toBe(true);

    const support = await signInAdmin('SUPPORT');
    expect((await json.post(support.agent, `/v1/admin/emails/${n.id}/resend`)).status).toBe(403);
  });
});
```
