# backend/test/integration/affiliate-tax.test.ts

Copy this file to `project/backend/test/integration/affiliate-tax.test.ts`. 186 lines. Generated from the real code: do not edit here.

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { db } from '../../src/db';
import { redis } from '../../src/redis';
import { app, json, signUpMerchant, type TestMerchant } from './helpers';

/*
 * E2: withholding tax. A direct program at 5% with no hold days and no minimum. The store keeps
 * back 5% of each payout line, then changes it to 10% while a draft is open:
 *   Ada sells ₦10,000 → earns ₦500 → ₦50 tax (10%) → ₦450 sent
 * After the store turns tax off, Ada's next ₦500 is paid in full.
 */

const PROGRAM = {
  programName: 'Taxed Partners',
  commissionType: 'PERCENT',
  commissionBps: 500,
  approval: 'AUTO',
  payoutSchedule: 'WEEKLY',
  holdDays: 0,
  cookieDays: 30,
  structure: 'DIRECT',
  levels: 1,
  levelBps: [],
  minPayoutKobo: 0,
};

let store: TestMerchant;
let secretKey = '';
let ada = '';
let payoutId = '';
const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const ADA = `ada.tax.${tag}@example.com`;

async function clearLimits() {
  const keys = await redis.keys('rl:*');
  if (keys.length) await redis.del(...keys);
}

const send = (url: string, body: unknown) => request(app).post(url).set('Content-Type', 'application/json').send(body as object);
const program = (extra: Record<string, unknown>) => json.put(store.agent, '/v1/merchant/affiliates/program', { ...PROGRAM, ...extra });

async function sale(orderRef: string) {
  const a = await db.affiliate.findUniqueOrThrow({ where: { id: ada } });
  const res = await request(app).post('/v1/referrals').set('Authorization', `Bearer ${secretKey}`).set('Content-Type', 'application/json').send({ orderRef, amountKobo: '1000000', ref: a.code });
  expect(res.status).toBe(201);
}

async function prepare() {
  await clearLimits();
  const res = await json.post(store.agent, '/v1/merchant/affiliates/payouts', {});
  expect(res.status).toBe(201);
  return res.body.id as string;
}

beforeAll(async () => {
  store = await signUpMerchant({ products: ['affiliates'] });
  expect((await json.put(store.agent, '/v1/merchant/domains', { domains: ['https://shop.example.com'] })).status).toBe(200);
  expect((await program({})).status).toBe(200);
  secretKey = (await json.post(store.agent, '/v1/merchant/keys/roll', { mode: 'test' })).body.secretKey;

  await clearLimits();
  const slug = (await db.merchant.findUniqueOrThrow({ where: { id: store.merchantId } })).slug;
  const code = await send(`/v1/join/${slug}/code`, { email: ADA });
  expect((await send(`/v1/join/${slug}`, { name: 'Ada Obi', email: ADA, otp: code.body.testCode, acceptTerms: true })).status).toBe(201);
  ada = (await db.affiliate.findFirstOrThrow({ where: { merchantId: store.merchantId, email: ADA } })).id;
  await db.affiliate.update({ where: { id: ada }, data: { bankCode: '058', bankName: 'Guaranty Trust Bank', accountNumber: '0123456789', accountName: 'ADA OBI' } });
});

afterAll(async () => {
  await db.$disconnect();
});

describe('the setting', () => {
  it('is off by default', async () => {
    const res = await store.agent.get('/v1/merchant/affiliates/program');
    expect(res.body.taxBps).toBe(0);
  });

  it('takes 0.5% to 25% only', async () => {
    const low = await program({ taxBps: 20 });
    expect(low.status).toBe(400);
    expect(low.body.error.details.taxBps).toBeDefined();
    expect((await program({ taxBps: 3000 })).status).toBe(400);
    const ok = await program({ taxBps: 500 });
    expect(ok.status).toBe(200);
    expect(ok.body.settings.taxBps).toBe(500);
  });

  it('a save without the field (the onboarding wizard) keeps the rate', async () => {
    const res = await program({});
    expect(res.status).toBe(200);
    expect(res.body.settings.taxBps).toBe(500);
  });
});

