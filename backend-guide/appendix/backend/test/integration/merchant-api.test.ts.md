# backend/test/integration/merchant-api.test.ts

Copy this file to `project/backend/test/integration/merchant-api.test.ts`. 506 lines. Generated from the real code: do not edit here.

```ts
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db';
import { redis } from '../../src/redis';
import { emitPlanEvent, runWebhookRetries } from '../../src/services/merchant-webhooks';
import { verifySignature } from '../../src/services/webhook-rules';
import { startDemoShop, type DemoShop } from '../../../demo-shop/server.mjs';
import { app, json, signUpMerchant, type TestMerchant } from './helpers';

/*
 * M9: the merchant server API (secret key) and webhooks to merchants, end to end with mock
 * Paystack and a real HTTP server standing in for the merchant's webhook endpoint.
 */

let shop: DemoShop;
let n = 0;

const RULES = {
  allowedTenures: [3, 6],
  markupBpsByTenure: { '3': 500, '6': 1000 },
  minFirstPaymentBps: 0,
  feePaidBy: 'MERCHANT',
  releasePolicy: 'MERCHANT_DECIDES',
  earlyPayoffDiscountBps: 1000,
  graceDays: 0,
  retryDays: [1, 3],
  reminderDaysBefore: [3, 1],
  discovery: 'AUTO',
  minPriceKobo: '100000',
};

// ---------------------------------------------------------------- a merchant's webhook receiver

interface Received {
  headers: http.IncomingHttpHeaders;
  body: string;
  json: { id: string; type: string; mode: string; data: Record<string, any> };
}

const receiver = {
  server: null as http.Server | null,
  url: '',
  got: [] as Received[],
  status: 200,
};

function startReceiver(): Promise<void> {
  return new Promise((resolve) => {
    receiver.server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        receiver.got.push({ headers: req.headers, body, json: JSON.parse(body) });
        res.writeHead(receiver.status, { 'Content-Type': 'text/plain' });
        res.end(receiver.status < 300 ? 'ok' : 'boom');
      });
    });
    receiver.server.listen(0, '127.0.0.1', () => {
      receiver.url = `http://localhost:${(receiver.server!.address() as AddressInfo).port}/hooks`;
      resolve();
    });
  });
}

const types = () => receiver.got.map((g) => g.json.type);

// ---------------------------------------------------------------- stores and buyers

interface Store {
  m: TestMerchant;
  publicKey: string;
  secretKey: string;
}

async function clearLimits() {
  const keys = [...(await redis.keys('rl:*')), ...(await redis.keys('otp:co:*')), ...(await redis.keys('confirm:*'))];
  if (keys.length) await redis.del(...keys);
}

async function setupStore(rules: object = {}): Promise<Store> {
  const m = await signUpMerchant();
  expect((await json.put(m.agent, '/v1/merchant/rules', { ...RULES, ...rules })).status).toBe(200);
  expect((await json.put(m.agent, '/v1/merchant/domains', { domains: [shop.origin] })).status).toBe(200);
  const keys = (await json.post(m.agent, '/v1/merchant/keys/roll', { mode: 'test' })).body;
  await db.merchant.update({ where: { id: m.merchantId }, data: { paystackSubaccountTest: `ACCT_api${m.merchantId.slice(-6)}` } });
  return { m, publicKey: keys.publicKey, secretKey: keys.secretKey };
}

const api = (s: Store) => ({
  get: (path: string) => request(app).get(path).set('Authorization', `Bearer ${s.secretKey}`),
  post: (path: string, body?: object) => {
    const r = request(app).post(path).set('Authorization', `Bearer ${s.secretKey}`);
    return body ? r.set('Content-Type', 'application/json').send(body) : r;
  },
});

const post = (path: string, body: object, headers: Record<string, string> = {}) => request(app).post(path).set('Content-Type', 'application/json').set(headers).send(body);

