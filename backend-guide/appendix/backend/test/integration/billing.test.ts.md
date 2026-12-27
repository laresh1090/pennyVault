# backend/test/integration/billing.test.ts

Copy this file to `project/backend/test/integration/billing.test.ts`. 257 lines. Generated from the real code: do not edit here.

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { db } from '../../src/db';
import { redis } from '../../src/redis';
import { addDays, addMonthsClamped, formatDay, today } from '../../src/lib/dates';
import { mockFailNext } from '../../src/lib/paystack';
import { clearSettingsCache } from '../../src/services/platform-settings';
import { runBillingDay } from '../../src/services/billing';
import { app, json, signUpMerchant, type TestMerchant } from './helpers';
import { signInAdmin, type Staff } from './admin-helpers';

/*
 * A6: PennyVault's own billing for Affiliates. A live store with one partner; staff switch
 * Affiliates from Free to ₦5,000 a month with a 14-day trial and 7 grace days, then the store
 * goes through trial → card → first charge → failed charge → paused → pays → back to selling.
 */

const PROGRAM = {
  programName: 'Billing Partners',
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
const PRICING = { mode: 'SUBSCRIPTION', prices: { NGN: 500_000 }, trialDays: 14, graceDays: 7 };

let store: TestMerchant;
let staff: Staff;
let liveKey = '';
let testKey = '';
let code = '';
let subId = '';
const tag = Date.now().toString(36);
let orders = 0;

async function clearLimits() {
  const keys = await redis.keys('rl:*');
  if (keys.length) await redis.del(...keys);
}
const send = (url: string, body: unknown) => request(app).post(url).set('Content-Type', 'application/json').send(body as object);
const sale = (key: string) => request(app).post('/v1/referrals').set('Authorization', `Bearer ${key}`).set('Content-Type', 'application/json').send({ orderRef: `B-${tag}-${++orders}`, amountKobo: '1000000', ref: code });
const billing = async () => (await store.agent.get('/v1/merchant/billing')).body;
const sub = () => db.subscription.findUniqueOrThrow({ where: { id: subId } });
const mails = (template: string) => db.notification.findMany({ where: { template, dedupeKey: { startsWith: `billing:${subId}` } } });
/** a Lagos calendar day as a moment in the middle of it */
const at = (d: Date) => new Date(d.getTime() + 12 * 3_600_000);

async function resetPricing() {
  await db.platformSetting.deleteMany({ where: { key: 'affiliates.pricing' } });
  clearSettingsCache();
}

/** Pay on the mock Paystack page (what the store does after clicking the button). */
async function payOnPage(what: 'pay' | 'card', outcome: 'success' | 'failed' = 'success') {
  const start = await json.post(store.agent, '/v1/merchant/billing/checkout', { what });
  expect(start.status).toBe(200);
  expect(start.body.url).toContain('/sandbox/mock-pay/pvsub_');
  const paid = await send(`/v1/sandbox/mock-pay/${start.body.reference}`, { outcome });
  expect(paid.status).toBe(200);
  return start.body.reference as string;
}

beforeAll(async () => {
  await resetPricing();
  store = await signUpMerchant({ products: ['affiliates'] });
  expect((await json.put(store.agent, '/v1/merchant/domains', { domains: ['https://shop.example.com'] })).status).toBe(200);
  expect((await json.put(store.agent, '/v1/merchant/affiliates/program', PROGRAM)).status).toBe(200);
  await db.merchant.update({ where: { id: store.merchantId }, data: { liveEnabled: true, status: 'ACTIVE' } });
  liveKey = (await json.post(store.agent, '/v1/merchant/keys/roll', { mode: 'live' })).body.secretKey;
  testKey = (await json.post(store.agent, '/v1/merchant/keys/roll', { mode: 'test' })).body.secretKey;

  await clearLimits();
  const slug = (await db.merchant.findUniqueOrThrow({ where: { id: store.merchantId } })).slug;
  const email = `ada.${tag}@example.com`;
  const otp = await send(`/v1/join/${slug}/code`, { email });
  expect((await send(`/v1/join/${slug}`, { name: 'Ada Obi', email, otp: otp.body.testCode, acceptTerms: true })).status).toBe(201);
  code = (await db.affiliate.findFirstOrThrow({ where: { merchantId: store.merchantId, email } })).code;
  staff = await signInAdmin('FINANCE');
});

afterAll(resetPricing);

describe('Affiliates billing (A6)', () => {
  it('is free by default: nothing billed, nothing created', async () => {
    const b = await billing();
    expect(b.pricing.mode).toBe('free');
    expect(b.subscription).toBeNull();
    expect(await runBillingDay()).toEqual({ charged: 0, pastDue: 0, paused: 0 }); // free: the job does nothing at all
    expect(await db.subscription.count({ where: { merchantId: store.merchantId } })).toBe(0);
  });

  it('staff need a price to turn Subscription on, and only for currencies the account takes', async () => {
    const none = await json.put(staff.agent, '/v1/admin/billing/pricing', { ...PRICING, prices: {} });
    expect(none.status).toBe(400);
    const support = await signInAdmin('SUPPORT');
    expect((await json.put(support.agent, '/v1/admin/billing/pricing', PRICING)).status).toBe(403);
  });

  it('turning it on starts a trial for stores already using Affiliates, never a charge', async () => {
    const res = await json.put(staff.agent, '/v1/admin/billing/pricing', PRICING);
    expect(res.status).toBe(200);
    expect(res.body.trialsStarted).toBeGreaterThanOrEqual(1);
    const s = await db.subscription.findFirstOrThrow({ where: { merchantId: store.merchantId } });
    subId = s.id;
    expect(s).toMatchObject({ status: 'TRIALING', currency: 'NGN', amountKobo: 500_000n });
    expect(formatDay(s.trialEndsAt as Date)).toBe(formatDay(addDays(today(), 14)));
    expect(await db.subscriptionInvoice.count({ where: { subscriptionId: subId } })).toBe(0);
    expect(await mails('merchant_billing_trial_started')).toHaveLength(1);

    const b = await billing();
    expect(b.pricing).toMatchObject({ mode: 'subscription', priceKobo: '500000', currency: 'NGN', trialDays: 14, graceDays: 7 });
    expect(b.subscription).toMatchObject({ status: 'trialing', card: null, canAddCard: true, canPayNow: false, salesPaused: false });

    const list = await staff.agent.get('/v1/admin/billing');
    expect(list.status).toBe(200);
    expect(list.body.rows.find((r: { id: string }) => r.id === subId)).toMatchObject({ status: 'trialing', priceKobo: '500000', card: null });
  });

  it('reminds a store with no card 3 days before the trial ends', async () => {
    const ends = (await sub()).trialEndsAt as Date;
    await runBillingDay(at(addDays(ends, -5)));
    expect(await mails('merchant_billing_trial_ending')).toHaveLength(0);
    await runBillingDay(at(addDays(ends, -3)));
    await runBillingDay(at(addDays(ends, -2)));
    expect(await mails('merchant_billing_trial_ending')).toHaveLength(1);
  });

  it('adding a card is a small check, refunded at once; the trial carries on', async () => {
    const ref = await payOnPage('card');
    const inv = await db.subscriptionInvoice.findUniqueOrThrow({ where: { reference: ref } });
    expect(inv).toMatchObject({ kind: 'CARD', status: 'PAID', amountKobo: 5_000n });
    expect(inv.refundedAt).not.toBeNull();
    const s = await sub();
    expect(s).toMatchObject({ status: 'TRIALING', cardLast4: '4081' });
    expect(s.authorizationEnc).toBeTruthy();
    expect(s.authorizationEnc).not.toContain('AUTH_');

    // coming back from the page asks again: same answer, nothing doubles
    const back = await json.post(store.agent, '/v1/merchant/billing/confirm', { reference: ref });
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject({ status: 'refunded', kind: 'card' });
    expect(back.body.billing.subscription.card).toEqual({ brand: 'visa', last4: '4081' });
    expect(back.body.billing.invoices[0]).toMatchObject({ kind: 'card', status: 'refunded' });
  });

  it('charges the saved card when the trial ends, once', async () => {
    const ends = (await sub()).trialEndsAt as Date;
    // (totals count every store in the test database; this store's own invoices are checked below)
    expect((await runBillingDay(at(ends))).charged).toBeGreaterThanOrEqual(1);
    await runBillingDay(at(ends));
    const s = await sub();
    expect(s.status).toBe('ACTIVE');
    expect(formatDay(s.currentPeriodEnd as Date)).toBe(formatDay(addMonthsClamped(ends, 1)));
    const paid = await db.subscriptionInvoice.findMany({ where: { subscriptionId: subId, kind: 'PERIOD' } });
    expect(paid).toHaveLength(1);
    expect(paid[0]).toMatchObject({ status: 'PAID', auto: true, amountKobo: 500_000n });
    expect(await mails('merchant_billing_receipt')).toHaveLength(1);
  });

  it('a declined monthly charge makes the store past due; live sales go on during grace', async () => {
    const end = (await sub()).currentPeriodEnd as Date;
    await mockFailNext(subId);
    await runBillingDay(at(end));
    const s = await sub();
    expect(s.status).toBe('PAST_DUE');
    expect(formatDay(s.pastDueSince as Date)).toBe(formatDay(today(at(end))));
    expect(await db.subscriptionInvoice.count({ where: { subscriptionId: subId, status: 'FAILED' } })).toBe(1);
    expect(await mails('merchant_billing_failed')).toHaveLength(1);

    // still in grace (in real time the store fell behind just now)
    await db.subscription.update({ where: { id: subId }, data: { pastDueSince: today() } });
    expect((await sale(liveKey)).status).toBe(201);
  });

  it('after the grace days live sales stop being credited; test mode and clicks keep working', async () => {
    await db.subscription.update({ where: { id: subId }, data: { pastDueSince: addDays(today(), -8) } });
    const blocked = await sale(liveKey);
    expect(blocked.status).toBe(402);
    expect(blocked.body.error.code).toBe('subscription_unpaid');
    expect((await sale(testKey)).status).toBe(201);

    const b = await billing();
    expect(b.subscription).toMatchObject({ status: 'past_due', salesPaused: true, canPayNow: true, canAddCard: false });
    // paused: the store is told once, and the card isn't tried again on its own
    const before = await db.subscriptionInvoice.count({ where: { subscriptionId: subId } });
    expect((await runBillingDay()).paused).toBeGreaterThanOrEqual(1);
    await runBillingDay();
    expect(await db.subscriptionInvoice.count({ where: { subscriptionId: subId } })).toBe(before);
    expect(await mails('merchant_billing_paused')).toHaveLength(1);
    expect((await json.post(store.agent, '/v1/merchant/billing/checkout', { what: 'card' })).status).toBe(409);
  });

  it('a failed payment on the page changes nothing; paying turns sales back on at once', async () => {
    await payOnPage('pay', 'failed');
    expect((await sub()).status).toBe('PAST_DUE');

    const ref = await payOnPage('pay');
    const inv = await db.subscriptionInvoice.findUniqueOrThrow({ where: { reference: ref } });
    expect(inv).toMatchObject({ kind: 'PERIOD', status: 'PAID', auto: false });
    const s = await sub();
    expect(s.status).toBe('ACTIVE');
    expect(s.pastDueSince).toBeNull();
    expect(formatDay(s.currentPeriodEnd as Date)).toBe(formatDay(addMonthsClamped(today(), 1)));
    expect((await sale(liveKey)).status).toBe(201);
    expect((await json.post(store.agent, '/v1/merchant/billing/checkout', { what: 'pay' })).status).toBe(409);
  });

  it('staff can give free days', async () => {
    const before = (await sub()).currentPeriodEnd as Date;
    const res = await json.post(staff.agent, `/v1/admin/billing/subscriptions/${subId}/free-days`, { days: 10 });
    expect(res.status).toBe(200);
    expect(formatDay((await sub()).currentPeriodEnd as Date)).toBe(formatDay(addDays(before, 10)));
  });

  it('a currency with no price is not billed', async () => {
    await clearLimits();
    expect((await json.put(staff.agent, '/v1/admin/billing/pricing', { ...PRICING, prices: { GHS: 10_000 } })).status).toBe(200);
    expect((await billing()).subscription).toBeNull();
    expect((await sub()).status).toBe('CANCELLED');
    // a price again: a fresh trial, not a charge
    expect((await json.put(staff.agent, '/v1/admin/billing/pricing', PRICING)).status).toBe(200);
    expect((await billing()).subscription).toMatchObject({ status: 'trialing' });
  });

  it('switching back to Free never holds sales back', async () => {
    await db.subscription.update({ where: { id: subId }, data: { status: 'PAST_DUE', pastDueSince: addDays(today(), -30) } });
    expect((await sale(liveKey)).status).toBe(402);
    expect((await json.put(staff.agent, '/v1/admin/billing/pricing', { ...PRICING, mode: 'FREE' })).status).toBe(200);
    expect((await sale(liveKey)).status).toBe(201);
    expect((await billing()).pricing.mode).toBe('free');
  });

  it("the console shows the store's Affiliates: program, people, numbers per mode, subscription (A7)", async () => {
    const res = await staff.agent.get(`/v1/admin/merchants/${store.merchantId}/affiliates`);
    expect(res.status).toBe(200);
    const sold = await db.referral.count({ where: { merchantId: store.merchantId, mode: 'LIVE', status: 'APPROVED' } });
    expect(sold).toBeGreaterThan(0);
    expect(res.body).toMatchObject({
      enabled: true,
      setUp: true,
      program: { name: 'Billing Partners', structure: 'DIRECT', commission: '5% of every sale you make', approval: 'AUTO', paused: false },
      people: { active: 1, pending: 0 },
      live: { sales: { count: sold, amountKobo: String(sold * 1_000_000) }, paystack: null },
      // back on Free: still past due on record, but nothing is held back
      subscription: { id: subId, status: 'past_due', salesPaused: false },
    });
    expect(res.body.test.sales.count).toBeGreaterThan(0);
    expect((await staff.agent.get('/v1/admin/merchants/nope/affiliates')).status).toBe(404);
  });
});
```
