# backend/test/integration/partner-portal.test.ts

Copy this file to `project/backend/test/integration/partner-portal.test.ts`. 228 lines. Generated from the real code: do not edit here.

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { db } from '../../src/db';
import { redis } from '../../src/redis';
import { app, json, signUpMerchant, type TestMerchant } from './helpers';

/*
 * A4: the partner portal. Ada promotes two stores with one email: a nested one (where Bola is her
 * recruit) and a direct one. She signs in once and sees both.
 */

const SHOP = 'https://shop.example.com';
const NESTED = {
  programName: 'Kemi Partners',
  commissionType: 'PERCENT',
  commissionBps: 500,
  approval: 'AUTO',
  payoutSchedule: 'WEEKLY',
  holdDays: 14,
  cookieDays: 30,
  structure: 'NESTED',
  levels: 2,
  levelBps: [200],
};
const DIRECT = { ...NESTED, programName: 'Tolu Friends', structure: 'DIRECT', levels: 1, levelBps: [] };

let nested: TestMerchant;
let direct: TestMerchant;
let secretKey = '';
const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const ADA = `ada.${tag}@example.com`;
const BOLA = `bola.${tag}@example.com`;
let token = '';

async function clearLimits() {
  const keys = [...(await redis.keys('rl:*')), ...(await redis.keys('otp:co:cool:partner*'))];
  if (keys.length) await redis.del(...keys);
}

const send = (url: string, body: unknown) => request(app).post(url).set('Content-Type', 'application/json').send(body as object);
const as = (t: string) => ({
  get: (path: string) => request(app).get(`/v1/partners${path}`).set('Authorization', `Bearer ${t}`),
  post: (path: string, body: object = {}) => request(app).post(`/v1/partners${path}`).set('Authorization', `Bearer ${t}`).set('Content-Type', 'application/json').send(body),
  put: (path: string, body: object) => request(app).put(`/v1/partners${path}`).set('Authorization', `Bearer ${t}`).set('Content-Type', 'application/json').send(body),
});

async function slugOf(t: TestMerchant) {
  return (await db.merchant.findUniqueOrThrow({ where: { id: t.merchantId } })).slug;
}

async function join(store: TestMerchant, name: string, email: string, by?: string) {
  await clearLimits();
  const slug = await slugOf(store);
  const code = await send(`/v1/join/${slug}/code`, { email });
  expect(code.status).toBe(200);
  const res = await send(`/v1/join/${slug}`, { name, email, otp: code.body.testCode, acceptTerms: true, ...(by ? { by } : {}) });
  expect(res.status).toBe(201);
  return db.affiliate.findFirstOrThrow({ where: { merchantId: store.merchantId, email } });
}

async function signIn(email: string): Promise<string> {
  await clearLimits();
  const sent = await send('/v1/partners/auth/code', { email });
  expect(sent.status).toBe(200);
  const res = await send('/v1/partners/auth/verify', { email, code: sent.body.testCode });
  expect(res.status).toBe(200);
  return res.body.token as string;
}

let adaNested = '';
let adaDirect = '';
let bolaNested = '';

beforeAll(async () => {
  nested = await signUpMerchant({ products: ['affiliates'] });
  direct = await signUpMerchant({ products: ['affiliates'] });
  for (const [store, program] of [
    [nested, NESTED],
    [direct, DIRECT],
  ] as const) {
    expect((await json.put(store.agent, '/v1/merchant/domains', { domains: [SHOP] })).status).toBe(200);
    expect((await json.put(store.agent, '/v1/merchant/affiliates/program', program)).status).toBe(200);
  }
  const keys = await json.post(nested.agent, '/v1/merchant/keys/roll', { mode: 'test' });
  secretKey = keys.body.secretKey;

  const ada = await join(nested, 'Ada Obi', ADA);
  adaNested = ada.id;
  bolaNested = (await join(nested, 'Bola Ade', BOLA, ada.code)).id;
  adaDirect = (await join(direct, 'Ada Obi', ADA)).id;

  // Bola sells ₦10,000: Bola earns 5% (₦500), Ada 2% (₦200) as her upline.
  const sale = await request(app)
    .post('/v1/referrals')
    .set('Authorization', `Bearer ${secretKey}`)
    .set('Content-Type', 'application/json')
    .send({ orderRef: `B-${tag}`, amountKobo: '1000000', ref: (await db.affiliate.findUniqueOrThrow({ where: { id: bolaNested } })).code });
  expect(sale.status).toBe(201);
});

afterAll(async () => {
  await db.$disconnect();
});