/** A buyer goes through checkout for a session id and pays the first installment (mock Paystack). */
async function payCheckout(sessionId: string, tenure = 3) {
  await clearLimits();
  const agreementHash = (await request(app).get(`/v1/checkout/sessions/${sessionId}?tenure=${tenure}`)).body.agreement.hash as string;
  const email = `ada.api${++n}.${Date.now()}@example.com`;
  const started = await post(`/v1/checkout/sessions/${sessionId}/start`, { tenure, agreementHash, firstName: 'Ada', lastName: 'Api', email, phone: '08031234567' });
  expect(started.status).toBe(200);
  const token = (await post(`/v1/checkout/sessions/${sessionId}/verify`, { code: started.body.testCode })).body.token as string;
  const pay = await post(`/v1/checkout/sessions/${sessionId}/pay`, { agreementHash, autopay: true }, { 'X-Checkout-Token': token });
  expect((await post(`/v1/sandbox/mock-pay/${pay.body.reference}`, { outcome: 'success' })).status).toBe(200);
  const st = await request(app).get(`/v1/checkout/sessions/${sessionId}/status?reference=${pay.body.reference}`);
  expect(st.body.planId).toBeTruthy();
  return { planId: st.body.planId as string, email };
}

/** A plan bought through a server-made session. */
async function buyViaServer(s: Store, merchantRef = `ORDER-${++n}`, priceKobo = '24000000') {
  const made = await api(s).post('/v1/sessions', { item: { name: 'Solar inverter 5kVA', priceKobo }, merchantRef, returnUrl: 'https://shop.example/thanks' });
  expect(made.status).toBe(201);
  return { ...(await payCheckout(made.body.id)), sessionId: made.body.id as string, merchantRef };
}

async function addEndpoint(s: Store, body: object = {}) {
  const res = await json.post(s.m.agent, '/v1/merchant/webhooks', { url: receiver.url, ...body });
  expect(res.status).toBe(201);
  return { id: res.body.endpoint.id as string, secret: res.body.secret as string };
}

const sim = (s: Store, planId: string, action: string) => json.post(s.m.agent, '/v1/merchant/sandbox/simulate', { planId, action });

let a: Store;
let b: Store;

beforeAll(async () => {
  shop = await startDemoShop({ port: 0 });
  await startReceiver();
  a = await setupStore();
  b = await setupStore();
});

beforeEach(async () => {
  await clearLimits();
  receiver.got = [];
  receiver.status = 200;
});

afterAll(async () => {
  await shop.close();
  await new Promise((r) => receiver.server!.close(r));
  await db.$disconnect();
});

// ==================================================================== server API

describe('secret key', () => {
  it('is required, must be current and secret, and is never for browsers', async () => {
    expect((await request(app).get('/v1/plans')).status).toBe(401);
    expect((await request(app).get('/v1/plans').set('Authorization', `Bearer ${a.publicKey}`)).body.error.code).toBe('invalid_key');
    expect((await request(app).get('/v1/plans').set('Authorization', 'Bearer sk_test_AAAAAAAAAAAAAAAAAAAAAAAAAAAA')).status).toBe(401);
    const ok = await api(a).get('/v1/plans').set('Origin', shop.origin);
    expect(ok.status).toBe(200);
    expect(ok.headers['access-control-allow-origin']).toBeUndefined();

    // rolled keys stop at once
    const fresh = await setupStore();
    const old = fresh.secretKey;
    const rolled = (await json.post(fresh.m.agent, '/v1/merchant/keys/roll', { mode: 'test' })).body.secretKey as string;
    expect((await request(app).get('/v1/plans').set('Authorization', `Bearer ${old}`)).status).toBe(401);
    expect((await request(app).get('/v1/plans').set('Authorization', `Bearer ${rolled}`)).status).toBe(200);
  });
});

