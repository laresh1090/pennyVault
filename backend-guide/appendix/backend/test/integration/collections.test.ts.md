# backend/test/integration/collections.test.ts

Copy this file to `project/backend/test/integration/collections.test.ts`. 382 lines. Generated from the real code: do not edit here.

```ts
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db';
import { redis } from '../../src/redis';
import { addDays, today } from '../../src/lib/dates';
import { signWebhook } from '../../src/lib/paystack';
import { payToken } from '../../src/lib/paylink';
import { expireSessions, runCollections, runOverdue, runReminders, runRetries, warnExpiringCards } from '../../src/services/collections';
import { startDemoShop, type DemoShop } from '../../../demo-shop/server.mjs';
import { app, json, signUpMerchant, type TestMerchant } from './helpers';

let shop: DemoShop;
let n = 0;

const RULES = {
  allowedTenures: [3, 6],
  markupBpsByTenure: { '3': 500, '6': 1000 },
  minFirstPaymentBps: 0,
  feePaidBy: 'MERCHANT',
  releasePolicy: 'ON_FULL_PAYMENT',
  graceDays: 14,
  retryDays: [1, 3],
  reminderDaysBefore: [3, 1],
  discovery: 'AUTO',
};

interface Store {
  m: TestMerchant;
  key: string;
}

async function clearLimits() {
  const keys = [...(await redis.keys('rl:*')), ...(await redis.keys('otp:co:*')), ...(await redis.keys('confirm:*'))];
  if (keys.length) await redis.del(...keys);
}

async function setupStore(rules: object = {}): Promise<Store> {
  const m = await signUpMerchant();
  expect((await json.put(m.agent, '/v1/merchant/rules', { ...RULES, ...rules })).status).toBe(200);
  expect((await json.put(m.agent, '/v1/merchant/domains', { domains: [shop.origin] })).status).toBe(200);
  const key = (await json.post(m.agent, '/v1/merchant/keys/roll', { mode: 'test' })).body.publicKey as string;
  await db.merchant.update({ where: { id: m.merchantId }, data: { paystackSubaccountTest: `ACCT_col${m.merchantId.slice(-6)}` } });
  return { m, key };
}

const post = (path: string, body: object, token?: string) => {
  const r = request(app).post(path).set('Content-Type', 'application/json');
  return (token ? r.set('X-Checkout-Token', token) : r).send(body);
};

/** A buyer checks out and pays the first installment (mock Paystack). */
async function buy(store: Store, tenure = 3) {
  await clearLimits();
  const email = `ada.col${++n}.${Date.now()}@example.com`;
  const created = await request(app)
    .post(`/v1/checkout/sessions?key=${store.key}`)
    .set('Origin', shop.origin)
    .set('Content-Type', 'application/json')
    .send({ pageUrl: `${shop.origin}/products/smart-tv-55` });
  const id = created.body.sessionId as string;
  const agreementHash = (await request(app).get(`/v1/checkout/sessions/${id}?tenure=${tenure}`)).body.agreement.hash as string;
  const started = await post(`/v1/checkout/sessions/${id}/start`, { tenure, agreementHash, firstName: 'Ada', lastName: 'Collect', email, phone: '08031234567' });
  const token = (await post(`/v1/checkout/sessions/${id}/verify`, { code: started.body.testCode })).body.token as string;
  const pay = await post(`/v1/checkout/sessions/${id}/pay`, { agreementHash, autopay: true }, token);
  expect((await post(`/v1/sandbox/mock-pay/${pay.body.reference}`, { outcome: 'success' })).status).toBe(200);
  const st = await request(app).get(`/v1/checkout/sessions/${id}/status?reference=${pay.body.reference}`);
  expect(st.body.planId).toBeTruthy();
  return st.body.planId as string;
}

const sim = (s: Store, planId: string, action: string) => json.post(s.m.agent, '/v1/merchant/sandbox/simulate', { planId, action });
const plan = (id: string) => db.plan.findUniqueOrThrow({ where: { id }, include: { installments: { orderBy: { sequence: 'asc' } }, transactions: { orderBy: { createdAt: 'asc' } } } });
const emails = (planId: string, template: string) => db.notification.findMany({ where: { planId, template } });
const ledgerSum = async (transactionId: string) => (await db.ledgerEntry.findMany({ where: { transactionId } })).reduce((s, l) => s + l.amountKobo, 0n);
const auditActions = async (planId: string) => (await db.auditLog.findMany({ where: { targetId: planId }, select: { action: true } })).map((a) => a.action);

let a: Store;

beforeAll(async () => {
  shop = await startDemoShop({ port: 0 });
  a = await setupStore();
});

beforeEach(clearLimits);

afterAll(async () => {
  await shop.close();
  await db.$disconnect();
});

describe('monthly charges', () => {
  it('jump a month: the saved card is charged, installment 2 PAID, receipt sent', async () => {
    const id = await buy(a);
    const before = await plan(id);
    const res = await sim(a, id, 'jump');
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/payment 2 is due today/);

    const p = await plan(id);
    expect(p.installments.map((i) => i.status)).toEqual(['PAID', 'PAID', 'UPCOMING']);
    expect(p.installments[1].attemptCount).toBe(1);
    expect(p.status).toBe('ACTIVE');
    expect(p.amountPaidKobo).toBe(before.installments[0].amountKobo + before.installments[1].amountKobo);
    expect(p.nextDueDate?.getTime()).toBe(p.installments[2].dueDate.getTime());

    const charge = p.transactions.find((t) => t.kind === 'INSTALLMENT')!;
    expect(charge).toMatchObject({ status: 'SUCCESS', installmentId: p.installments[1].id, meta: { auto: true, sequence: 2, attempt: 1 } });
    expect(charge.paystackRef).toMatch(/^pv_in_/);
    expect(charge.merchantNetKobo).toBe(charge.amountKobo - charge.paystackFeeKobo - charge.pvFeeKobo);
    expect(await ledgerSum(charge.id)).toBe(0n);
    expect(await emails(id, 'customer_payment_receipt')).toHaveLength(2); // first + this one
  });

  it('the last payment completes the plan and tells the buyer and the store', async () => {
    const id = await buy(a);
    await sim(a, id, 'jump');
    await sim(a, id, 'jump');
    const p = await plan(id);
    expect(p.status).toBe('COMPLETED');
    expect(p.completedAt).not.toBeNull();
    expect(p.nextDueDate).toBeNull();
    expect(await emails(id, 'customer_plan_completed')).toHaveLength(1);
    expect(await emails(id, 'merchant_plan_completed')).toHaveLength(1);
    expect(await auditActions(id)).toContain('plan.completed');
    expect((await sim(a, id, 'jump')).body.error.code).toBe('plan_closed');
  });

  it('a declined card: FAILED, retry date, "Pay now" email; the retry succeeds', async () => {
    const id = await buy(a);
    expect((await sim(a, id, 'fail_next')).status).toBe(200);
    await sim(a, id, 'jump');

    let p = await plan(id);
    const inst = p.installments[1];
    expect(inst.status).toBe('FAILED');
    expect(inst.nextAttemptAt?.toISOString()).toBe(new Date(addDays(inst.dueDate, 1).getTime() + 6 * 3_600_000).toISOString());
    expect(p.transactions.find((t) => t.kind === 'INSTALLMENT')).toMatchObject({ status: 'FAILED', failureReason: 'Declined' });
    const [mail] = await emails(id, 'customer_charge_failed');
    expect(mail.data).toMatchObject({ sequence: '2', card: 'Visa card ending 4081', reason: 'Declined' });
    expect((mail.data as { link: string }).link).toMatch(/\/m\/[a-z0-9]+\.[a-z0-9]+\.[a-f0-9]{32}\?plan=[a-z0-9]+$/);
    expect((mail.data as { retry: string }).retry).not.toBe('');

    // too early: nothing happens
    expect((await runRetries({ planId: id, now: new Date(inst.nextAttemptAt!.getTime() - 60_000) })).retries).toBe(0);
    // retry day
    expect((await runRetries({ planId: id, now: inst.nextAttemptAt! })).retries).toBe(1);
    p = await plan(id);
    expect(p.installments[1]).toMatchObject({ status: 'PAID', attemptCount: 2, nextAttemptAt: null });
    expect(p.transactions.filter((t) => t.kind === 'INSTALLMENT').map((t) => t.status)).toEqual(['FAILED', 'SUCCESS']);
  });

  it('never charges twice: running every job twice sends and charges nothing twice', async () => {
    const id = await buy(a);
    const p0 = await plan(id);
    const due = p0.installments[1].dueDate;
    const on = (d: number) => addDays(due, d);

    for (let i = 0; i < 2; i++) await runReminders({ planId: id, on: on(-3) });
    for (let i = 0; i < 2; i++) await runReminders({ planId: id, on: on(-1) });
    const reminders = await emails(id, 'customer_payment_reminder');
    expect(reminders.map((r) => r.dedupeKey).sort()).toEqual([`remind-${p0.installments[1].id}-before-1`, `remind-${p0.installments[1].id}-before-3`]);
    // autopay: no "due today" email
    await runReminders({ planId: id, on: due });
    expect(await emails(id, 'customer_payment_reminder')).toHaveLength(2);

    expect((await runCollections({ planId: id, on: due })).charges).toBe(1);
    expect((await runCollections({ planId: id, on: due })).charges).toBe(0);
    const p = await plan(id);
    expect(p.transactions.filter((t) => t.kind === 'INSTALLMENT')).toHaveLength(1);
    expect(p.installments[1].status).toBe('PAID');
    expect(await emails(id, 'customer_payment_receipt')).toHaveLength(2);
  });

  it('a charge still waiting on Paystack blocks a second charge', async () => {
    const id = await buy(a);
    const p0 = await plan(id);
    const inst = p0.installments[1];
    await db.installment.update({ where: { id: inst.id }, data: { status: 'DUE' } });
    // a charge we started but Paystack hasn't answered (no mock result recorded)
    await db.transaction.create({
      data: { mode: 'TEST', merchantId: a.m.merchantId, customerId: p0.customerId, planId: id, installmentId: inst.id, kind: 'INSTALLMENT', paystackRef: `pv_in_wait${Date.now()}`, amountKobo: 1n, meta: { auto: true } },
    });
    await runCollections({ planId: id, on: inst.dueDate });
    const p = await plan(id);
    expect(p.transactions.filter((t) => t.kind === 'INSTALLMENT')).toHaveLength(1);
    expect(p.installments[1]).toMatchObject({ status: 'DUE', attemptCount: 0 });
  });
});

describe('overdue and defaulted', () => {
  it('no autopay: due-today email, overdue + late fee + store email, then DEFAULTED after the grace days', async () => {
    const s = await setupStore({ lateFeeKobo: '250000', graceDays: 10 });
    const id = await buy(s);
    await db.plan.update({ where: { id }, data: { autopay: false } });
    const due = (await plan(id)).installments[1].dueDate;

    await runReminders({ planId: id, on: due });
    const [today] = await emails(id, 'customer_payment_reminder');
    expect(today.data).toMatchObject({ when: 'today', card: '' });
    expect((today.data as { link: string }).link).toContain('/m/');

    // nothing is charged without autopay
    expect((await runCollections({ planId: id, on: due })).charges).toBe(0);
    for (let i = 0; i < 2; i++) expect((await runOverdue({ planId: id, on: addDays(due, 1) })).overdue).toBe(i === 0 ? 1 : 0);
    let p = await plan(id);
    expect(p.status).toBe('OVERDUE');
    expect(p.installments[1]).toMatchObject({ status: 'OVERDUE', lateFeeKobo: 250000n });
    expect(await emails(id, 'merchant_plan_overdue')).toHaveLength(1);
    expect(await auditActions(id)).toContain('plan.overdue');

    await runReminders({ planId: id, on: addDays(due, 1) });
    const [late] = await emails(id, 'customer_payment_overdue');
    expect(late.data).toMatchObject({ days: '1 day', lateFee: '₦2,500' });

    await runOverdue({ planId: id, on: addDays(due, 9) });
    expect((await plan(id)).status).toBe('OVERDUE');
    for (let i = 0; i < 2; i++) await runOverdue({ planId: id, on: addDays(due, 10) });
    p = await plan(id);
    expect(p.status).toBe('DEFAULTED');
    const defaulted = await emails(id, 'merchant_plan_defaulted');
    expect(defaulted).toHaveLength(1);
    expect(defaulted[0].data).toMatchObject({ days: '10', grace: '10' });
  });

  it('the simulator makes a payment overdue', async () => {
    const id = await buy(a);
    await db.plan.update({ where: { id }, data: { autopay: false } });
    const res = await sim(a, id, 'mark_overdue');
    expect(res.status).toBe(200);
    const p = await plan(id);
    expect(p.status).toBe('OVERDUE');
    expect(p.installments[1].status).toBe('OVERDUE');
    expect(p.installments[1].dueDate.getTime()).toBe(addDays(today(), -1).getTime());
  });
});

describe('pay links', () => {
  it('a late buyer pays with the link: installment PAID with the late fee, plan back to ACTIVE', async () => {
    const s = await setupStore({ lateFeeKobo: '100000' });
    const id = await buy(s);
    await db.plan.update({ where: { id }, data: { autopay: false } });
    await sim(s, id, 'mark_overdue');
    const token = payToken(id);

    const view = await request(app).get(`/v1/pay/${token}`);
    expect(view.status).toBe(200);
    expect(view.body).toMatchObject({ item: expect.any(String), status: 'OVERDUE', paidCount: 1, customer: { firstName: 'Ada' }, next: { sequence: 2, status: 'OVERDUE', lateFeeKobo: '100000' } });
    expect(JSON.stringify(view.body)).not.toContain('ada.col'); // no buyer email on the page
    const inst = (await plan(id)).installments[1];

    const start = await post(`/v1/pay/${token}`, {});
    expect(start.status).toBe(200);
    expect(start.body.authorizationUrl).toContain('/sandbox/mock-pay/');
    const txn = await db.transaction.findUniqueOrThrow({ where: { paystackRef: start.body.reference } });
    expect(txn).toMatchObject({ kind: 'INSTALLMENT', installmentId: inst.id, meta: { auto: false, via: 'pay_link' } });
    expect(txn.amountKobo).toBe(BigInt(view.body.next.amountKobo));

    // declined first: nothing changes, the page says so
    const fail = await post(`/v1/pay/${token}`, {});
    await post(`/v1/sandbox/mock-pay/${fail.body.reference}`, { outcome: 'failed' });
    const failed = await request(app).get(`/v1/pay/${token}/status?reference=${fail.body.reference}`);
    expect(failed.body).toMatchObject({ status: 'FAILED', message: expect.stringContaining('No money was taken') });
    expect((await plan(id)).installments[1].status).toBe('OVERDUE');
    expect(await emails(id, 'customer_charge_failed')).toHaveLength(0); // only our own charges send that

    await post(`/v1/sandbox/mock-pay/${start.body.reference}`, { outcome: 'success' });
    const st = await request(app).get(`/v1/pay/${token}/status?reference=${start.body.reference}`);
    expect(st.body.status).toBe('SUCCESS');
    const p = await plan(id);
    expect(p.status).toBe('ACTIVE');
    expect(p.installments[1].status).toBe('PAID');
    expect(await auditActions(id)).toContain('plan.caught_up');
    expect((await request(app).get(`/v1/pay/${token}`)).body.next.sequence).toBe(3);
  });

  it('refuses forged, expired and finished plans, and a charge in progress', async () => {
    const id = await buy(a);
    const [pid, , sig] = payToken(id).split('.');
    expect((await request(app).get(`/v1/pay/${pid}.zz.${sig}`)).status).toBe(404);
    expect((await request(app).get(`/v1/pay/${payToken(id, new Date(Date.now() - 31 * 86_400_000))}`)).body.error.code).toBe('link_expired');

    const p0 = await plan(id);
    await db.transaction.create({
      data: { mode: 'TEST', merchantId: a.m.merchantId, customerId: p0.customerId, planId: id, installmentId: p0.installments[1].id, kind: 'INSTALLMENT', paystackRef: `pv_in_run${Date.now()}`, amountKobo: 1n, meta: { auto: true } },
    });
    expect((await post(`/v1/pay/${payToken(id)}`, {})).body.error.code).toBe('charge_in_progress');

    await db.plan.update({ where: { id }, data: { status: 'CANCELLED' } });
    expect((await post(`/v1/pay/${payToken(id)}`, {})).body.error.code).toBe('plan_closed');
    expect((await request(app).get(`/v1/pay/${payToken(id)}`)).body.next).toBeNull();
  });

  it('a payment for an installment that is already paid is flagged for a refund', async () => {
    const id = await buy(a);
    const token = payToken(id);
    const start = await post(`/v1/pay/${token}`, {}); // the buyer opens the payment page...
    await sim(a, id, 'pay_next'); // ...meanwhile the saved card is charged
    await post(`/v1/sandbox/mock-pay/${start.body.reference}`, { outcome: 'success' });
    expect((await request(app).get(`/v1/pay/${token}/status?reference=${start.body.reference}`)).body.status).toBe('REVIEW');
    const t = await db.transaction.findUniqueOrThrow({ where: { paystackRef: start.body.reference } });
    expect(t).toMatchObject({ status: 'SUCCESS', needsReview: true });
    expect(t.reviewNote).toMatch(/already paid/);
    expect((await plan(id)).installments.map((i) => i.status)).toEqual(['PAID', 'PAID', 'UPCOMING']);
  });
});

describe('refund webhooks', () => {
  const webhook = (event: string, data: object) => {
    const raw = JSON.stringify({ event, data });
    return request(app).post('/webhooks/paystack/test').set('Content-Type', 'application/json').set('x-paystack-signature', signWebhook('TEST', raw)).send(raw);
  };

  it('refund.failed undoes the refund, once, and tells the store; refund.processed just records it', async () => {
    const id = await buy(a);
    const first = (await plan(id)).transactions[0];
    expect((await json.post(a.m.agent, `/v1/merchant/plans/${id}/cancel`, { refundKobo: '5000000', reason: 'Out of stock' })).status).toBe(200);
    let t = await db.transaction.findUniqueOrThrow({ where: { id: first.id } });
    expect(t).toMatchObject({ status: 'PARTIALLY_REFUNDED', refundedKobo: 5000000n });
    const refundId = String((t.meta as { refunds: { paystackId: number }[] }).refunds[0].paystackId);

    for (let i = 0; i < 2; i++) expect((await webhook('refund.failed', { id: Number(refundId), transaction_reference: first.paystackRef, status: 'failed' })).status).toBe(200);
    t = await db.transaction.findUniqueOrThrow({ where: { id: first.id } });
    expect(t).toMatchObject({ status: 'SUCCESS', refundedKobo: 0n });
    expect((t.meta as { refunds: { status: string }[] }).refunds[0].status).toBe('failed');
    expect(await ledgerSum(first.id)).toBe(0n);
    const lines = await db.ledgerEntry.findMany({ where: { transactionId: first.id, account: { in: ['REFUND', 'MERCHANT_SETTLEMENT'] } } });
    expect(lines.filter((l) => l.account === 'REFUND').map((l) => l.amountKobo).sort()).toEqual([-5000000n, 5000000n]);
    expect(await emails(id, 'merchant_refund_failed')).toHaveLength(1);
    expect((await db.auditLog.findMany({ where: { targetId: first.id, action: 'refund.failed' } })).length).toBe(1);

    // the dashboard shows it
    const detail = await a.m.agent.get(`/v1/merchant/plans/${id}`);
    expect(detail.body.activity.map((e: { title: string }) => e.title)).toContain('Refund failed');
  });

  it('refund.processed marks the refund done', async () => {
    const id = await buy(a);
    const first = (await plan(id)).transactions[0];
    await json.post(a.m.agent, `/v1/merchant/plans/${id}/cancel`, { refundKobo: '1000000', reason: 'Changed mind' });
    const meta = (await db.transaction.findUniqueOrThrow({ where: { id: first.id } })).meta as { refunds: { paystackId: number }[] };
    await webhook('refund.processed', { id: meta.refunds[0].paystackId, transaction_reference: first.paystackRef, status: 'processed' });
    const t = await db.transaction.findUniqueOrThrow({ where: { id: first.id } });
    expect(t).toMatchObject({ status: 'PARTIALLY_REFUNDED', refundedKobo: 1000000n });
    expect((t.meta as { refunds: { status: string }[] }).refunds[0].status).toBe('processed');
  });
});

describe('other jobs and guards', () => {
  it('expires old checkouts and warns about cards that expire before the last payment', async () => {
    const id = await buy(a);
    const old = await db.checkoutSession.create({
      data: { merchantId: a.m.merchantId, mode: 'TEST', source: 'catalog', itemName: 'Old', priceKobo: 100n, expiresAt: new Date(Date.now() - 60_000) },
    });
    expect((await expireSessions()).expired).toBeGreaterThanOrEqual(1);
    expect((await db.checkoutSession.findUniqueOrThrow({ where: { id: old.id } })).status).toBe('EXPIRED');

    const p = await plan(id);
    const last = p.installments[2].dueDate;
    await db.paymentAuthorization.update({ where: { id: p.authorizationId! }, data: { expMonth: String(last.getUTCMonth() === 0 ? 12 : last.getUTCMonth()).padStart(2, '0'), expYear: String(last.getUTCMonth() === 0 ? last.getUTCFullYear() - 1 : last.getUTCFullYear()) } });
    for (let i = 0; i < 2; i++) await warnExpiringCards({ planId: id });
    const mails = await emails(id, 'customer_card_expiring');
    expect(mails).toHaveLength(1);
    expect((mails[0].data as { link: string }).link).toContain('/m/');
  });

  it('the simulator: test plans of this store only, the right roles', async () => {
    const other = await setupStore();
    const id = await buy(a);
    expect((await sim(other, id, 'jump')).status).toBe(404);
    expect((await a.m.agent.post('/v1/merchant/sandbox/simulate').set('X-PV-Mode', 'live').set('Content-Type', 'application/json').send({ planId: id, action: 'jump' })).status).toBe(403);
    expect((await sim(a, id, 'teleport')).status).toBe(400);
    await db.merchantUser.updateMany({ where: { merchantId: a.m.merchantId }, data: { role: 'DEVELOPER' } });
    try {
      expect((await sim(a, id, 'jump')).status).toBe(403);
    } finally {
      await db.merchantUser.updateMany({ where: { merchantId: a.m.merchantId }, data: { role: 'OWNER' } });
    }
    await db.plan.update({ where: { id }, data: { autopay: false } });
    expect((await sim(a, id, 'pay_next')).body.error.code).toBe('no_autopay');
  });
});
```
