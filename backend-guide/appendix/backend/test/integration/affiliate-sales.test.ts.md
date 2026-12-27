# backend/test/integration/affiliate-sales.test.ts

Copy this file to `project/backend/test/integration/affiliate-sales.test.ts`. 276 lines. Generated from the real code: do not edit here.

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { db } from '../../src/db';
import { redis } from '../../src/redis';
import { encrypt } from '../../src/lib/crypto';
import { releaseHeldCommissions } from '../../src/services/referrals';
import { app, json, signUpMerchant, type TestMerchant } from './helpers';

/*
 * A3: tracking and sales for a store that runs Affiliates only (no Installments).
 * Nested program, 3 levels: 5% for the seller, 2% and 1% for the two people above them.
 */

const SHOP = 'https://shop.example.com';
let m: TestMerchant;
let slug = '';
let publicKey = '';
let secretKey = '';
const people: Record<string, { id: string; code: string; email: string }> = {};

const PROGRAM = {
  programName: 'Kemi Partners',
  commissionType: 'PERCENT',
  commissionBps: 500,
  approval: 'AUTO',
  payoutSchedule: 'WEEKLY',
  holdDays: 14,
  cookieDays: 30,
  structure: 'NESTED',
  levels: 3,
  levelBps: [200, 100],
};

async function clearLimits() {
  const limits = await redis.keys('rl:*');
  if (limits.length) await redis.del(...limits);
}

const send = (url: string, body: unknown) => request(app).post(url).set('Content-Type', 'application/json').send(body as object);
const widget = (path: string, body?: object) => {
  const r = request(app)[body ? 'post' : 'get'](`${path}?key=${publicKey}`).set('Origin', SHOP);
  return body ? r.set('Content-Type', 'application/json').send(body) : r;
};
const api = {
  get: (path: string) => request(app).get(path).set('Authorization', `Bearer ${secretKey}`),
  post: (path: string, body: object = {}) => request(app).post(path).set('Authorization', `Bearer ${secretKey}`).set('Content-Type', 'application/json').send(body),
};

/** Join through the public page (AUTO approval: active at once). */
async function join(name: string, by?: string) {
  await clearLimits();
  const email = `${name.toLowerCase()}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}@example.com`;
  const code = await send(`/v1/join/${slug}/code`, { email });
  expect(code.status).toBe(200);
  const res = await send(`/v1/join/${slug}`, { name, email, otp: code.body.testCode, acceptTerms: true, ...(by ? { by } : {}) });
  expect(res.status).toBe(201);
  const a = await db.affiliate.findFirstOrThrow({ where: { merchantId: m.merchantId, email } });
  people[name] = { id: a.id, code: a.code, email };
  return people[name];
}

const commissionsOf = (orderRef: string) =>
  db.commission.findMany({ where: { referral: { merchantId: m.merchantId, orderRef } }, orderBy: [{ level: 'asc' }, { createdAt: 'asc' }] });

beforeAll(async () => {
  m = await signUpMerchant({ products: ['affiliates'] });
  expect((await json.put(m.agent, '/v1/merchant/domains', { domains: [SHOP] })).status).toBe(200);
  expect((await json.put(m.agent, '/v1/merchant/affiliates/program', PROGRAM)).status).toBe(200);
  const keys = await json.post(m.agent, '/v1/merchant/keys/roll', { mode: 'test' });
  expect(keys.status).toBe(200);
  publicKey = keys.body.publicKey;
  secretKey = keys.body.secretKey;
  slug = (await db.merchant.findUniqueOrThrow({ where: { id: m.merchantId } })).slug;
  // a webhook endpoint that refuses connections: deliveries are recorded, nothing leaves the machine
  await db.webhookEndpoint.create({ data: { merchantId: m.merchantId, mode: 'TEST', url: 'http://127.0.0.1:9/pv', secretEnc: encrypt('whsec_test'), events: [] } });

  // Ada (top) → Bola (her recruit) → Chi (Bola's recruit)
  await join('Ada');
  await join('Bola', people.Ada.code);
  await join('Chi', people.Bola.code);
});

afterAll(async () => {
  await db.$disconnect();
});

