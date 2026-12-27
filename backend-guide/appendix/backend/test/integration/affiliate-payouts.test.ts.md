# backend/test/integration/affiliate-payouts.test.ts

Copy this file to `project/backend/test/integration/affiliate-payouts.test.ts`. 305 lines. Generated from the real code: do not edit here.

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { db } from '../../src/db';
import { redis } from '../../src/redis';
import { runPayoutDay } from '../../src/services/affiliate-payouts';
import { app, json, signUpMerchant, type TestMerchant } from './helpers';

/*
 * A5: affiliate payouts. A direct program with no hold days and a ₦300 minimum:
 *   Ada   sells ₦10,000 → ₦500, has a bank account          → paid
 *   Bola  sells ₦10,000 → ₦500, account ending 9999          → the mock Paystack transfer fails
 *   Chi   sells ₦10,000 → ₦500, no bank details              → waits
 *   Dan   sells ₦2,000  → ₦100, below the minimum            → waits
 */

const PROGRAM = {
  programName: 'Payout Partners',
  commissionType: 'PERCENT',
  commissionBps: 500,
  approval: 'AUTO',
  payoutSchedule: 'WEEKLY',
  holdDays: 0,
  cookieDays: 30,
  structure: 'DIRECT',
  levels: 1,
  levelBps: [],
  minPayoutKobo: 30000,
};

let store: TestMerchant;
let secretKey = '';
const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const people: Record<string, string> = {};
const GOOD_KEY = 'sk_test_' + 'a1b2c3d4e5f6g7h8i9j0';

async function clearLimits() {
  const keys = await redis.keys('rl:*');
  if (keys.length) await redis.del(...keys);
}

const send = (url: string, body: unknown) => request(app).post(url).set('Content-Type', 'application/json').send(body as object);

async function join(name: string, email: string) {
  await clearLimits();
  const slug = (await db.merchant.findUniqueOrThrow({ where: { id: store.merchantId } })).slug;
  const code = await send(`/v1/join/${slug}/code`, { email });
  const res = await send(`/v1/join/${slug}`, { name, email, otp: code.body.testCode, acceptTerms: true });
  expect(res.status).toBe(201);
  return db.affiliate.findFirstOrThrow({ where: { merchantId: store.merchantId, email } });
}

async function sale(who: string, orderRef: string, amountKobo: string) {
  const a = await db.affiliate.findUniqueOrThrow({ where: { id: people[who] } });
  const res = await request(app).post('/v1/referrals').set('Authorization', `Bearer ${secretKey}`).set('Content-Type', 'application/json').send({ orderRef, amountKobo, ref: a.code });
  expect(res.status).toBe(201);
  return res.body;
}

const bank = (accountNumber: string) => ({ bankCode: '058', bankName: 'Guaranty Trust Bank', accountNumber, accountName: 'TEST PERSON' });
const commissionsOf = (who: string) => db.commission.findMany({ where: { affiliateId: people[who] }, orderBy: { createdAt: 'asc' } });

beforeAll(async () => {
  store = await signUpMerchant({ products: ['affiliates'] });
  expect((await json.put(store.agent, '/v1/merchant/domains', { domains: ['https://shop.example.com'] })).status).toBe(200);
  const prog = await json.put(store.agent, '/v1/merchant/affiliates/program', PROGRAM);
  expect(prog.status).toBe(200);
  secretKey = (await json.post(store.agent, '/v1/merchant/keys/roll', { mode: 'test' })).body.secretKey;

  for (const [who, name] of [
    ['ada', 'Ada Obi'],
    ['bola', 'Bola Ade'],
    ['chi', 'Chi Eze'],
    ['dan', 'Dan Uko'],
  ]) {
    people[who] = (await join(name, `${who}.${tag}@example.com`)).id;
  }
  await db.affiliate.update({ where: { id: people.ada }, data: bank('0123456789') });
  await db.affiliate.update({ where: { id: people.bola }, data: bank('0123459999') });
  await db.affiliate.update({ where: { id: people.dan }, data: bank('0123451111') });

  await sale('ada', `A-${tag}`, '1000000');
  await sale('bola', `B-${tag}`, '1000000');
  await sale('chi', `C-${tag}`, '1000000');
  await sale('dan', `D-${tag}`, '200000');
});

