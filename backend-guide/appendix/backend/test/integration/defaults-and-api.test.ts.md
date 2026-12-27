# backend/test/integration/defaults-and-api.test.ts

Copy this file to `project/backend/test/integration/defaults-and-api.test.ts`. 239 lines. Generated from the real code: do not edit here.

```ts
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db';
import { addDays } from '../../src/lib/dates';
import { portalToken } from '../../src/lib/paylink';
import { clearFlagCache } from '../../src/lib/flags';
import { runCollections, runOverdue } from '../../src/services/collections';
import { app, json, signUpMerchant } from './helpers';
import { clearLimits, readyMerchant, RULES, signInAdmin, testPlan } from './admin-helpers';

/*
 * Defaulted plans (the store's choice and by hand), the server API's offline payments and buyer
 * details, one-time sign-in links, the worker health check, and staff settings (fee, switches).
 */

const api = (secretKey: string) => ({
  get: (path: string) => request(app).get(path).set('Authorization', `Bearer ${secretKey}`),
  post: (path: string, body: object = {}) => request(app).post(path).set('Authorization', `Bearer ${secretKey}`).set('Content-Type', 'application/json').send(body),
});

type Store = Awaited<ReturnType<typeof readyMerchant>>;

/** A store with the given rules, and one of its plans pushed into default (grace days 0). */
async function defaultedPlan(rules: object = {}, store?: Store) {
  const m = store ?? (await readyMerchant());
  if (Object.keys(rules).length) expect((await json.put(m.agent, '/v1/merchant/rules', { ...RULES, ...rules })).status).toBe(200);
  const { sessionId } = await testPlan(m.secretKey);
  const planId = (await db.plan.findFirstOrThrow({ where: { checkoutId: sessionId } })).id;
  const due = (await db.installment.findFirstOrThrow({ where: { planId, sequence: 2 } })).dueDate;
  const r = await runOverdue({ planId, on: addDays(due, 1) });
  expect(r.defaulted).toBe(1);
  return { m, planId, due };
}

const plan = (id: string) => db.plan.findUniqueOrThrow({ where: { id }, include: { installments: { orderBy: { sequence: 'asc' } } } });
const defaultedEmail = async (planId: string) => (await db.notification.findFirstOrThrow({ where: { planId, template: 'merchant_plan_defaulted' } })).data as Record<string, string>;

beforeEach(clearLimits);

afterAll(async () => {
  await db.$disconnect();
});

describe('defaulted plans: the store chooses', () => {
  it('keep charging (the default): the plan stays defaulted and is still charged', async () => {
    const { planId } = await defaultedPlan();
    const p = await plan(planId);
    expect(p).toMatchObject({ status: 'DEFAULTED', chargesStopped: false });
    expect((await defaultedEmail(planId)).action).toMatch(/keep charging/);
  });

  it('stop charging: no automatic charges, then the store resumes them', async () => {
    const { m, planId, due } = await defaultedPlan({ defaultAction: 'STOP_CHARGING' });
    expect((await plan(planId)).chargesStopped).toBe(true);
    expect((await defaultedEmail(planId)).action).toMatch(/stopped/);
    expect((await runCollections({ planId, on: addDays(due, 31) })).charges).toBe(0);

    const resumed = await json.post(m.agent, `/v1/merchant/plans/${planId}/charges/resume`);
    expect(resumed.status).toBe(200);
    expect((await plan(planId)).chargesStopped).toBe(false);
    const detail = await m.agent.get(`/v1/merchant/plans/${planId}`);
    expect(detail.body.plan).toMatchObject({ chargesStopped: false, defaultAction: 'STOP_CHARGING' });
  });

  it('collections: needs the partner email; test plans are handed to the store itself, once', async () => {
    const m = await readyMerchant();
    const refused = await json.put(m.agent, '/v1/merchant/rules', { defaultAction: 'COLLECTIONS' });
    expect(refused.status).toBe(400);
    expect(refused.body.error.details.collectionsEmail).toBeTruthy();

    const { planId } = await defaultedPlan({ defaultAction: 'COLLECTIONS', collectionsEmail: 'Agency@Example.com' }, m);
    const p = await plan(planId);
    expect(p.collectionsAt).toBeTruthy();
    expect(p.chargesStopped).toBe(true);
    const handover = await db.notification.findFirstOrThrow({ where: { planId, template: 'collections_handover' } });
    expect(handover.to).toBe(m.email); // test mode: never the real agency
    expect(handover.data).toMatchObject({ customerEmail: expect.stringContaining('@example.com'), test: expect.stringContaining('agency@example.com') });

    const again = await json.post(m.agent, `/v1/merchant/plans/${planId}/collections`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('already_sent');
  });

  it('write off by hand: closed, unpaid installments cancelled, the loss recorded; the API shows it', async () => {
    const { m, planId } = await defaultedPlan();
    const before = await plan(planId);
    const res = await json.post(m.agent, `/v1/merchant/plans/${planId}/write-off`, { reason: 'Buyer moved abroad' });
    expect(res.status).toBe(200);
    const p = await plan(planId);
    expect(p.status).toBe('WRITTEN_OFF');
    expect(p.installments.filter((i) => i.status === 'CANCELLED')).toHaveLength(before.installments.filter((i) => i.status !== 'PAID').length);
    expect(p.writtenOffKobo! > 0n).toBe(true);

    expect((await json.post(m.agent, `/v1/merchant/plans/${planId}/write-off`, { reason: 'again' })).status).toBe(409);
    const viaApi = await api(m.secretKey).get(`/v1/plans/${planId}`);
    expect(viaApi.body).toMatchObject({ status: 'WRITTEN_OFF', writtenOffKobo: p.writtenOffKobo!.toString(), chargesStopped: true });
    const list = await m.agent.get('/v1/merchant/plans?status=written_off');
    expect(list.body.plans.map((x: { id: string }) => x.id)).toContain(planId);
  });

  it('write off as the store setting, straight after the plan defaults', async () => {
    const { planId } = await defaultedPlan({ defaultAction: 'WRITE_OFF' });
    expect((await plan(planId)).status).toBe('WRITTEN_OFF');
    expect((await defaultedEmail(planId)).action).toMatch(/written off/);
  });

  it('only a defaulted plan can be written off or sent to collections', async () => {
    const m = await readyMerchant();
    const planId = (await db.plan.findFirstOrThrow({ where: { merchantId: m.merchantId } })).id;
    expect((await json.post(m.agent, `/v1/merchant/plans/${planId}/write-off`, { reason: 'too early' })).body.error.code).toBe('not_defaulted');
    expect((await json.post(m.agent, `/v1/merchant/plans/${planId}/collections`)).body.error.code).toBe('not_defaulted');
  });
});

describe('server API', () => {
  it('records and undoes an offline payment; staff can turn offline payments off for a store', async () => {
    const m = await readyMerchant();
    const planId = (await db.plan.findFirstOrThrow({ where: { merchantId: m.merchantId } })).id;
    const paidOn = new Date().toISOString().slice(0, 10);
    const made = await api(m.secretKey).post(`/v1/plans/${planId}/offline-payments`, { sequence: 2, method: 'cash', paidOn, reference: 'RCPT-9' });
    expect(made.status).toBe(201);
    expect(made.body.reference).toMatch(/^pv_off_/);
    expect(made.body.plan.installments[1].status).toBe('PAID');
    const txn = await db.transaction.findUniqueOrThrow({ where: { paystackRef: made.body.reference } });
    expect(txn).toMatchObject({ manual: true, recordedById: null, currency: 'NGN' });
    expect((await db.auditLog.findFirstOrThrow({ where: { targetId: txn.id, action: 'payment.recorded_offline' } })).actorType).toBe('API_KEY');

    const undone = await api(m.secretKey).post(`/v1/plans/${planId}/offline-payments/${made.body.reference}/void`, { reason: 'Wrong plan' });
    expect(undone.status).toBe(200);
    expect(undone.body.plan.installments[1].status).not.toBe('PAID');

    await db.merchantFlag.create({ data: { merchantId: m.merchantId, key: 'offline_payments', enabled: false } });
    clearFlagCache();
    const off = await api(m.secretKey).post(`/v1/plans/${planId}/offline-payments`, { sequence: 2, method: 'cash', paidOn });
    expect(off.status).toBe(403);
    await db.merchantFlag.deleteMany({ where: { merchantId: m.merchantId } });
    clearFlagCache();
  });

  it("fills the checkout with the buyer's details the store sends", async () => {
    const m = await readyMerchant(['testPlan']);
    const made = await api(m.secretKey).post('/v1/sessions', {
      item: { name: 'Fridge', priceKobo: '9000000' },
      customer: { firstName: 'Kemi', lastName: 'Ade', email: 'KEMI@example.com', phone: '0803 123 4567' },
    });
    expect(made.status).toBe(201);
    const page = await request(app).get(`/v1/checkout/sessions/${made.body.id}`);
    expect(page.body.session.prefill).toEqual({ firstName: 'Kemi', lastName: 'Ade', email: 'kemi@example.com', phone: '+2348031234567' });

    const bad = await api(m.secretKey).post('/v1/sessions', { item: { name: 'Fridge', priceKobo: '9000000' }, customer: { phone: '12' } });
    expect(bad.status).toBe(400);
  });
});

describe('sign-in links and health', () => {
  it('a sign-in link from an email works once', async () => {
    const m = await readyMerchant();
    const p = await db.plan.findFirstOrThrow({ where: { merchantId: m.merchantId } });
    const token = portalToken(p.customerId);
    const post = () => request(app).post('/v1/portal/auth/link').set('Content-Type', 'application/json').send({ token });
    expect((await post()).status).toBe(200);
    const second = await post();
    expect(second.status).toBe(410);
    expect(second.body.error.code).toBe('link_used');
  });

  it('worker health: without Redis the jobs run in the API, so it is always ok', async () => {
    const res = await request(app).get('/health/worker');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, worker: 'inline' });
  });
});

describe('staff settings', () => {
  it("the fee for new stores; finance and super admins change it, support can't", async () => {
    const support = await signInAdmin('SUPPORT');
    expect((await support.agent.put('/v1/admin/settings/fee').set('Content-Type', 'application/json').send({ defaultFeeBps: 700 })).status).toBe(403);

    const boss = await signInAdmin('SUPER_ADMIN');
    const put = (body: object) => boss.agent.put('/v1/admin/settings/fee').set('Content-Type', 'application/json').send(body);
    try {
      expect((await put({ defaultFeeBps: 700, applyTo: 'new' })).status).toBe(200);
      expect((await boss.agent.get('/v1/admin/settings')).body.fee.defaultFeeBps).toBe(700);
      const fresh = await signUpMerchant();
      expect((await db.merchant.findUniqueOrThrow({ where: { id: fresh.merchantId } })).pvFeeBps).toBe(700);
      expect((await put({ defaultFeeBps: 5000 })).status).toBe(400);
    } finally {
      expect((await put({ defaultFeeBps: 500, applyTo: 'new' })).status).toBe(200);
    }
  });

  it('switches per store override the global one, and go back to it', async () => {
    const boss = await signInAdmin('SUPER_ADMIN');
    const m = await signUpMerchant();
    const put = (body: object) => boss.agent.put(`/v1/admin/merchants/${m.merchantId}/flags/sms_enabled`).set('Content-Type', 'application/json').send(body);
    const on = await put({ enabled: true });
    expect(on.status).toBe(200);
    expect(on.body.find((f: { key: string }) => f.key === 'sms_enabled')).toMatchObject({ override: true, enabled: true });
    const back = await put({ enabled: null });
    expect(back.body.find((f: { key: string }) => f.key === 'sms_enabled').override).toBeNull();
    expect((await boss.agent.put(`/v1/admin/merchants/${m.merchantId}/flags/signups_enabled`).set('Content-Type', 'application/json').send({ enabled: false })).status).toBe(400);
    const all = await boss.agent.get('/v1/admin/flags');
    expect(all.body.map((f: { key: string }) => f.key)).toEqual(expect.arrayContaining(['sms_enabled', 'offline_payments', 'autopay_enabled', 'signups_enabled']));
  });

  it('lists failing webhooks across stores', async () => {
    const boss = await signInAdmin('OPS');
    const res = await boss.agent.get('/v1/admin/webhooks?status=failed');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ stats: { failedLast7Days: expect.any(Number) }, deliveries: expect.any(Array) });
  });
});

describe('currency', () => {
  it('a store with no running plans can change currency; amounts are never converted', async () => {
    const m = await signUpMerchant();
    const list = await m.agent.get('/v1/merchant/currencies');
    expect(list.body.installments).toEqual(expect.arrayContaining(['NGN', 'GHS', 'KES', 'ZAR', 'USD']));
    expect((await json.put(m.agent, '/v1/merchant/currency', { currency: 'EUR' })).body.error.code).toBe('currency_not_supported');
    const res = await json.put(m.agent, '/v1/merchant/currency', { currency: 'GHS' });
    expect(res.status).toBe(200);
    expect(res.body.currency).toBe('GHS');
    expect(res.body.bank).toBeNull();
  });

  it("a store with plans running can't", async () => {
    const m = await readyMerchant();
    const res = await json.put(m.agent, '/v1/merchant/currency', { currency: 'GHS' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('plans_running');
  });

  it('sign-up: installments need a currency Paystack takes', async () => {
    await expect(signUpMerchant({ country: 'GB', currency: 'GBP' })).rejects.toThrow(/currency/);
    const gh = await signUpMerchant({ country: 'GH', currency: 'GHS' });
    expect((await db.merchant.findUniqueOrThrow({ where: { id: gh.merchantId } })).currency).toBe('GHS');
  });
});
```