describe('signing in', () => {
  it('answers the same for unknown emails and sends no code', async () => {
    await clearLimits();
    const res = await send('/v1/partners/auth/code', { email: `nobody.${tag}@example.com` });
    expect(res.status).toBe(200);
    expect(res.body.testCode).toBeUndefined();
    expect(res.body.sentTo).toMatch(/^no•••@example\.com$/);
  });

  it('refuses a wrong code, then signs in with the right one', async () => {
    await clearLimits();
    const sent = await send('/v1/partners/auth/code', { email: ADA });
    expect(sent.body.testCode).toMatch(/^\d{6}$/);
    expect(await db.notification.count({ where: { template: 'partner_portal_code', to: ADA } })).toBeGreaterThan(0);
    const wrong = await send('/v1/partners/auth/verify', { email: ADA, code: sent.body.testCode === '000000' ? '111111' : '000000' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe('code_wrong');
    const ok = await send('/v1/partners/auth/verify', { email: ADA, code: sent.body.testCode });
    expect(ok.status).toBe(200);
    token = ok.body.token;
  });

  it('needs a session for everything else', async () => {
    expect((await request(app).get('/v1/partners/me')).status).toBe(401);
    expect((await as('not-a-token').get('/me')).status).toBe(401);
  });
});

describe("a partner's stores", () => {
  it('lists every store the email promotes, with money at a glance', async () => {
    const res = await as(token).get('/me');
    expect(res.status).toBe(200);
    expect(res.body.email).toBe(ADA);
    expect(res.body.stores).toHaveLength(2);
    const k = res.body.stores.find((s: { id: string }) => s.id === adaNested);
    expect(k).toMatchObject({ status: 'ACTIVE', mode: 'TEST', earnings: { heldKobo: '20000', availableKobo: '0', paidKobo: '0' } });
    const one = await as(token).get(`/me?store=${await slugOf(direct)}`);
    expect(one.body.stores.map((s: { id: string }) => s.id)).toEqual([adaDirect]);
  });

  it('shows one store: links, coupon, team, and team sales without the order number', async () => {
    const res = await as(token).get(`/stores/${adaNested}`);
    expect(res.status).toBe(200);
    const b = res.body;
    expect(b.program).toMatchObject({ name: 'Kemi Partners', structure: 'NESTED', commission: '5% of every sale you make' });
    expect(b.links.referral).toContain('?ref=');
    expect(b.links.short).toContain('/r/');
    expect(b.links.recruit).toContain('/join/');
    expect(b.coupons).toHaveLength(1);
    expect(b.earnings).toMatchObject({ heldKobo: '20000' });
    expect(b.earnings.nextReleaseAt).toBeTruthy();
    expect(b.team.recruits).toEqual([expect.objectContaining({ name: 'Bola Ade', status: 'ACTIVE', earnedKobo: '20000' })]);
    expect(b.team.levels).toEqual([{ level: 1, people: 1, earns: true, earnedKobo: '20000' }]);
    expect(b.sales.sales).toEqual([expect.objectContaining({ own: false, by: 'Bola', orderRef: null, level: 2, commissionKobo: '20000', commissionStatus: 'HELD' })]);
    expect(JSON.stringify(b)).not.toContain('customerEmail');
    expect(b.bank).toBeNull();
  });

  it('shows the seller their own sale with the order number, and nobody else\'s store', async () => {
    const bola = await signIn(BOLA);
    const own = await as(bola).get(`/stores/${bolaNested}/sales`);
    expect(own.body.sales).toEqual([expect.objectContaining({ own: true, orderRef: `B-${tag}`, level: 1, commissionKobo: '50000' })]);
    expect((await as(bola).get(`/stores/${adaNested}`)).status).toBe(404);
    expect((await as(bola).get(`/stores/${adaNested}/sales`)).status).toBe(404);
  });

  it('a direct program has no team or recruit link', async () => {
    const res = await as(token).get(`/stores/${adaDirect}`);
    expect(res.body.team).toBeNull();
    expect(res.body.links.recruit).toBeNull();
  });
});

describe('bank details', () => {
  const account = { bankCode: '058', bankName: 'Guaranty Trust Bank', accountNumber: '0123456789' };

  it('lists banks and looks the account name up', async () => {
    const banks = await as(token).get(`/stores/${adaNested}/banks`);
    expect(banks.body).toMatchObject({ lookup: true, currency: 'NGN' });
    expect(banks.body.banks.length).toBeGreaterThan(3);
    const name = await as(token).post(`/stores/${adaNested}/bank/resolve`, account);
    expect(name.body.accountName).toBeTruthy();
    const bad = await as(token).post(`/stores/${adaNested}/bank/resolve`, { ...account, accountNumber: '12' });
    expect(bad.status).toBe(400);
  });

  it('needs a fresh emailed code, then saves for every store in the same currency and emails them', async () => {
    await clearLimits();
    const noCode = await as(token).put(`/stores/${adaNested}/bank`, { ...account, code: '123456' });
    expect(noCode.status).toBe(400);
    expect(noCode.body.error.code).toBe('code_expired');

    const sent = await as(token).post('/bank/code');
    expect(sent.body.testCode).toMatch(/^\d{6}$/);
    const saved = await as(token).put(`/stores/${adaNested}/bank`, { ...account, everyStore: true, code: sent.body.testCode });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ stores: 2, bank: { accountLast4: '6789' } });

    const rows = await db.affiliate.findMany({ where: { email: ADA } });
    expect(rows.every((r) => r.accountNumber === account.accountNumber && r.recipientTest === null)).toBe(true);
    expect(await db.auditLog.count({ where: { actorType: 'AFFILIATE', action: 'affiliate.bank.update', actorId: { in: [adaNested, adaDirect] } } })).toBe(2);
    expect(await db.notification.count({ where: { template: 'partner_bank_changed', to: ADA } })).toBe(1);

    const page = await as(token).get(`/stores/${adaDirect}`);
    expect(page.body.bank).toMatchObject({ bankName: 'Guaranty Trust Bank', accountLast4: '6789' });
    expect(JSON.stringify(page.body)).not.toContain(account.accountNumber);
  });

  it("can't change another person's bank details", async () => {
    await clearLimits();
    const sent = await as(token).post('/bank/code');
    const res = await as(token).put(`/stores/${bolaNested}/bank`, { ...account, code: sent.body.testCode });
    expect(res.status).toBe(404);
    expect((await db.affiliate.findUniqueOrThrow({ where: { id: bolaNested } })).accountNumber).toBeNull();
  });
});

describe('signing out', () => {
  it('ends the session', async () => {
    expect((await as(token).post('/auth/logout')).status).toBe(200);
    expect((await as(token).get('/me')).status).toBe(401);
  });
});
```
