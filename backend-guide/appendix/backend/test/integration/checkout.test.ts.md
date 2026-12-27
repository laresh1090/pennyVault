# backend/test/integration/checkout.test.ts

Copy this file to `project/backend/test/integration/checkout.test.ts`. 200 lines. Generated from the real code: do not edit here.

```ts
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db';
import { redis } from '../../src/redis';
import { startDemoShop, type DemoShop } from '../../../demo-shop/server.mjs';
import { app, json, signUpMerchant, type TestMerchant } from './helpers';

let shop: DemoShop;
let m: TestMerchant;
let key: string;

const RULES = {
  allowedTenures: [3, 6],
  markupBpsByTenure: { '3': 500, '6': 1000 },
  minFirstPaymentBps: 0,
  feePaidBy: 'MERCHANT',
  releasePolicy: 'ON_FIRST_PAYMENT',
  graceDays: 14,
  discovery: 'AUTO',
};

const BUYER = { firstName: 'Ada', lastName: 'Buyer', email: 'ada.buyer@example.com', phone: '08031234567' };

async function clearLimits() {
  const keys = await redis.keys('rl:*');
  const cool = await redis.keys('otp:co:cool:*');
  if (keys.length || cool.length) await redis.del(...keys, ...cool);
}

/** A fresh checkout for the TV, as the widget on the demo shop would create it. */
async function newSession(): Promise<{ id: string; hash: (tenure: number) => Promise<string> }> {
  const res = await request(app)
    .post(`/v1/checkout/sessions?key=${key}`)
    .set('Origin', shop.origin)
    .set('Content-Type', 'application/json')
    .send({ pageUrl: `${shop.origin}/products/smart-tv-55` });
  expect(res.status).toBe(201);
  const id = res.body.sessionId as string;
  const hash = async (tenure: number) => (await request(app).get(`/v1/checkout/sessions/${id}?tenure=${tenure}`)).body.agreement.hash as string;
  return { id, hash };
}

const post = (path: string, body: object, token?: string) => {
  const r = request(app).post(path).set('Content-Type', 'application/json');
  return (token ? r.set('X-Checkout-Token', token) : r).send(body);
};

async function startAndVerify() {
  const s = await newSession();
  const agreementHash = await s.hash(6);
  const started = await post(`/v1/checkout/sessions/${s.id}/start`, { tenure: 6, agreementHash, ...BUYER });
  expect(started.status).toBe(200);
  const verified = await post(`/v1/checkout/sessions/${s.id}/verify`, { code: started.body.testCode });
  expect(verified.status).toBe(200);
  return { ...s, agreementHash, token: verified.body.token as string };
}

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

describe('checkout: details and code', () => {
  it('emails a code, and in test mode shows it on the page', async () => {
    const s = await newSession();
    const res = await post(`/v1/checkout/sessions/${s.id}/start`, { tenure: 6, agreementHash: await s.hash(6), ...BUYER });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ sentTo: 'ad•••@example.com', resendAfter: 30 });
    expect(res.body.testCode).toMatch(/^\d{6}$/);
    const sent = await db.notification.findFirst({ where: { to: BUYER.email, template: 'customer_otp' }, orderBy: { createdAt: 'desc' } });
    expect(sent?.data).toMatchObject({ code: res.body.testCode, store: expect.any(String) });
    const row = await db.checkoutSession.findUniqueOrThrow({ where: { id: s.id } });
    expect(row).toMatchObject({ tenure: 6, status: 'OPEN' });
    expect(row.customerDraft).toMatchObject({ email: BUYER.email, phone: '2348031234567' });
  });

  it('refuses an agreement the buyer was not shown', async () => {
    const s = await newSession();
    const res = await post(`/v1/checkout/sessions/${s.id}/start`, { tenure: 6, agreementHash: await s.hash(3), ...BUYER });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('agreement_changed');
  });

  it('checks the details', async () => {
    const s = await newSession();
    const res = await post(`/v1/checkout/sessions/${s.id}/start`, { tenure: 6, agreementHash: await s.hash(6), ...BUYER, email: 'nope', phone: '12' });
    expect(res.status).toBe(400);
    const plan = await post(`/v1/checkout/sessions/${s.id}/start`, { tenure: 12, agreementHash: await s.hash(6), ...BUYER });
    expect(plan.body.error.code).toBe('plan_unavailable');
  });

  it('makes the buyer wait before another code', async () => {
    const s = await newSession();
    await post(`/v1/checkout/sessions/${s.id}/start`, { tenure: 6, agreementHash: await s.hash(6), ...BUYER });
    const again = await post(`/v1/checkout/sessions/${s.id}/resend`, {});
    expect(again.status).toBe(429);
    expect(again.body.error.code).toBe('otp_wait');
    await redis.del(`otp:co:cool:${s.id}`);
    expect((await post(`/v1/checkout/sessions/${s.id}/resend`, {})).status).toBe(200);
  });

  it('limits codes per email', async () => {
    const email = 'many.codes@example.com';
    for (let i = 0; i < 3; i++) {
      const s = await newSession();
      expect((await post(`/v1/checkout/sessions/${s.id}/start`, { tenure: 6, agreementHash: await s.hash(6), ...BUYER, email })).status).toBe(200);
    }
    const s = await newSession();
    expect((await post(`/v1/checkout/sessions/${s.id}/start`, { tenure: 6, agreementHash: await s.hash(6), ...BUYER, email })).status).toBe(429);
  });

  it('closes the checkout after 5 wrong codes', async () => {
    const s = await newSession();
    const started = await post(`/v1/checkout/sessions/${s.id}/start`, { tenure: 6, agreementHash: await s.hash(6), ...BUYER });
    const wrong = started.body.testCode === '000000' ? '111111' : '000000';
    for (let left = 4; left >= 1; left--) {
      const r = await post(`/v1/checkout/sessions/${s.id}/verify`, { code: wrong });
      expect(r.status).toBe(400);
      expect(r.body.error.details).toEqual({ attemptsLeft: left });
    }
    const locked = await post(`/v1/checkout/sessions/${s.id}/verify`, { code: wrong });
    expect(locked.status).toBe(423);
    // even the right code no longer works
    expect((await post(`/v1/checkout/sessions/${s.id}/verify`, { code: started.body.testCode })).status).toBe(410);
    expect((await request(app).get(`/v1/checkout/sessions/${s.id}/status`)).body.status).toBe('EXPIRED');
  });

  it('a right code makes a customer and gives a one-off token', async () => {
    const s = await startAndVerify();
    expect(s.token.length).toBeGreaterThan(30);
    const row = await db.checkoutSession.findUniqueOrThrow({ where: { id: s.id }, include: { customer: true } });
    expect(row.status).toBe('VERIFIED');
    expect(row.customer).toMatchObject({ email: BUYER.email, firstName: 'Ada', mode: 'TEST' });
    expect(row.customer?.emailVerifiedAt).toBeTruthy();
    expect(row.checkoutTokenHash).not.toContain(s.token);
    // the page reopens on the chosen plan
    expect((await request(app).get(`/v1/checkout/sessions/${s.id}`)).body.tenure).toBe(6);
  });
});

describe('checkout: paying', () => {
  it('needs the token from the code', async () => {
    const s = await startAndVerify();
    const res = await post(`/v1/checkout/sessions/${s.id}/pay`, { agreementHash: s.agreementHash, autopay: true }, 'wrong-token');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('not_verified');
  });

  it('needs the autopay permission', async () => {
    const s = await startAndVerify();
    const res = await post(`/v1/checkout/sessions/${s.id}/pay`, { agreementHash: s.agreementHash, autopay: false }, s.token);
    expect(res.status).toBe(400);
  });

  it('records consent and a pending first payment, then sends the buyer to pay', async () => {
    const s = await startAndVerify();
    const res = await post(`/v1/checkout/sessions/${s.id}/pay`, { agreementHash: s.agreementHash, autopay: true }, s.token);
    expect(res.status).toBe(200);
    expect(res.body.reference).toMatch(/^pv_fi_/);
    expect(res.body.authorizationUrl).toContain(`/sandbox/mock-pay/${res.body.reference}`);

    const row = await db.checkoutSession.findUniqueOrThrow({ where: { id: s.id } });
    expect(row.status).toBe('PAYMENT_PENDING');
    expect(row.consent).toMatchObject({ agreementHash: s.agreementHash, autopay: true, tenure: 6 });
    const quote = row.quote as { schedule: { chargeKobo: string }[] };
    const txn = await db.transaction.findUniqueOrThrow({ where: { paystackRef: res.body.reference } });
    expect(txn).toMatchObject({ kind: 'FIRST_INSTALLMENT', status: 'PENDING', checkoutId: s.id, customerId: row.customerId });
    expect(txn.amountKobo.toString()).toBe(quote.schedule[0].chargeKobo);

    // trying again (e.g. after cancelling on the payment page) starts a new payment
    const retry = await post(`/v1/checkout/sessions/${s.id}/pay`, { agreementHash: s.agreementHash, autopay: true }, s.token);
    expect(retry.status).toBe(200);
    expect(retry.body.reference).not.toBe(res.body.reference);
    expect((await request(app).get(`/v1/checkout/sessions/${s.id}/status`)).body).toEqual({ status: 'PAYMENT_PENDING', planId: null, payment: null });
  });

  it("won't take payment for a store without payouts set up", async () => {
    await db.merchant.update({ where: { id: m.merchantId }, data: { paystackSubaccountTest: null } });
    try {
      const s = await startAndVerify();
      const res = await post(`/v1/checkout/sessions/${s.id}/pay`, { agreementHash: s.agreementHash, autopay: true }, s.token);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('store_not_ready');
    } finally {
      await db.merchant.update({ where: { id: m.merchantId }, data: { paystackSubaccountTest: 'ACCT_testshop' } });
    }
  });
});
```
