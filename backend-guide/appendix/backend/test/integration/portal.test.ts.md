# backend/test/integration/portal.test.ts

Copy this file to `project/backend/test/integration/portal.test.ts`. 374 lines. Generated from the real code: do not edit here.

```ts
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db';
import { redis } from '../../src/redis';
import { portalToken } from '../../src/lib/paylink';
import { CARD_CHECK_KOBO } from '../../src/services/portal-rules';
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
  earlyPayoffDiscountBps: 1000, // 10% off what is left when paying off early
  graceDays: 14,
  retryDays: [1, 3],
  reminderDaysBefore: [3, 1],
  discovery: 'AUTO',
};

interface Store {
  m: TestMerchant;
  key: string;
  slug: string;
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
  const merchant = await db.merchant.update({ where: { id: m.merchantId }, data: { paystackSubaccountTest: `ACCT_por${m.merchantId.slice(-6)}` } });
  return { m, key, slug: merchant.slug };
}

const post = (path: string, body: object, headers: Record<string, string> = {}) => request(app).post(path).set('Content-Type', 'application/json').set(headers).send(body);
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const get = (path: string, token: string) => request(app).get(path).set(bearer(token));
const put = (path: string, body: object, token: string) => request(app).put(path).set('Content-Type', 'application/json').set(bearer(token)).send(body);

/** A buyer checks out and pays the first installment (mock Paystack). */
async function buy(store: Store, email = `ada.por${++n}.${Date.now()}@example.com`, tenure = 3) {
  await clearLimits();
  const created = await request(app)
    .post(`/v1/checkout/sessions?key=${store.key}`)
    .set('Origin', shop.origin)
    .set('Content-Type', 'application/json')
    .send({ pageUrl: `${shop.origin}/products/smart-tv-55` });
  const id = created.body.sessionId as string;
  const agreementHash = (await request(app).get(`/v1/checkout/sessions/${id}?tenure=${tenure}`)).body.agreement.hash as string;
  const started = await post(`/v1/checkout/sessions/${id}/start`, { tenure, agreementHash, firstName: 'Ada', lastName: 'Portal', email, phone: '08031234567' });
  const token = (await post(`/v1/checkout/sessions/${id}/verify`, { code: started.body.testCode })).body.token as string;
  const pay = await post(`/v1/checkout/sessions/${id}/pay`, { agreementHash, autopay: true }, { 'X-Checkout-Token': token });
  expect((await post(`/v1/sandbox/mock-pay/${pay.body.reference}`, { outcome: 'success' })).status).toBe(200);
  const st = await request(app).get(`/v1/checkout/sessions/${id}/status?reference=${pay.body.reference}`);
  expect(st.body.planId).toBeTruthy();
  return { planId: st.body.planId as string, email };
}

/** Sign in with an emailed code (test buyers get the code in the answer). */
async function signIn(email: string): Promise<string> {
  const sent = await post('/v1/portal/auth/code', { email });
  expect(sent.status).toBe(200);
  const res = await post('/v1/portal/auth/verify', { email, code: sent.body.testCode });
  expect(res.status).toBe(200);
  return res.body.token as string;
}

/** Pay on the mock Paystack page, then ask the portal how it went (like the buyer coming back). */
async function payOnPage(token: string, reference: string, outcome: 'success' | 'failed' = 'success') {
  expect((await post(`/v1/sandbox/mock-pay/${reference}`, { outcome })).status).toBe(200);
  await redis.del(`confirm:${reference}`);
  return (await get(`/v1/portal/payments/${reference}`, token)).body;
}

const plan = (id: string) => db.plan.findUniqueOrThrow({ where: { id }, include: { installments: { orderBy: { sequence: 'asc' } } } });
const auditActions = async (planId: string) => (await db.auditLog.findMany({ where: { targetId: planId }, select: { action: true } })).map((a) => a.action);
const ledgerSum = async (transactionId: string) => (await db.ledgerEntry.findMany({ where: { transactionId } })).reduce((s, l) => s + l.amountKobo, 0n);

let a: Store;
let b: Store;

beforeAll(async () => {
  shop = await startDemoShop({ port: 0 });
  a = await setupStore();
  b = await setupStore({ earlyPayoffDiscountBps: 0 });
});

beforeEach(clearLimits);

afterAll(async () => {
  await shop.close();
  await db.$disconnect();
});

describe('signing in', () => {
  it('with an emailed code; unknown emails get the same answer and no email', async () => {
    const { email } = await buy(a);
    const unknown = await post('/v1/portal/auth/code', { email: `nobody.${Date.now()}@example.com` });
    expect(unknown.status).toBe(200);
    expect(unknown.body.testCode).toBeUndefined();
    expect(Object.keys(unknown.body).sort()).toEqual(['resendAfter', 'sentTo']);

    const sent = await post('/v1/portal/auth/code', { email });
    expect(sent.body.sentTo).toMatch(/•••@example\.com$/);
    expect(sent.body.testCode).toMatch(/^\d{6}$/);
    const mail = await db.notification.findFirst({ where: { to: email, template: 'customer_portal_code' } });
    expect(mail?.data).toMatchObject({ code: sent.body.testCode, name: 'Ada' });

    const wrong = await post('/v1/portal/auth/verify', { email, code: sent.body.testCode === '000000' ? '111111' : '000000' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe('code_wrong');
    const ok = await post('/v1/portal/auth/verify', { email, code: sent.body.testCode });
    expect(ok.status).toBe(200);
    expect((await get('/v1/portal/plans', ok.body.token)).body.plans).toHaveLength(1);
    // the code works once
    expect((await post('/v1/portal/auth/verify', { email, code: sent.body.testCode })).body.error.code).toBe('code_expired');
  });

  it('with the sign-in link from an email, which opens that plan', async () => {
    const { planId } = await buy(a);
    const receipt = await db.notification.findFirstOrThrow({ where: { planId, template: 'customer_payment_receipt' } });
    const link = (receipt.data as { link: string }).link;
    const m = /\/m\/([^?]+)\?plan=(.+)$/.exec(link)!;
    expect(m[2]).toBe(planId);
    const res = await post('/v1/portal/auth/link', { token: m[1] });
    expect(res.status).toBe(200);
    expect((await get(`/v1/portal/plans/${planId}`, res.body.token)).status).toBe(200);

    const forged = `${m[1].slice(0, -1)}${m[1].endsWith('0') ? '1' : '0'}`; // one character of the signature changed
    expect((await post('/v1/portal/auth/link', { token: forged })).body.error.code).toBe('link_invalid');
    const p = await plan(planId);
    const old = portalToken(p.customerId, new Date(Date.now() - 8 * 86_400_000));
    const expired = await post('/v1/portal/auth/link', { token: old });
    expect(expired.status).toBe(410);
    expect(expired.body.error.code).toBe('link_expired');
  });

  it('needs a session; logging out ends it', async () => {
    expect((await request(app).get('/v1/portal/plans')).status).toBe(401);
    expect((await get('/v1/portal/plans', 'not-a-token')).status).toBe(401);
    const { email } = await buy(a);
    const token = await signIn(email);
    expect((await post('/v1/portal/auth/logout', {}, bearer(token))).status).toBe(200);
    expect((await get('/v1/portal/plans', token)).status).toBe(401);
  });
});

describe('plans', () => {
  it('a buyer of two stores sees both; opened from one store, only that one', async () => {
    const email = `ada.two${++n}.${Date.now()}@example.com`;
    const pa = await buy(a, email);
    const pb = await buy(b, email);
    const token = await signIn(email);
    const all = (await get('/v1/portal/plans', token)).body;
    expect(all.plans.map((p: { id: string }) => p.id).sort()).toEqual([pa.planId, pb.planId].sort());
    expect(all.store).toBeNull();
    const onlyA = (await get(`/v1/portal/plans?store=${a.slug}`, token)).body;
    expect(onlyA.plans.map((p: { id: string }) => p.id)).toEqual([pa.planId]);
    expect(onlyA.store.name).toBeTruthy();
    // the widget tells the portal which store it is on
    const cfg = await request(app).get(`/v1/widget/config?key=${a.key}`).set('Origin', shop.origin);
    expect(cfg.body.store.slug).toBe(a.slug);
  });

  it("shows one plan in full, and never another buyer's", async () => {
    const { planId, email } = await buy(a);
    const token = await signIn(email);
    const d = (await get(`/v1/portal/plans/${planId}`, token)).body;
    expect(d.plan).toMatchObject({ id: planId, status: 'ACTIVE', tenure: 3, paidCount: 1, autopay: true, mode: 'TEST' });
    expect(d.plan.card).toMatchObject({ last4: '4081', usable: true });
    expect(d.installments.map((i: { status: string }) => i.status)).toEqual(['PAID', 'UPCOMING', 'UPCOMING']);
    expect(d.payments).toHaveLength(1);
    expect(d.payments[0]).toMatchObject({ label: 'Payment 1 of 3', status: 'SUCCESS', receipt: true });
    expect(d.can).toEqual({ pay: true, payoff: true, changeCard: true, autopay: true });
    expect(BigInt(d.payoff.discountKobo)).toBeGreaterThan(0n);

    const other = await buy(a);
    expect((await get(`/v1/portal/plans/${other.planId}`, token)).status).toBe(404);
    expect((await post(`/v1/portal/plans/${other.planId}/pay`, { what: 'next' }, bearer(token))).status).toBe(404);
  });
});

describe('paying', () => {
  it('pays the next installment early with a new card that becomes the automatic one', async () => {
    const { planId, email } = await buy(a);
    const token = await signIn(email);
    const start = await post(`/v1/portal/plans/${planId}/pay`, { what: 'next', saveCard: true }, bearer(token));
    expect(start.status).toBe(200);
    expect(start.body.authorizationUrl).toContain('/sandbox/mock-pay/');
    expect(decodeURIComponent(start.body.authorizationUrl)).toContain(`/account/plans/${planId}`);

    const declined = await payOnPage(token, start.body.reference, 'failed');
    expect(declined.status).toBe('FAILED');
    expect(declined.message).toMatch(/didn't go through/);
    expect((await plan(planId)).installments[1].status).toBe('UPCOMING'); // a failed manual payment changes nothing

    const again = await post(`/v1/portal/plans/${planId}/pay`, { what: 'next', saveCard: true }, bearer(token));
    const st = await payOnPage(token, again.body.reference);
    expect(st.status).toBe('SUCCESS');
    const p = await plan(planId);
    expect(p.installments.map((i) => i.status)).toEqual(['PAID', 'PAID', 'UPCOMING']);
    expect(p.autopay).toBe(true);
    expect(await auditActions(planId)).toContain('plan.card_changed');
    const txn = await db.transaction.findUniqueOrThrow({ where: { paystackRef: again.body.reference } });
    expect(txn.meta).toMatchObject({ auto: false, via: 'portal', saveCard: true, sequence: 2 });
  });

  it('pays everything off with the early payoff discount: PAID_OFF, emails, receipt', async () => {
    const { planId, email } = await buy(a);
    const token = await signIn(email);
    const before = await plan(planId);
    const balance = before.installments[1].amountKobo + before.installments[2].amountKobo;
    const d = (await get(`/v1/portal/plans/${planId}`, token)).body;
    expect(BigInt(d.payoff.discountKobo)).toBe(balance / 10n);
    expect(BigInt(d.payoff.chargeKobo)).toBe(balance - balance / 10n);
    expect(d.payoff.payments).toBe(2);

    const start = await post(`/v1/portal/plans/${planId}/pay`, { what: 'payoff' }, bearer(token));
    expect(start.status).toBe(200);
    expect(start.body.reference).toMatch(/^pv_po_/);
    expect((await payOnPage(token, start.body.reference)).status).toBe('SUCCESS');

    const p = await plan(planId);
    expect(p.status).toBe('PAID_OFF');
    expect(p.installments.every((i) => i.status === 'PAID')).toBe(true);
    expect(p.nextDueDate).toBeNull();
    expect(p.amountPaidKobo).toBe(before.amountPaidKobo + balance - balance / 10n);
    const txn = await db.transaction.findUniqueOrThrow({ where: { paystackRef: start.body.reference } });
    expect(txn).toMatchObject({ kind: 'PAYOFF', status: 'SUCCESS', installmentId: null });
    expect(await ledgerSum(txn.id)).toBe(0n);
    expect(await auditActions(planId)).toContain('plan.paid_off');
    const done = await db.notification.findFirstOrThrow({ where: { planId, template: 'customer_plan_completed' } });
    expect((done.data as { payoff: string }).payoff).toMatch(/paid off the plan early.*saved you/);
    expect(await db.notification.count({ where: { planId, template: 'merchant_plan_completed' } })).toBe(1);

    const after = (await get(`/v1/portal/plans/${planId}`, token)).body;
    expect(after.can).toEqual({ pay: false, payoff: false, changeCard: false, autopay: false });
    expect(after.payments[0]).toMatchObject({ label: 'Paid off the plan', receipt: true });
    expect((await post(`/v1/portal/plans/${planId}/pay`, { what: 'payoff' }, bearer(token))).body.error.code).toBe('plan_closed');

    // the store sees it as a normal payment, and in the activity feed
    const store = (await a.m.agent.get(`/v1/merchant/plans/${planId}`)).body;
    expect(store.payments.some((x: { reference: string }) => x.reference === start.body.reference)).toBe(true);
    expect(store.activity.some((e: { title: string }) => e.title === 'Paid off early')).toBe(true);
  });

  it('a payoff that no longer matches the plan is kept but flagged for review', async () => {
    const { planId, email } = await buy(a);
    const token = await signIn(email);
    const payoff = await post(`/v1/portal/plans/${planId}/pay`, { what: 'payoff' }, bearer(token));
    // meanwhile installment 2 is paid another way
    const next = await post(`/v1/portal/plans/${planId}/pay`, { what: 'next' }, bearer(token));
    expect((await payOnPage(token, next.body.reference)).status).toBe('SUCCESS');
    expect((await payOnPage(token, payoff.body.reference)).status).toBe('REVIEW');
    const txn = await db.transaction.findUniqueOrThrow({ where: { paystackRef: payoff.body.reference } });
    expect(txn).toMatchObject({ status: 'SUCCESS', needsReview: true });
    expect(txn.reviewNote).toMatch(/plan changed/);
    expect((await plan(planId)).status).toBe('ACTIVE');
  });

  it('refuses to start a payment while the saved card is being charged', async () => {
    const { planId, email } = await buy(a);
    const token = await signIn(email);
    const p = await plan(planId);
    await db.transaction.create({
      data: { mode: 'TEST', merchantId: p.merchantId, customerId: p.customerId, planId, installmentId: p.installments[1].id, kind: 'INSTALLMENT', paystackRef: `pv_in_busy${Date.now()}`, amountKobo: 1n, meta: { auto: true } },
    });
    expect((await post(`/v1/portal/plans/${planId}/pay`, { what: 'next' }, bearer(token))).body.error.code).toBe('charge_in_progress');
    expect((await post(`/v1/portal/plans/${planId}/pay`, { what: 'payoff' }, bearer(token))).body.error.code).toBe('charge_in_progress');
    const d = (await get(`/v1/portal/plans/${planId}`, token)).body;
    expect(d.chargeInProgress).toBe(true);
    expect(d.can.pay).toBe(false);
  });
});

describe('card and automatic payments', () => {
  it('changes the card with a small check payment that is refunded at once', async () => {
    const { planId, email } = await buy(a);
    const token = await signIn(email);
    const start = await post(`/v1/portal/plans/${planId}/card`, {}, bearer(token));
    expect(start.status).toBe(200);
    expect(start.body.reference).toMatch(/^pv_cc_/);
    const st = await payOnPage(token, start.body.reference);
    expect(st).toMatchObject({ status: 'SUCCESS', kind: 'CARD_CHECK', cardSaved: true, card: 'Visa card ending 4081' });

    const txn = await db.transaction.findUniqueOrThrow({ where: { paystackRef: start.body.reference } });
    expect(txn).toMatchObject({ kind: 'CARD_CHECK', status: 'REFUNDED', refundedKobo: CARD_CHECK_KOBO, merchantNetKobo: 0n, planId: null, needsReview: false });
    expect(await ledgerSum(txn.id)).toBe(0n);
    expect(await auditActions(planId)).toContain('plan.card_changed');
    expect(await db.notification.count({ where: { planId, template: 'customer_card_changed' } })).toBe(1);

    // PennyVault's money: never in the store's payments, totals or plan
    const payments = (await a.m.agent.get('/v1/merchant/transactions?status=all')).body.payments as { reference: string }[];
    expect(payments.some((x) => x.reference === start.body.reference)).toBe(false);
    const detail = (await a.m.agent.get(`/v1/merchant/plans/${planId}`)).body;
    expect(detail.payments.some((x: { reference: string }) => x.reference === start.body.reference)).toBe(false);
    // the buyer sees it, without a receipt
    const mine = (await get(`/v1/portal/plans/${planId}`, token)).body.payments;
    expect(mine.find((x: { reference: string }) => x.reference === start.body.reference)).toMatchObject({ label: 'Card check (refunded)', receipt: false });
    // a repeated confirmation changes nothing
    await redis.del(`confirm:${start.body.reference}`);
    expect((await get(`/v1/portal/payments/${start.body.reference}`, token)).body.status).toBe('SUCCESS');
    expect(await db.ledgerEntry.count({ where: { transactionId: txn.id } })).toBe(5);
  });

  it('turns automatic payments off and on; on needs a working card', async () => {
    const { planId, email } = await buy(a);
    const token = await signIn(email);
    expect((await post(`/v1/portal/plans/${planId}/autopay`, { on: false }, bearer(token))).body).toEqual({ autopay: false });
    expect((await plan(planId)).autopay).toBe(false);
    expect(await auditActions(planId)).toContain('plan.autopay_changed');
    expect((await post(`/v1/portal/plans/${planId}/autopay`, { on: true }, bearer(token))).body).toEqual({ autopay: true });

    const p = await plan(planId);
    await db.paymentAuthorization.update({ where: { id: p.authorizationId! }, data: { expYear: '2020' } });
    await post(`/v1/portal/plans/${planId}/autopay`, { on: false }, bearer(token));
    const refused = await post(`/v1/portal/plans/${planId}/autopay`, { on: true }, bearer(token));
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('no_card');
  });
});

describe('receipts and profile', () => {
  it('downloads a receipt and a statement as PDF, only for the buyer', async () => {
    const { planId, email } = await buy(a);
    const token = await signIn(email);
    const pay = (await get(`/v1/portal/plans/${planId}`, token)).body.payments[0];
    const res = await get(`/v1/portal/receipts/${pay.id}`, token).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toContain(`receipt-${pay.reference}.pdf`);
    const text = (res.body as Buffer).toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain(pay.reference);
    expect(text).toContain('NGN ');
    expect(text).toContain('TEST MODE');

    const statement = await get(`/v1/portal/plans/${planId}/statement`, token);
    expect(statement.status).toBe(200);
    expect(statement.headers['content-type']).toBe('application/pdf');

    const stranger = await buy(a);
    const otherToken = await signIn(stranger.email);
    expect((await get(`/v1/portal/receipts/${pay.id}`, otherToken)).status).toBe(404);
    expect((await get(`/v1/portal/plans/${planId}/statement`, otherToken)).status).toBe(404);
  });

  it('edits details and reminders, never the email', async () => {
    const { email } = await buy(a);
    const token = await signIn(email);
    const me = (await get('/v1/portal/profile', token)).body;
    expect(me).toMatchObject({ firstName: 'Ada', email, remindEmail: true, remindSms: true, hasTestPlans: true });
    const saved = await put('/v1/portal/profile', { remindSms: false, phone: '0803 999 1234', email: 'evil@example.com' }, token);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ remindSms: false, phone: '2348039991234', email });
    expect((await put('/v1/portal/profile', { phone: '12' }, token)).status).toBe(400);
  });
});
```