afterAll(async () => {
  await db.$disconnect();
});

let payoutId = '';

describe('preparing a payout', () => {
  it('shows what is owed: who can be paid and who has no bank details', async () => {
    const res = await store.agent.get('/v1/merchant/affiliates/payouts');
    expect(res.status).toBe(200);
    expect(res.body.payouts).toEqual([]);
    expect(res.body.owed).toMatchObject({ ready: 2, readyKobo: '100000', noBank: 1, noBankKobo: '50000' });
  });

  it('makes a draft with everyone owed the minimum who has a bank, and locks their commissions', async () => {
    await clearLimits();
    const res = await json.post(store.agent, '/v1/merchant/affiliates/payouts', {});
    expect(res.status).toBe(201);
    expect(res.body.noBank).toBe(1);
    payoutId = res.body.id;

    const detail = await store.agent.get(`/v1/merchant/affiliates/payouts/${payoutId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.payout).toMatchObject({ status: 'DRAFT', totalKobo: '100000', currency: 'NGN' });
    expect(detail.body.items.map((i: { affiliate: { id: string } }) => i.affiliate.id).sort()).toEqual([people.ada, people.bola].sort());
    expect(detail.body.items[0]).toMatchObject({ status: 'PENDING', amountKobo: '50000', bankName: 'Guaranty Trust Bank' });
    expect(detail.body.paystack).toEqual({ connected: false, balanceKobo: null });

    expect((await commissionsOf('ada'))[0].status).toBe('IN_PAYOUT');
    expect((await commissionsOf('chi'))[0].status).toBe('AVAILABLE');
    expect((await commissionsOf('dan'))[0].status).toBe('AVAILABLE');
  });

  it('a second run adds nothing (nobody else can be paid) and explains why', async () => {
    const res = await json.post(store.agent, '/v1/merchant/affiliates/payouts', {});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('nothing_to_pay');
    expect(res.body.error.message).toContain("hasn't added bank details");
    expect(await db.affiliatePayout.count({ where: { merchantId: store.merchantId } })).toBe(1);
  });

  it('the payout-day job adds new money to the open draft instead of making a second one', async () => {
    await sale('ada', `A2-${tag}`, '1000000'); // ₦500 more for Ada
    const friday = new Date('2026-12-18T07:00:00Z');
    await runPayoutDay(friday);
    expect(await db.affiliatePayout.count({ where: { merchantId: store.merchantId } })).toBe(1);
    const item = await db.affiliatePayoutItem.findFirstOrThrow({ where: { payoutId, affiliateId: people.ada } });
    expect(item.amountKobo).toBe(100000n);
    const p = await db.affiliatePayout.findUniqueOrThrow({ where: { id: payoutId } });
    expect(p.totalKobo).toBe(150000n);
  });

  it('gives a CSV for the bank, without formulas', async () => {
    const res = await store.agent.get(`/v1/merchant/affiliates/payouts/${payoutId}/csv`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    const lines = res.text.trim().split('\r\n');
    expect(lines[0]).toBe('Name,Email,Bank,Account number,Account name,Amount,Currency,Reference,Status');
    expect(lines).toHaveLength(3);
    expect(res.text).toContain(`Ada Obi,ada.${tag}@example.com,Guaranty Trust Bank,0123456789,TEST PERSON,1000.00,NGN,`);
  });
});

describe('connecting the store’s Paystack', () => {
  it('refuses to pay before a key is connected', async () => {
    await clearLimits();
    const res = await json.post(store.agent, `/v1/merchant/affiliates/payouts/${payoutId}/pay`, {});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('paystack_not_connected');
  });

  it('checks the key: right mode, accepted by Paystack', async () => {
    const wrong = await json.put(store.agent, '/v1/merchant/payout-paystack', { mode: 'test', secretKey: 'sk_live_' + 'x'.repeat(20) });
    expect(wrong.status).toBe(400);
    const refused = await json.put(store.agent, '/v1/merchant/payout-paystack', { mode: 'test', secretKey: 'sk_test_invalid0000000000' });
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('paystack_key_invalid');
  });

  it('stores a good key encrypted and shows only its last 4', async () => {
    const res = await json.put(store.agent, '/v1/merchant/payout-paystack', { mode: 'test', secretKey: 'sk_test_empty0000000000' });
    expect(res.status).toBe(200);
    const link = await db.merchantPaystackLink.findFirstOrThrow({ where: { merchantId: store.merchantId, mode: 'TEST' } });
    expect(link.secretEnc).not.toContain('sk_test_');
    const got = await store.agent.get('/v1/merchant/payout-paystack');
    expect(got.body.TEST.last4).toBe('0000');
    expect(got.body.LIVE).toBeNull();
    expect(JSON.stringify(got.body)).not.toContain('sk_test_');
  });

  it('checks the balance before sending anything', async () => {
    const res = await json.post(store.agent, `/v1/merchant/affiliates/payouts/${payoutId}/pay`, {});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('balance_too_low');
    expect((await db.affiliatePayout.findUniqueOrThrow({ where: { id: payoutId } })).status).toBe('DRAFT');
  });
});

describe('paying with Paystack', () => {
  it('refuses an unknown action', async () => {
    const res = await json.post(store.agent, `/v1/merchant/affiliates/payouts/${payoutId}/send-everything`, {});
    expect(res.status).toBe(400);
  });

  it('sends the transfers: paid lines are PAID, failed lines go back to available', async () => {
    expect((await json.put(store.agent, '/v1/merchant/payout-paystack', { mode: 'test', secretKey: GOOD_KEY })).status).toBe(200);
    const res = await json.post(store.agent, `/v1/merchant/affiliates/payouts/${payoutId}/pay`, {});
    expect(res.status).toBe(200);

    const p = await db.affiliatePayout.findUniqueOrThrow({ where: { id: payoutId }, include: { items: true } });
    expect(p.status).toBe('PARTLY_PAID');
    expect(p.method).toBe('PAYSTACK');
    expect(p.totalKobo).toBe(100000n); // what was actually paid
    const ada = p.items.find((i) => i.affiliateId === people.ada)!;
    const bola = p.items.find((i) => i.affiliateId === people.bola)!;
    expect(ada).toMatchObject({ status: 'PAID', transferCode: expect.stringContaining('TRF_mock_') });
    expect(bola.status).toBe('FAILED');
    expect(bola.failureReason).toContain('could not be credited');

    expect((await commissionsOf('ada')).every((c) => c.status === 'PAID')).toBe(true);
    const bolaRows = await commissionsOf('bola');
    expect(bolaRows[0]).toMatchObject({ status: 'AVAILABLE', payoutItemId: null });

    const recipient = await db.affiliate.findUniqueOrThrow({ where: { id: people.ada } });
    expect(recipient.recipientTest).toContain('RCP_mock_');
  });

  it('emails each partner and the store', async () => {
    const mails = await db.notification.findMany({ where: { dedupeKey: { startsWith: 'aff-payout' } } });
    const to = (t: string) => mails.filter((n) => n.template === t).map((n) => n.to);
    expect(to('affiliate_paid')).toContain(`ada.${tag}@example.com`);
    expect(to('affiliate_payout_failed')).toContain(`bola.${tag}@example.com`);
    const done = mails.find((n) => n.template === 'merchant_affiliate_payout_done' && n.dedupeKey === `aff-payout-done:${payoutId}`);
    expect(done?.data).toMatchObject({ paidCount: '1', failed: '1' });
  });

  it('the partner sees it in their portal', async () => {
    await clearLimits();
    const email = `ada.${tag}@example.com`;
    const sent = await send('/v1/partners/auth/code', { email });
    const signed = await send('/v1/partners/auth/verify', { email, code: sent.body.testCode });
    const page = await request(app).get(`/v1/partners/stores/${people.ada}`).set('Authorization', `Bearer ${signed.body.token}`);
    expect(page.status).toBe(200);
    expect(page.body.payouts[0]).toMatchObject({ status: 'PAID', amountKobo: '100000', method: 'PAYSTACK' });
    expect(page.body.earnings.paidKobo).toBe('100000');
  });

  it('a sent payout cannot be changed', async () => {
    const res = await json.post(store.agent, `/v1/merchant/affiliates/payouts/${payoutId}/cancel`, {});
    expect(res.status).toBe(409);
  });
});

describe('taking a line out, then paying from the bank', () => {
  let second = '';

  it('the failed money goes into the next draft; a removed line goes back to available', async () => {
    await clearLimits();
    await db.affiliate.update({ where: { id: people.chi }, data: bank('0123452222') });
    const res = await json.post(store.agent, '/v1/merchant/affiliates/payouts', {});
    expect(res.status).toBe(201);
    second = res.body.id;
    const detail = await store.agent.get(`/v1/merchant/affiliates/payouts/${second}`);
    expect(detail.body.items).toHaveLength(2); // Bola (failed last time) and Chi
    const chi = detail.body.items.find((i: { affiliate: { id: string } }) => i.affiliate.id === people.chi);

    const removed = await json.del(store.agent, `/v1/merchant/affiliates/payouts/${second}/items/${chi.id}`);
    expect(removed.status).toBe(200);
    expect(removed.body.payout.totalKobo).toBe('50000');
    expect((await commissionsOf('chi'))[0]).toMatchObject({ status: 'AVAILABLE', payoutItemId: null });

    // preparing again does not put Chi back into this batch
    await json.post(store.agent, '/v1/merchant/affiliates/payouts', {});
    const again = await db.affiliatePayoutItem.findMany({ where: { payoutId: second } });
    expect(again.filter((i) => i.status === 'PENDING').map((i) => i.affiliateId)).toEqual([people.bola]);
  });

  it('mark as paid: every line paid at once, the partner is emailed', async () => {
    const res = await json.post(store.agent, `/v1/merchant/affiliates/payouts/${second}/mark-paid`, {});
    expect(res.status).toBe(200);
    expect(res.body.payout).toMatchObject({ status: 'PAID', method: 'MANUAL' });
    expect((await commissionsOf('bola'))[0].status).toBe('PAID');
    const audits = await db.auditLog.findMany({ where: { merchantId: store.merchantId, action: 'affiliates.payout.mark_paid' } });
    expect(audits).toHaveLength(1);
    const mail = await db.notification.findFirst({ where: { template: 'affiliate_paid', to: `bola.${tag}@example.com` } });
    expect(mail?.data).toMatchObject({ method: 'MANUAL' });
  });

  it('a refund after payment comes off the next payout', async () => {
    // Ada's first sale is fully refunded after she was paid: -₦500 waits against her next earnings
    const refund = await request(app).post(`/v1/referrals/A-${tag}/refund`).set('Authorization', `Bearer ${secretKey}`).set('Content-Type', 'application/json').send({});
    expect(refund.status).toBe(200);
    const neg = (await commissionsOf('ada')).find((c) => c.amountKobo < 0n);
    expect(neg).toMatchObject({ status: 'AVAILABLE', amountKobo: -50000n });

    await sale('ada', `A3-${tag}`, '1600000'); // +₦800 → ₦300 net, exactly the minimum
    await clearLimits();
    const res = await json.post(store.agent, '/v1/merchant/affiliates/payouts', {});
    expect(res.status).toBe(201);
    const item = await db.affiliatePayoutItem.findFirstOrThrow({ where: { payoutId: res.body.id, affiliateId: people.ada } });
    expect(item.amountKobo).toBe(30000n);
  });

  it('cancelling a draft puts everyone’s money back', async () => {
    const open = await db.affiliatePayout.findFirstOrThrow({ where: { merchantId: store.merchantId, status: 'DRAFT' } });
    const res = await json.post(store.agent, `/v1/merchant/affiliates/payouts/${open.id}/cancel`, {});
    expect(res.status).toBe(200);
    expect(res.body.payout.status).toBe('CANCELLED');
    const ada = await commissionsOf('ada');
    expect(ada.filter((c) => c.status === 'IN_PAYOUT')).toHaveLength(0);
  });

  it('disconnecting the key', async () => {
    const res = await json.del(store.agent, '/v1/merchant/payout-paystack?mode=test');
    expect(res.status).toBe(200);
    expect(res.body.TEST).toBeNull();
  });
});
```