describe('POST /v1/sessions', () => {
  it('makes a checkout at the price the server sets, and checks it like any other', async () => {
    const res = await api(a).post('/v1/sessions', { item: { name: 'Toyota Corolla 2019', priceKobo: 1_250_000_000 }, merchantRef: 'CAR-1029', returnUrl: 'myapp://pennyvault/done' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ object: 'checkout_session', status: 'OPEN', mode: 'test', merchantRef: 'CAR-1029', returnUrl: 'myapp://pennyvault/done' });
    expect(res.body.item).toMatchObject({ name: 'Toyota Corolla 2019', priceKobo: '1250000000', currency: 'NGN' });
    expect(res.body.checkoutUrl).toMatch(new RegExp(`/checkout/${res.body.id}$`));
    expect(res.body.plans.map((p: { tenure: number }) => p.tenure)).toEqual([3, 6]);

    // the checkout page shows it, with the app link to go back to
    const page = await request(app).get(`/v1/checkout/sessions/${res.body.id}`);
    expect(page.body.session).toMatchObject({ itemName: 'Toyota Corolla 2019', priceKobo: '1250000000', priceFromPage: false, returnUrl: 'myapp://pennyvault/done', pageUrl: null });

    const st = await api(a).get(`/v1/sessions/${res.body.id}`);
    expect(st.body).toMatchObject({ id: res.body.id, status: 'OPEN', planId: null });
    // another store can't see it
    expect((await api(b).get(`/v1/sessions/${res.body.id}`)).status).toBe(404);
  });

  it('takes a catalog item by SKU', async () => {
    expect((await json.post(a.m.agent, '/v1/merchant/catalog', { name: 'Deep freezer', sku: 'FRZ-1', priceKobo: '45000000' })).status).toBe(201);
    const res = await api(a).post('/v1/sessions', { product: 'FRZ-1' });
    expect(res.status).toBe(201);
    expect(res.body.item).toMatchObject({ name: 'Deep freezer', priceKobo: '45000000' });
    expect((await api(a).post('/v1/sessions', { product: 'NOPE-9' })).body.error.code).toBe('unknown_product');
  });

  it('refuses bad input', async () => {
    const bad = async (body: object) => (await api(a).post('/v1/sessions', body)).status;
    expect(await bad({})).toBe(400);
    expect(await bad({ product: 'FRZ-1', item: { name: 'X', priceKobo: '100000' } })).toBe(400);
    expect(await bad({ item: { name: 'X', priceKobo: '-5' } })).toBe(400);
    expect(await bad({ item: { name: 'X', priceKobo: 0 } })).toBe(400);
    expect(await bad({ item: { name: 'X', priceKobo: '100000' }, returnUrl: 'javascript:alert(1)' })).toBe(400);
    expect(await bad({ item: { name: 'X', priceKobo: '100000' }, returnUrl: 'data:text/html,hi' })).toBe(400);
    expect(await bad({ item: { name: 'X', priceKobo: '100000' }, expiresInMinutes: 2 })).toBe(400);
    // the store's own limits still apply
    const cheap = await api(a).post('/v1/sessions', { item: { name: 'Socks', priceKobo: '50000' } });
    expect(cheap.status).toBe(422);
    expect(cheap.body.error.code).toBe('price_below_minimum');
  });

  it('is the only way to sell for a "server sessions only" store, also with the button', async () => {
    const s = await setupStore({ priceSource: 'SERVER_SESSION' });
    const widget = (path: string, body: object) => request(app).post(`${path}?key=${s.publicKey}`).set('Origin', shop.origin).set('Content-Type', 'application/json').send(body);

    // a page can't start a checkout...
    expect((await widget('/v1/widget/resolve', { pageUrl: `${shop.origin}/products/smart-tv-55` })).body.reason).toBe('server_sessions_only');
    // ...but a button for the server's session works
    const made = await api(s).post('/v1/sessions', { item: { name: 'Generator', priceKobo: '35000000' } });
    const button = await widget(`/v1/widget/session/${made.body.id}`, { pageUrl: `${shop.origin}/cart` });
    expect(button.body).toMatchObject({ available: true, item: { name: 'Generator', priceKobo: '35000000', source: 'server' }, checkoutUrl: made.body.checkoutUrl });
    expect(button.body.from.tenure).toBe(6);
    // the page it is on is where the checkout overlay talks to
    expect((await request(app).get(`/v1/checkout/sessions/${made.body.id}`)).body.session.pageUrl).toBe(`${shop.origin}/cart`);

    // another store's session, or a finished one: no button
    const theirs = await api(a).post('/v1/sessions', { item: { name: 'X', priceKobo: '35000000' } });
    expect((await widget(`/v1/widget/session/${theirs.body.id}`, { pageUrl: `${shop.origin}/cart` })).body.reason).toBe('unknown_session');
    await db.checkoutSession.update({ where: { id: made.body.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await widget(`/v1/widget/session/${made.body.id}`, { pageUrl: `${shop.origin}/cart` })).body.reason).toBe('session_closed');
    expect((await api(s).get(`/v1/sessions/${made.body.id}`)).body.status).toBe('EXPIRED');
  });
});

describe('plans', () => {
  it('finds a plan by the order id, reads it and releases the item', async () => {
    const bought = await buyViaServer(a, 'ORDER-77');
    const st = await api(a).get(`/v1/sessions/${bought.sessionId}`);
    expect(st.body).toMatchObject({ status: 'COMPLETED', planId: bought.planId, tenure: 3 });

    const found = await api(a).get('/v1/plans?merchantRef=ORDER-77');
    expect(found.body.object).toBe('list');
    expect(found.body.data).toHaveLength(1);
    const p = found.body.data[0];
    expect(p).toMatchObject({
      id: bought.planId,
      object: 'plan',
      mode: 'test',
      status: 'ACTIVE',
      merchantRef: 'ORDER-77',
      sessionId: bought.sessionId,
      currency: 'NGN',
      tenure: 3,
      paidCount: 1,
      release: { policy: 'MERCHANT_DECIDES', status: 'NOT_RELEASED' },
      customer: { firstName: 'Ada', email: bought.email },
    });
    expect(p.item).toMatchObject({ name: 'Solar inverter 5kVA', priceKobo: '24000000', priceFromPage: false });
    expect(p.installments).toHaveLength(3);
    expect(BigInt(p.amountPaidKobo) + BigInt(p.remainingKobo)).toBe(BigInt(p.totalKobo));
    expect((await api(a).get(`/v1/plans/${bought.planId}`)).body).toEqual(p);

    // another store: not found, and not in its list
    expect((await api(b).get(`/v1/plans/${bought.planId}`)).status).toBe(404);
    expect((await api(b).get('/v1/plans?merchantRef=ORDER-77')).body.data).toHaveLength(0);

    const released = await api(a).post(`/v1/plans/${bought.planId}/release`);
    expect(released.status).toBe(200);
    expect(released.body.release.status).toBe('RELEASED');
    expect((await api(a).post(`/v1/plans/${bought.planId}/release`)).body.error.code).toBe('already_released');
    const log = await db.auditLog.findFirst({ where: { targetId: bought.planId, action: 'plan.released' } });
    expect(log).toMatchObject({ actorType: 'API_KEY' });
    expect((await api(b).post(`/v1/plans/${bought.planId}/release`)).status).toBe(404);
  });

  it('lists newest first, a page at a time', async () => {
    const s = await setupStore();
    const first = await buyViaServer(s);
    const second = await buyViaServer(s);
    const page1 = await api(s).get('/v1/plans?limit=1');
    expect(page1.body.data.map((p: { id: string }) => p.id)).toEqual([second.planId]);
    expect(page1.body.hasMore).toBe(true);
    const page2 = await api(s).get(`/v1/plans?limit=1&startingAfter=${second.planId}`);
    expect(page2.body.data.map((p: { id: string }) => p.id)).toEqual([first.planId]);
    expect(page2.body.hasMore).toBe(false);
    expect((await api(s).get('/v1/plans?status=CANCELLED')).body.data).toHaveLength(0);
    expect((await api(s).get(`/v1/plans?startingAfter=${first.planId}x`)).status).toBe(400);
    expect((await api(s).get('/v1/plans?limit=500')).status).toBe(400);
  });
});

// ==================================================================== webhooks

describe('webhook endpoints', () => {
  it('are added, changed, revealed, rolled and removed, per store', async () => {
    const s = await setupStore();
    const list0 = await s.m.agent.get('/v1/merchant/webhooks');
    expect(list0.body).toMatchObject({ endpoints: [], max: 5 });
    expect(list0.body.events).toContain('plan.paid_off');

    const made = await json.post(s.m.agent, '/v1/merchant/webhooks', { url: receiver.url, description: 'ERP', events: ['payment.failed'] });
    expect(made.status).toBe(201);
    expect(made.body.secret).toMatch(/^whsec_[A-Za-z0-9]{32}$/);
    expect(made.body.endpoint).toMatchObject({ url: receiver.url, description: 'ERP', events: ['payment.failed'], active: true });
    const id = made.body.endpoint.id as string;
    // the secret is stored encrypted
    expect((await db.webhookEndpoint.findUniqueOrThrow({ where: { id } })).secretEnc).not.toContain(made.body.secret);
    expect((await s.m.agent.get(`/v1/merchant/webhooks/${id}/secret`)).body.secret).toBe(made.body.secret);

    const rolled = await json.post(s.m.agent, `/v1/merchant/webhooks/${id}/roll-secret`, {});
    expect(rolled.body.secret).not.toBe(made.body.secret);
    expect((await s.m.agent.get(`/v1/merchant/webhooks/${id}/secret`)).body.secret).toBe(rolled.body.secret);

    const changed = await s.m.agent.patch(`/v1/merchant/webhooks/${id}`).set('Content-Type', 'application/json').send({ events: [], active: false });
    expect(changed.body.endpoint).toMatchObject({ events: [], active: false });

    // bad addresses and events
    const bad = async (body: object) => (await json.post(s.m.agent, '/v1/merchant/webhooks', body)).status;
    expect(await bad({ url: 'http://shop.example/hooks' })).toBe(400);
    expect(await bad({ url: 'ftp://shop.example/hooks' })).toBe(400);
    expect(await bad({ url: receiver.url, events: ['plan.deleted'] })).toBe(400);

    // another store can't touch it
    expect((await a.m.agent.get(`/v1/merchant/webhooks/${id}/secret`)).status).toBe(404);
    expect((await json.del(a.m.agent, `/v1/merchant/webhooks/${id}`)).status).toBe(404);

    // at most 5
    for (let i = 0; i < 4; i++) expect(await bad({ url: `${receiver.url}?n=${i}` })).toBe(201);
    expect((await json.post(s.m.agent, '/v1/merchant/webhooks', { url: receiver.url })).body.error.code).toBe('too_many_endpoints');

    expect((await json.del(s.m.agent, `/v1/merchant/webhooks/${id}`)).status).toBe(200);
    expect((await s.m.agent.get('/v1/merchant/webhooks')).body.endpoints).toHaveLength(4);
  });

  it('"send test" sends a signed webhook.test at once, without retries', async () => {
    const s = await setupStore();
    const ep = await addEndpoint(s);
    const sent = await json.post(s.m.agent, `/v1/merchant/webhooks/${ep.id}/test`, {});
    expect(sent.body.delivery).toMatchObject({ event: 'webhook.test', status: 'delivered', attempts: 1, responseCode: 200, error: null });
    expect(receiver.got).toHaveLength(1);
    const g = receiver.got[0];
    expect(g.json).toMatchObject({ type: 'webhook.test', mode: 'test', object: 'event' });
    expect(g.headers['x-pennyvault-event']).toBe('webhook.test');
    expect(verifySignature(ep.secret, g.body, String(g.headers['x-pennyvault-signature']), new Date())).toBe(true);

    receiver.status = 500;
    const failed = await json.post(s.m.agent, `/v1/merchant/webhooks/${ep.id}/test`, {});
    expect(failed.body.delivery).toMatchObject({ status: 'failed', responseCode: 500, error: 'Answered 500: boom', nextAttemptAt: null });

    // redeliver from the log once the endpoint works again
    receiver.status = 200;
    const again = await json.post(s.m.agent, `/v1/merchant/webhooks/deliveries/${failed.body.delivery.id}/redeliver`, {});
    expect(again.body.delivery).toMatchObject({ status: 'delivered', attempts: 2 });
    const log = await s.m.agent.get(`/v1/merchant/webhooks/${ep.id}/deliveries`);
    expect(log.body.deliveries).toHaveLength(2);
    expect((await s.m.agent.get(`/v1/merchant/webhooks/${ep.id}/deliveries?status=failed`)).body.deliveries).toHaveLength(0);
    expect((await a.m.agent.get(`/v1/merchant/webhooks/deliveries/${failed.body.delivery.id}`)).status).toBe(404);
    const one = await s.m.agent.get(`/v1/merchant/webhooks/deliveries/${failed.body.delivery.id}`);
    expect(one.body.delivery.payload.type).toBe('webhook.test');
  });
});

describe('events', () => {
  it('a new plan sends plan.created and payment.succeeded, signed, once', async () => {
    const s = await setupStore();
    const ep = await addEndpoint(s);
    const only = await addEndpoint(s, { events: ['payment.failed'] });
    const bought = await buyViaServer(s, 'ORDER-WH-1');

    expect(types()).toEqual(['plan.created', 'payment.succeeded']);
    for (const g of receiver.got) {
      expect(verifySignature(ep.secret, g.body, String(g.headers['x-pennyvault-signature']), new Date())).toBe(true);
      expect(g.headers['x-pennyvault-event-id']).toBe(g.json.id);
      expect(g.json.mode).toBe('test');
    }
    const [created, paid] = receiver.got.map((g) => g.json);
    expect(created.data.plan).toMatchObject({ id: bought.planId, merchantRef: 'ORDER-WH-1', status: 'ACTIVE' });
    // the same plan object as the API
    expect(created.data.plan).toEqual((await api(s).get(`/v1/plans/${bought.planId}`)).body);
    expect(paid.data.payment).toMatchObject({ object: 'payment', kind: 'FIRST_INSTALLMENT', status: 'SUCCESS', sequence: 1, currency: 'NGN' });
    expect(paid.data.plan.id).toBe(bought.planId);

    // the payment.failed-only endpoint got nothing
    expect(await db.webhookDelivery.count({ where: { endpointId: only.id } })).toBe(0);
    // the same event again (a retried job) is not sent again
    await emitPlanEvent('plan.created', { id: bought.planId, merchantId: s.m.merchantId, mode: 'TEST' });
    expect(receiver.got).toHaveLength(2);
    expect(await db.webhookDelivery.count({ where: { endpointId: ep.id } })).toBe(2);
  });

  it('monthly payments, a declined card and the last payment', async () => {
    const s = await setupStore();
    const bought = await buyViaServer(s);
    await addEndpoint(s);

    expect((await sim(s, bought.planId, 'fail_next')).status).toBe(200);
    await sim(s, bought.planId, 'pay_next');
    expect(types()).toEqual(['payment.failed']);
    expect(receiver.got[0].json.data.payment).toMatchObject({ kind: 'INSTALLMENT', status: 'FAILED', sequence: 2 });
    expect(receiver.got[0].json.data.payment.failureReason).toBeTruthy();

    receiver.got = [];
    expect((await sim(s, bought.planId, 'pay_next')).status).toBe(200);
    expect((await sim(s, bought.planId, 'pay_next')).status).toBe(200);
    expect(types()).toEqual(['payment.succeeded', 'payment.succeeded', 'plan.completed']);
    expect(receiver.got[2].json.data.plan).toMatchObject({ status: 'COMPLETED', paidCount: 3, remainingKobo: '0' });
  });

  it('pay off early, default and cancel', async () => {
    const s = await setupStore();
    await addEndpoint(s, { events: ['plan.paid_off', 'plan.defaulted', 'plan.cancelled'] });

    // paid off from the customer portal
    const one = await buyViaServer(s);
    const sent = await post('/v1/portal/auth/code', { email: one.email });
    const token = (await post('/v1/portal/auth/verify', { email: one.email, code: sent.body.testCode })).body.token as string;
    const pay = await post(`/v1/portal/plans/${one.planId}/pay`, { what: 'payoff' }, { Authorization: `Bearer ${token}` });
    expect((await post(`/v1/sandbox/mock-pay/${pay.body.reference}`, { outcome: 'success' })).status).toBe(200);
    expect(types()).toEqual(['plan.paid_off']);
    expect(receiver.got[0].json.data.plan.status).toBe('PAID_OFF');
    expect(BigInt(receiver.got[0].json.data.discountKobo)).toBeGreaterThan(0n);

    // late past the grace days (0 here)
    receiver.got = [];
    const two = await buyViaServer(s);
    expect((await sim(s, two.planId, 'mark_overdue')).status).toBe(200);
    expect(types()).toEqual(['plan.defaulted']);
    expect(receiver.got[0].json.data).toMatchObject({ plan: { id: two.planId, status: 'DEFAULTED' } });

    receiver.got = [];
    const cancelled = await json.post(s.m.agent, `/v1/merchant/plans/${two.planId}/cancel`, { reason: 'Item out of stock', refundKobo: '0' });
    expect(cancelled.status).toBe(200);
    expect(types()).toEqual(['plan.cancelled']);
    expect(receiver.got[0].json.data).toMatchObject({ plan: { status: 'CANCELLED' }, reason: 'Item out of stock', refundKobo: '0' });
  });

  it('a failing endpoint is tried again after 1m, 5m... and the event arrives when it is back', async () => {
    const s = await setupStore();
    const ep = await addEndpoint(s, { events: ['plan.created'] });
    receiver.status = 503;
    await buyViaServer(s);
    const d = await db.webhookDelivery.findFirstOrThrow({ where: { endpointId: ep.id } });
    expect(d).toMatchObject({ status: 'pending', attempt: 1, responseCode: 503 });
    const wait = (x: { nextAttemptAt: Date | null; updatedAt: Date }) => Math.round((x.nextAttemptAt!.getTime() - x.updatedAt.getTime()) / 60_000);
    expect(wait(d)).toBe(1);

    // (the retry run is for every store: only this delivery is checked)
    // not yet due: nothing happens
    await runWebhookRetries(new Date());
    expect(await db.webhookDelivery.findUniqueOrThrow({ where: { id: d.id } })).toMatchObject({ attempt: 1 });
    // due: the second try fails too, the next waits 5 minutes
    expect((await runWebhookRetries(new Date(Date.now() + 2 * 60_000))).queued).toBeGreaterThanOrEqual(1);
    const d2 = await db.webhookDelivery.findUniqueOrThrow({ where: { id: d.id } });
    expect(d2).toMatchObject({ status: 'pending', attempt: 2 });
    expect(wait(d2)).toBe(5);

    receiver.status = 200;
    await runWebhookRetries(new Date(Date.now() + 10 * 60_000));
    const d3 = await db.webhookDelivery.findUniqueOrThrow({ where: { id: d.id } });
    expect(d3).toMatchObject({ status: 'delivered', attempt: 3, responseCode: 200, nextAttemptAt: null });
    expect(d3.deliveredAt).toBeTruthy();
    // three tries, every one with the same event id
    expect(receiver.got.filter((g) => g.json.id === d.eventId)).toHaveLength(3);
  });

  it('gives up after the last retry, and a turned-off endpoint gets nothing more', async () => {
    const s = await setupStore();
    const ep = await addEndpoint(s, { events: ['plan.created'] });
    receiver.status = 500;
    await buyViaServer(s);
    const d = await db.webhookDelivery.findFirstOrThrow({ where: { endpointId: ep.id } });
    for (let i = 0; i < 6; i++) await runWebhookRetries(new Date(Date.now() + 3 * 86_400_000));
    expect(await db.webhookDelivery.findUniqueOrThrow({ where: { id: d.id } })).toMatchObject({ status: 'failed', attempt: 7, nextAttemptAt: null });
    const list = await s.m.agent.get('/v1/merchant/webhooks');
    expect(list.body.endpoints[0]).toMatchObject({ failing: 1, last: { status: 'failed' } });

    // a pending delivery stops when the endpoint is turned off
    const other = await addEndpoint(s, { events: ['plan.created'] });
    await buyViaServer(s);
    const pending = await db.webhookDelivery.findFirstOrThrow({ where: { endpointId: other.id } });
    expect(pending.status).toBe('pending');
    await s.m.agent.patch(`/v1/merchant/webhooks/${other.id}`).set('Content-Type', 'application/json').send({ active: false });
    expect(await db.webhookDelivery.findUniqueOrThrow({ where: { id: pending.id } })).toMatchObject({ status: 'failed', lastError: 'The endpoint is turned off.' });
    receiver.got = [];
    await buyViaServer(s);
    expect(await db.webhookDelivery.count({ where: { endpointId: other.id } })).toBe(1);

    // removing an endpoint removes its log
    await json.del(s.m.agent, `/v1/merchant/webhooks/${ep.id}`);
    expect(await db.webhookDelivery.count({ where: { endpointId: ep.id } })).toBe(0);
  });

  it('never goes to another mode or store', async () => {
    const s = await setupStore();
    await addEndpoint(a);
    await buyViaServer(s);
    expect(receiver.got).toHaveLength(0);
    // and live endpoints need live mode (not enabled for this store)
    expect((await json.post(s.m.agent, '/v1/merchant/webhooks?mode=live', { url: 'https://shop.example/hooks' })).status).toBe(403);
  });
});
```