describe('a payout with tax kept back', () => {
  it('each line keeps what was earned, the tax and what is sent', async () => {
    await sale(`T1-${tag}`);
    payoutId = await prepare();
    const res = await store.agent.get(`/v1/merchant/affiliates/payouts/${payoutId}`);
    expect(res.body.payout).toMatchObject({ totalKobo: '47500', taxKobo: '2500' });
    expect(res.body.items[0]).toMatchObject({ grossKobo: '50000', taxBps: 500, taxKobo: '2500', amountKobo: '47500' });
  });

  it('a new rate applies to the open draft', async () => {
    expect((await program({ taxBps: 1000 })).status).toBe(200);
    const res = await store.agent.get(`/v1/merchant/affiliates/payouts/${payoutId}`);
    expect(res.body.payout).toMatchObject({ totalKobo: '45000', taxKobo: '5000' });
    expect(res.body.items[0]).toMatchObject({ grossKobo: '50000', taxBps: 1000, taxKobo: '5000', amountKobo: '45000' });
  });

  it('the bank CSV sends what is left, with earned and tax alongside', async () => {
    const res = await store.agent.get(`/v1/merchant/affiliates/payouts/${payoutId}/csv`);
    const lines = res.text.trim().split('\r\n');
    expect(lines[0]).toBe('Name,Email,Bank,Account number,Account name,Amount,Currency,Reference,Status,Earned,Tax kept back');
    expect(lines[1]).toContain(',450.00,NGN,');
    expect(lines[1]).toMatch(/,500\.00,50\.00$/);
  });

  it('marking it paid tells the partner what was kept back', async () => {
    const res = await json.post(store.agent, `/v1/merchant/affiliates/payouts/${payoutId}/mark-paid`, {});
    expect(res.status).toBe(200);
    expect(res.body.payout).toMatchObject({ status: 'PAID', totalKobo: '45000', taxKobo: '5000' });
    const mail = await db.notification.findFirstOrThrow({ where: { template: 'affiliate_paid', to: ADA } });
    expect(mail.data).toMatchObject({ amount: '₦450', earned: '₦500', tax: '₦50' });
  });
});

describe('turning it off', () => {
  it('pays the next payout in full', async () => {
    expect((await program({ taxBps: 0 })).status).toBe(200);
    await sale(`T2-${tag}`);
    const id = await prepare();
    const res = await store.agent.get(`/v1/merchant/affiliates/payouts/${id}`);
    expect(res.body.payout).toMatchObject({ totalKobo: '50000', taxKobo: '0' });
    expect(res.body.items[0]).toMatchObject({ grossKobo: '50000', taxBps: 0, taxKobo: '0', amountKobo: '50000' });
    const csv = await store.agent.get(`/v1/merchant/affiliates/payouts/${id}/csv`);
    expect(csv.text.split('\r\n')[0]).toBe('Name,Email,Bank,Account number,Account name,Amount,Currency,Reference,Status');
    expect((await json.post(store.agent, `/v1/merchant/affiliates/payouts/${id}/mark-paid`, {})).status).toBe(200);
  });
});

describe('the yearly statement', () => {
  const year = new Date().getUTCFullYear();

  it('adds up the year per partner for the store', async () => {
    const res = await store.agent.get(`/v1/merchant/affiliates/tax-statement?year=${year}`);
    expect(res.status).toBe(200);
    expect(res.body.rows).toHaveLength(1);
    expect(res.body.rows[0]).toMatchObject({ affiliate: { id: ada, email: ADA }, payouts: 2, earnedKobo: '100000', taxKobo: '5000', paidKobo: '95000' });
    expect(res.body.totals).toEqual({ earnedKobo: '100000', taxKobo: '5000', paidKobo: '95000' });

    const empty = await store.agent.get(`/v1/merchant/affiliates/tax-statement?year=${year - 1}`);
    expect(empty.body.rows).toEqual([]);
  });

  it('as a CSV', async () => {
    const res = await store.agent.get(`/v1/merchant/affiliates/tax-statement/csv?year=${year}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toContain(`affiliate-tax-statement-${year}-test.csv`);
    const lines = res.text.trim().split('\r\n');
    expect(lines[0]).toBe('Name,Email,Phone,Code,Payouts,Earned,Tax kept back,Paid,Currency');
    expect(lines[1]).toMatch(/^Ada Obi,.*,2,1000\.00,50\.00,950\.00,NGN$/);
  });

  it('the partner sees theirs in the portal, payout by payout', async () => {
    await clearLimits();
    const sent = await send('/v1/partners/auth/code', { email: ADA });
    const signed = await send('/v1/partners/auth/verify', { email: ADA, code: sent.body.testCode });
    const auth = `Bearer ${signed.body.token}`;

    const page = await request(app).get(`/v1/partners/stores/${ada}`).set('Authorization', auth);
    expect(page.body.program.taxBps).toBe(0);
    expect(page.body.payouts.find((p: { taxKobo: string }) => p.taxKobo === '5000')).toMatchObject({ grossKobo: '50000', amountKobo: '45000' });

    const res = await request(app).get(`/v1/partners/stores/${ada}/statement?year=${year}`).set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(res.body.lines).toHaveLength(2);
    expect(res.body.totals).toEqual({ earnedKobo: '100000', taxKobo: '5000', paidKobo: '95000' });

    const other = await signUpMerchant({ products: ['affiliates'] });
    expect((await request(app).get(`/v1/partners/stores/${other.merchantId}/statement`).set('Authorization', auth)).status).toBe(404);
  });
});
```