describe('the script on an Affiliates-only store', () => {
  it('gets its config with tracking on and installments off', async () => {
    const res = await widget('/v1/widget/config');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ available: false, reason: 'not_enabled', discovery: 'off', affiliates: { cookieDays: 30, attribution: 'last' } });
    const button = await widget('/v1/widget/resolve', { pageUrl: `${SHOP}/products/rug` });
    expect(button.body).toMatchObject({ available: false, reason: 'not_enabled' });
  });

  it('counts a click once per visitor a day, and ignores unknown codes', async () => {
    await clearLimits();
    const first = await widget('/v1/widget/click', { code: people.Chi.code.toUpperCase(), visitorId: 'visitor-aaaa-1', pageUrl: `${SHOP}/?ref=${people.Chi.code}` });
    expect(first.body).toMatchObject({ ok: true, code: people.Chi.code, cookieDays: 30 });
    const again = await widget('/v1/widget/click', { code: people.Chi.code, visitorId: 'visitor-aaaa-1', pageUrl: `${SHOP}/shoes` });
    expect(again.body.clickId).toBe(first.body.clickId);
    const other = await widget('/v1/widget/click', { code: people.Chi.code, visitorId: 'visitor-bbbb-2', pageUrl: `${SHOP}/` });
    expect(other.body.clickId).not.toBe(first.body.clickId);
    expect((await widget('/v1/widget/click', { code: 'nobody-here', visitorId: 'visitor-aaaa-1', pageUrl: `${SHOP}/` })).body).toEqual({ ok: false, reason: 'unknown_code' });
    expect(await db.affiliateClick.count({ where: { affiliateId: people.Chi.id } })).toBe(2);
  });

  it('short links count the click and redirect with the code; link previews are not counted', async () => {
    await clearLimits();
    const before = await db.affiliateClick.count({ where: { affiliateId: people.Ada.id } });
    const res = await request(app).get(`/v1/r/${slug}/${people.Ada.code}`).set('User-Agent', 'Mozilla/5.0 (iPhone)');
    expect(res.status).toBe(302);
    const to = new URL(res.headers.location);
    expect(to.origin).toBe(SHOP);
    expect(to.searchParams.get('ref')).toBe(people.Ada.code);
    expect(to.searchParams.get('pv_click')).toBeTruthy();
    expect(res.headers['set-cookie']?.[0]).toMatch(/^pv_vid=/);

    const preview = await request(app).get(`/v1/r/${slug}/${people.Ada.code}`).set('User-Agent', 'WhatsApp/2.23.20 A');
    expect(new URL(preview.headers.location).searchParams.get('pv_click')).toBeNull();
    expect(await db.affiliateClick.count({ where: { affiliateId: people.Ada.id } })).toBe(before + 1);

    const unknown = await request(app).get(`/v1/r/${slug}/nobody-here`);
    expect(unknown.headers.location).toBe(`${SHOP}/`);
    expect((await request(app).get('/v1/r/no-such-store-x/abc')).status).toBe(404);
  });

  it('gives everyone active a coupon with their code in capitals', async () => {
    const coupons = await db.affiliateCoupon.findMany({ where: { affiliateId: { in: [people.Ada.id, people.Chi.id] } } });
    expect(coupons.map((c) => c.code).sort()).toEqual([people.Ada.code.toUpperCase(), people.Chi.code.toUpperCase()].sort());
  });
});

