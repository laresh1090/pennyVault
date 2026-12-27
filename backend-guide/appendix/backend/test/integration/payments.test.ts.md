# backend/test/integration/payments.test.ts

Copy this file to `project/backend/test/integration/payments.test.ts`. 227 lines. Generated from the real code: do not edit here.

```ts
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db';
import { redis } from '../../src/redis';
import { decrypt } from '../../src/lib/crypto';
import { mockPayment, signWebhook } from '../../src/lib/paystack';
import { startDemoShop, type DemoShop } from '../../../demo-shop/server.mjs';
import { app, json, signUpMerchant, type TestMerchant } from './helpers';

let shop: DemoShop;
let m: TestMerchant;
let key: string;
let n = 0;

const RULES = {
  allowedTenures: [3, 6],
  markupBpsByTenure: { '3': 500, '6': 1000 },
  minFirstPaymentBps: 0,
  feePaidBy: 'MERCHANT',
  releasePolicy: 'ON_FIRST_PAYMENT',
  graceDays: 14,
  discovery: 'AUTO',
};

async function clearLimits() {
  const keys = [...(await redis.keys('rl:*')), ...(await redis.keys('otp:co:cool:*')), ...(await redis.keys('confirm:*'))];
  if (keys.length) await redis.del(...keys);
}

const post = (path: string, body: object, token?: string) => {
  const r = request(app).post(path).set('Content-Type', 'application/json');
  return (token ? r.set('X-Checkout-Token', token) : r).send(body);
};

/** A verified buyer with a payment started, as the checkout page would leave it. */
async function startPayment() {
  const buyer = { firstName: 'Ada', lastName: 'Buyer', email: `ada.pay${++n}.${Date.now()}@example.com`, phone: '08031234567' };
  const created = await request(app)
    .post(`/v1/checkout/sessions?key=${key}`)
    .set('Origin', shop.origin)
    .set('Content-Type', 'application/json')
    .send({ pageUrl: `${shop.origin}/products/smart-tv-55` });
  expect(created.status).toBe(201);
  const id = created.body.sessionId as string;
  const agreementHash = (await request(app).get(`/v1/checkout/sessions/${id}?tenure=6`)).body.agreement.hash as string;
  const started = await post(`/v1/checkout/sessions/${id}/start`, { tenure: 6, agreementHash, ...buyer });
  expect(started.status).toBe(200);
  const token = (await post(`/v1/checkout/sessions/${id}/verify`, { code: started.body.testCode })).body.token as string;
  const pay = async () => {
    const res = await post(`/v1/checkout/sessions/${id}/pay`, { agreementHash, autopay: true }, token);
    expect(res.status).toBe(200);
    return res.body.reference as string;
  };
  return { id, buyer, reference: await pay(), pay };
}

const status = (id: string, reference?: string) =>
  request(app).get(`/v1/checkout/sessions/${id}/status${reference ? `?reference=${reference}` : ''}`);

/** Send a webhook the way Paystack does: raw JSON body + HMAC-SHA512 signature. */
const webhook = (body: string, signature: string) =>
  request(app).post('/webhooks/paystack/test').set('Content-Type', 'application/json').set('x-paystack-signature', signature).send(body);

beforeAll(async () => {
  shop = await startDemoShop({ port: 0 });
  m = await signUpMerchant();
  expect((await json.put(m.agent, '/v1/merchant/rules', RULES)).status).toBe(200);
  expect((await json.put(m.agent, '/v1/merchant/domains', { domains: [shop.origin] })).status).toBe(200);
  key = (await json.post(m.agent, '/v1/merchant/keys/roll', { mode: 'test' })).body.publicKey;
  await db.merchant.update({ where: { id: m.merchantId }, data: { paystackSubaccountTest: 'ACCT_testshop' } });
});

beforeEach(clearLimits);

afterAll(async () => {
  await shop.close();
  await db.$disconnect();
});

describe('paying the first installment', () => {
  it('creates the plan, installments, saved card, ledger and emails', async () => {
    const p = await startPayment();
    const res = await post(`/v1/sandbox/mock-pay/${p.reference}`, { outcome: 'success' });
    expect(res.status).toBe(200);

    const st = await status(p.id, p.reference);
    expect(st.body).toMatchObject({ status: 'COMPLETED', planId: expect.any(String), payment: { status: 'SUCCESS' } });

    const plan = await db.plan.findUniqueOrThrow({
      where: { id: st.body.planId },
      include: { installments: { orderBy: { sequence: 'asc' } }, authorization: true, customer: true },
    });
    const session = await db.checkoutSession.findUniqueOrThrow({ where: { id: p.id } });
    const quote = session.quote as { totalKobo: string; schedule: { amountKobo: string; dueDate: string }[] };
    expect(plan).toMatchObject({ status: 'ACTIVE', tenure: 6, autopay: true, releasePolicy: 'ON_FIRST_PAYMENT', mode: 'TEST' });
    expect(plan.totalKobo.toString()).toBe(quote.totalKobo);
    expect(plan.customer.email).toBe(p.buyer.email);
    expect(plan.installments.map((i) => i.status)).toEqual(['PAID', 'UPCOMING', 'UPCOMING', 'UPCOMING', 'UPCOMING', 'UPCOMING']);
    expect(plan.installments.map((i) => i.amountKobo.toString())).toEqual(quote.schedule.map((l) => l.amountKobo));
    expect(plan.amountPaidKobo.toString()).toBe(quote.schedule[0].amountKobo);
    expect(plan.nextDueDate?.toISOString().slice(0, 10)).toBe(quote.schedule[1].dueDate);
    expect(plan.terms).toMatchObject({ currency: 'NGN', quote: { tenure: 6 }, rules: { releasePolicy: 'ON_FIRST_PAYMENT' } });
    expect(plan.consent).toMatchObject({ autopay: true });

    // The card is saved, and its reusable code is only ever stored encrypted.
    expect(plan.authorization).toMatchObject({ last4: '4081', reusable: true, mode: 'TEST' });
    expect(plan.authorization!.authorizationCodeEnc).not.toContain('AUTH_mock');
    expect(decrypt(plan.authorization!.authorizationCodeEnc)).toMatch(/^AUTH_mock/);

    const txn = await db.transaction.findUniqueOrThrow({ where: { paystackRef: p.reference }, include: { ledger: true } });
    expect(txn).toMatchObject({ status: 'SUCCESS', planId: plan.id, installmentId: plan.installments[0].id, channel: 'card' });
    expect(txn.paystackFeeKobo).toBeGreaterThan(0n);
    expect(txn.pvFeeKobo).toBeGreaterThan(0n);
    expect(txn.paystackFeeKobo + txn.pvFeeKobo + txn.merchantNetKobo).toBe(txn.amountKobo);
    expect(txn.ledger.reduce((a, l) => a + l.amountKobo, 0n)).toBe(0n);
    expect(JSON.stringify(txn.raw)).not.toContain('authorization_code');

    expect(session.status).toBe('COMPLETED');
    const emails = await db.notification.findMany({ where: { planId: plan.id } });
    expect(emails.map((e) => e.template).sort()).toEqual(['customer_payment_receipt', 'customer_plan_created', 'merchant_new_plan']);
    expect(emails.every((e) => e.status === 'sent')).toBe(true);

    const events = await db.webhookEventIn.findMany({ where: { payload: { path: ['data', 'reference'], equals: p.reference } } });
    expect(events).toHaveLength(1);
    expect(events[0].processedAt).not.toBeNull();
    expect(JSON.stringify(events[0].payload)).not.toContain('authorization_code');
  });

  it('handles the same webhook many times with exactly one plan', async () => {
    const p = await startPayment();
    const txn = await db.transaction.findUniqueOrThrow({ where: { paystackRef: p.reference } });
    const verified = await mockPayment({ reference: p.reference, outcome: 'success', amount: txn.amountKobo, currency: 'NGN', email: p.buyer.email, pvFee: txn.pvFeeKobo, subaccount: 'ACCT_testshop' });
    const body = JSON.stringify({ event: 'charge.success', data: verified });
    for (let i = 0; i < 5; i++) expect((await webhook(body, signWebhook('TEST', body))).status).toBe(200);

    const plans = await db.plan.findMany({ where: { checkoutId: p.id } });
    expect(plans).toHaveLength(1);
    expect(await db.webhookEventIn.count({ where: { dedupeKey: { contains: String(verified.id) } } })).toBe(1);
    expect(await db.notification.count({ where: { planId: plans[0].id } })).toBe(3);
  });

  it('refuses a webhook with a bad signature and stores nothing', async () => {
    const p = await startPayment();
    const body = JSON.stringify({ event: 'charge.success', data: { id: 99_000 + n, reference: p.reference, amount: 1 } });
    const res = await webhook(body, 'f'.repeat(128));
    expect(res.status).toBe(401);
    expect((await webhook(body, '')).status).toBe(401);
    // signed for live, sent to test
    expect((await webhook(body, signWebhook('LIVE', body))).status).toBe(401);
    expect(await db.webhookEventIn.count({ where: { dedupeKey: { contains: String(99_000 + n) } } })).toBe(0);
    expect((await db.checkoutSession.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('PAYMENT_PENDING');
  });

  it('confirms from the checkout page when no webhook arrives', async () => {
    const p = await startPayment();
    const txn = await db.transaction.findUniqueOrThrow({ where: { paystackRef: p.reference } });
    await mockPayment({ reference: p.reference, outcome: 'success', amount: txn.amountKobo, currency: 'NGN', email: p.buyer.email, pvFee: txn.pvFeeKobo, subaccount: 'ACCT_testshop' });
    expect((await status(p.id)).body.status).toBe('PAYMENT_PENDING'); // no reference: just reads
    const st = await status(p.id, p.reference);
    expect(st.body).toMatchObject({ status: 'COMPLETED', planId: expect.any(String) });
  });

  it('records a declined card and lets the buyer try again', async () => {
    const p = await startPayment();
    expect((await post(`/v1/sandbox/mock-pay/${p.reference}`, { outcome: 'failed' })).status).toBe(200);
    const st = await status(p.id, p.reference);
    expect(st.body).toMatchObject({ status: 'PAYMENT_PENDING', planId: null, payment: { status: 'FAILED', message: expect.stringContaining('No money was taken') } });

    const again = await p.pay();
    await post(`/v1/sandbox/mock-pay/${again}`, { outcome: 'success' });
    expect((await status(p.id, again)).body.status).toBe('COMPLETED');
  });

  it('flags a payment whose amount is wrong and makes no plan', async () => {
    const p = await startPayment();
    const txn = await db.transaction.findUniqueOrThrow({ where: { paystackRef: p.reference } });
    await mockPayment({ reference: p.reference, outcome: 'success', amount: txn.amountKobo - 100n, currency: 'NGN', email: p.buyer.email, pvFee: txn.pvFeeKobo, subaccount: 'ACCT_testshop' });
    const st = await status(p.id, p.reference);
    expect(st.body).toMatchObject({ status: 'PAYMENT_PENDING', planId: null, payment: { status: 'REVIEW' } });
    const after = await db.transaction.findUniqueOrThrow({ where: { id: txn.id } });
    expect(after).toMatchObject({ status: 'PENDING', needsReview: true });
    expect(after.reviewNote).toContain('amount');
    expect(await db.plan.count({ where: { checkoutId: p.id } })).toBe(0);
  });

  it('flags a payment sent to another store', async () => {
    const p = await startPayment();
    const txn = await db.transaction.findUniqueOrThrow({ where: { paystackRef: p.reference } });
    await mockPayment({ reference: p.reference, outcome: 'success', amount: txn.amountKobo, currency: 'NGN', email: p.buyer.email, pvFee: txn.pvFeeKobo, subaccount: 'ACCT_someoneelse' });
    expect((await status(p.id, p.reference)).body.payment.status).toBe('REVIEW');
    expect(await db.plan.count({ where: { checkoutId: p.id } })).toBe(0);
  });

  it('keeps one plan when a buyer pays twice, and flags the second payment for a refund', async () => {
    const p = await startPayment();
    const second = await p.pay();
    await post(`/v1/sandbox/mock-pay/${p.reference}`, { outcome: 'success' });
    // the second payment page was still open, and the buyer paid there too
    const txn2 = await db.transaction.findUniqueOrThrow({ where: { paystackRef: second } });
    const v = await mockPayment({ reference: second, outcome: 'success', amount: txn2.amountKobo, currency: 'NGN', email: p.buyer.email, pvFee: txn2.pvFeeKobo, subaccount: 'ACCT_testshop' });
    const body = JSON.stringify({ event: 'charge.success', data: v });
    expect((await webhook(body, signWebhook('TEST', body))).status).toBe(200);

    expect(await db.plan.count({ where: { checkoutId: p.id } })).toBe(1);
    const flagged = await db.transaction.findUniqueOrThrow({ where: { id: txn2.id }, include: { ledger: true } });
    expect(flagged).toMatchObject({ status: 'SUCCESS', needsReview: true });
    expect(flagged.reviewNote).toContain('Refund');
    expect(flagged.ledger.reduce((a, l) => a + l.amountKobo, 0n)).toBe(0n);
  });

  it('ignores events for payments that are not ours', async () => {
    const body = JSON.stringify({ event: 'charge.success', data: { id: 777_000 + n, reference: 'T123456789', amount: 5000 } });
    expect((await webhook(body, signWebhook('TEST', body))).status).toBe(200);
    const ev = await db.webhookEventIn.findFirstOrThrow({ where: { dedupeKey: `TEST:charge.success:${777_000 + n}` } });
    expect(ev.processedAt).not.toBeNull();
    expect(ev.error).toBeNull();
  });

  it('only lets the mock pay page finish a pending payment', async () => {
    const p = await startPayment();
    await post(`/v1/sandbox/mock-pay/${p.reference}`, { outcome: 'success' });
    const again = await post(`/v1/sandbox/mock-pay/${p.reference}`, { outcome: 'success' });
    expect(again.status).toBe(409);
    expect((await post('/v1/sandbox/mock-pay/pv_fi_nothinghere1', { outcome: 'success' })).status).toBe(404);
  });
});
```