describe('sales from the store’s server (secret key)', () => {
  it('credits the click, pays every level and tells the webhook', async () => {
    const click = await db.affiliateClick.findFirstOrThrow({ where: { affiliateId: people.Chi.id } });
    const res = await api.post('/v1/referrals', { orderRef: 'ORD-1001', amountKobo: '10000000', clickId: click.id, customerEmail: 'buyer1@example.com' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ object: 'referral', status: 'APPROVED', source: 'API', amountKobo: '10000000', currency: 'NGN', affiliate: { code: people.Chi.code }, commissionKobo: '800000' });
    const rows = await commissionsOf('ORD-1001');
    expect(rows.map((c) => [c.affiliateId, c.level, String(c.amountKobo), c.status])).toEqual([
      [people.Chi.id, 1, '500000', 'HELD'],
      [people.Bola.id, 2, '200000', 'HELD'],
      [people.Ada.id, 3, '100000', 'HELD'],
    ]);
    const hook = await db.webhookDelivery.findFirst({ where: { endpoint: { merchantId: m.merchantId }, event: 'referral.created' } });
    expect(hook?.payload).toMatchObject({ type: 'referral.created', data: { orderRef: 'ORD-1001' } });
  });

  it('refuses the same order twice, and sales nobody can be credited with', async () => {
    const dup = await api.post('/v1/referrals', { orderRef: 'ORD-1001', amountKobo: 500, ref: people.Ada.code });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('duplicate_order');
    const nobody = await api.post('/v1/referrals', { orderRef: 'ORD-1002', amountKobo: 500, ref: 'nobody-here' });
    expect(nobody.status).toBe(422);
    expect(nobody.body.error.code).toBe('no_affiliate');
    expect((await api.post('/v1/referrals', { orderRef: 'ORD-1003', amountKobo: 500 })).status).toBe(400);
    expect((await api.post('/v1/referrals', { orderRef: 'ORD-1004', amountKobo: 500, ref: people.Ada.code, currency: 'USD' })).body.error.code).toBe('currency_mismatch');
  });

  it('lets a coupon beat the link, and holds a sale to the affiliate’s own email for review', async () => {
    const coupon = await api.post('/v1/referrals', { orderRef: 'ORD-1010', amountKobo: 2_000_000, ref: people.Chi.code, coupon: people.Ada.code.toLowerCase() });
    expect(coupon.body).toMatchObject({ status: 'APPROVED', couponCode: people.Ada.code.toUpperCase(), affiliate: { code: people.Ada.code } });
    // Ada is at the top: only she earns
    expect((await commissionsOf('ORD-1010')).map((c) => c.level)).toEqual([1]);

    // the pv_ref cookie passed through as it is
    const click = await db.affiliateClick.findFirstOrThrow({ where: { affiliateId: people.Chi.id } });
    const cookie = await api.post('/v1/referrals', { orderRef: 'ORD-1012', amountKobo: 1_000, ref: `${people.Chi.code}.${click.id}` });
    expect(cookie.body).toMatchObject({ status: 'APPROVED', clickId: click.id, affiliate: { code: people.Chi.code } });
    await api.post('/v1/referrals/ORD-1012/refund', {});

    const self = await api.post('/v1/referrals', { orderRef: 'ORD-1011', amountKobo: 2_000_000, ref: people.Bola.code, customerEmail: people.Bola.email.toUpperCase() });
    expect(self.body).toMatchObject({ status: 'PENDING_REVIEW', flag: 'self_referral', commissions: [] });
  });

  it('refunds part, then the rest: commissions shrink, then are cancelled', async () => {
    const part = await api.post('/v1/referrals/ORD-1001/refund', { amountKobo: '2500000' });
    expect(part.status).toBe(200);
    expect(part.body).toMatchObject({ status: 'APPROVED', refundedKobo: '2500000', commissionKobo: '600000' });
    const cuts = (await commissionsOf('ORD-1001')).filter((c) => c.adjustsId);
    expect(cuts.map((c) => String(c.amountKobo)).sort()).toEqual(['-125000', '-25000', '-50000']);

    expect((await api.post('/v1/referrals/ORD-1001/refund', { amountKobo: '99999999' })).body.error.code).toBe('refund_too_large');
    const rest = await api.post('/v1/referrals/ORD-1001/refund', {});
    expect(rest.body).toMatchObject({ status: 'REFUNDED', refundedKobo: '10000000', commissionKobo: '0', commissions: [] });
    expect((await api.post('/v1/referrals/ORD-1001/refund', {})).status).toBe(409);
  });

  it('lists sales and people for the store’s server', async () => {
    const list = await api.get('/v1/referrals?limit=2');
    expect(list.body).toMatchObject({ object: 'list', hasMore: true });
    expect(list.body.data).toHaveLength(2);
    const next = await api.get(`/v1/referrals?limit=2&startingAfter=${list.body.data[1].id}`);
    expect(next.body.data.length).toBeGreaterThan(0);
    expect((await api.get(`/v1/referrals?affiliate=${people.Ada.code}`)).body.data.map((r: { orderRef: string }) => r.orderRef)).toEqual(['ORD-1010']);
    expect((await api.get('/v1/referrals/ORD-1010')).body.orderRef).toBe('ORD-1010');
    expect((await api.get('/v1/referrals/NOPE')).status).toBe(404);

    const aff = await api.get('/v1/affiliates?status=ACTIVE');
    const ada = aff.body.data.find((a: { code: string }) => a.code === people.Ada.code);
    expect(ada).toMatchObject({ object: 'affiliate', coupons: [people.Ada.code.toUpperCase()], links: { referral: `${SHOP}/?ref=${people.Ada.code}` } });
    expect(ada.links.short).toMatch(new RegExp(`/r/${slug}/${people.Ada.code}$`));
  });
});

describe('sales from the browser and the dashboard', () => {
  it('a browser sale waits for review; approving it starts the commissions', async () => {
    await clearLimits();
    const res = await widget('/v1/widget/sale', { orderRef: 'WEB-1', amountKobo: '3000000', email: 'buyer2@example.com', ref: { code: people.Bola.code } });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ ok: true, status: 'PENDING_REVIEW' });
    expect(await commissionsOf('WEB-1')).toHaveLength(0);
    expect((await widget('/v1/widget/sale', { orderRef: 'WEB-2', amountKobo: '100' })).status).toBe(400);

    const list = await m.agent.get('/v1/merchant/affiliates/sales?status=PENDING_REVIEW');
    expect(list.body.counts.PENDING_REVIEW).toBe(2);
    const sale = list.body.sales.find((s: { orderRef: string }) => s.orderRef === 'WEB-1');
    const ok = await json.post(m.agent, `/v1/merchant/affiliates/sales/${sale.id}/approve`, {});
    expect(ok.body.sale).toMatchObject({ status: 'APPROVED', commissionKobo: '210000' });
    expect((await json.post(m.agent, `/v1/merchant/affiliates/sales/${sale.id}/approve`, {})).status).toBe(400);
  });

  it('rejecting an approved sale cancels what it earned', async () => {
    const sale = await db.referral.findFirstOrThrow({ where: { merchantId: m.merchantId, orderRef: 'WEB-1' } });
    const res = await json.post(m.agent, `/v1/merchant/affiliates/sales/${sale.id}/reject`, {});
    expect(res.body.sale).toMatchObject({ status: 'REJECTED', commissionKobo: '0' });
    expect((await commissionsOf('WEB-1')).every((c) => c.status === 'CANCELLED')).toBe(true);
  });

  it('the store types a sale in; the hourly job releases it after the hold days', async () => {
    const old = new Date(Date.now() - 20 * 86_400_000);
    const res = await json.post(m.agent, '/v1/merchant/affiliates/sales', { affiliateId: people.Chi.id, orderRef: 'SHOP-77', amountKobo: 1_000_000, occurredAt: old.toISOString(), customerEmail: '' });
    expect(res.status).toBe(201);
    expect(res.body.sale).toMatchObject({ source: 'MANUAL', status: 'APPROVED' });
    // 20 days ago with 14 hold days: already payable
    expect((await commissionsOf('SHOP-77')).every((c) => c.status === 'AVAILABLE')).toBe(true);

    await db.commission.updateMany({ where: { referral: { orderRef: 'ORD-1010', merchantId: m.merchantId } }, data: { availableAt: old } });
    expect((await releaseHeldCommissions()).released).toBeGreaterThanOrEqual(1);
    expect((await commissionsOf('ORD-1010'))[0].status).toBe('AVAILABLE');
  });

  it('shows the overview numbers and each person’s coupons and sales', async () => {
    const o = await m.agent.get('/v1/merchant/affiliates/overview');
    expect(o.status).toBe(200);
    expect(o.body).toMatchObject({ affiliates: { active: 3, pending: 0 }, waitingReview: 1, sales: { count: 2, amountKobo: '3000000' } });
    expect(o.body.clicks).toBeGreaterThanOrEqual(3);
    expect(BigInt(o.body.commission.availableKobo)).toBeGreaterThan(0n);
    expect(o.body.top[0]).toMatchObject({ code: people.Ada.code });

    const detail = await m.agent.get(`/v1/merchant/affiliates/${people.Chi.id}`);
    expect(detail.body.coupons.map((c: { code: string }) => c.code)).toEqual([people.Chi.code.toUpperCase()]);
    expect(detail.body.sales.map((s: { orderRef: string }) => s.orderRef)).toContain('SHOP-77');
    expect(detail.body.links.short).toMatch(/\/r\//);
  });

  it('adds and removes coupons, refusing taken codes', async () => {
    const add = await json.post(m.agent, `/v1/merchant/affiliates/${people.Bola.id}/coupons`, { code: 'bola10', discount: '10% off' });
    expect(add.status).toBe(201);
    expect(add.body.coupon).toMatchObject({ code: 'BOLA10', discount: '10% off' });
    const taken = await json.post(m.agent, `/v1/merchant/affiliates/${people.Chi.id}/coupons`, { code: 'BOLA10' });
    expect(taken.status).toBe(409);
    expect((await json.post(m.agent, `/v1/merchant/affiliates/${people.Chi.id}/coupons`, { code: 'a b' })).status).toBe(400);
    expect((await json.del(m.agent, `/v1/merchant/affiliates/${people.Bola.id}/coupons/${add.body.coupon.id}`)).status).toBe(200);
  });

  it('credits nothing while the program is paused', async () => {
    expect((await json.put(m.agent, '/v1/merchant/affiliates/program', { ...PROGRAM, paused: true })).status).toBe(200);
    const res = await api.post('/v1/referrals', { orderRef: 'ORD-2000', amountKobo: 500, ref: people.Ada.code });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('program_paused');
    expect((await json.put(m.agent, '/v1/merchant/affiliates/program', { ...PROGRAM, paused: false })).status).toBe(200);
  });
});
```
