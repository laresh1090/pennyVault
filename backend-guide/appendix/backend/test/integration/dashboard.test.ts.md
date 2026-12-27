# backend/test/integration/dashboard.test.ts

Copy this file to `project/backend/test/integration/dashboard.test.ts`. 422 lines. Generated from the real code: do not edit here.

```ts
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db';
import { redis } from '../../src/redis';
import { paystack } from '../../src/lib/paystack';
import { AppError } from '../../src/lib/errors';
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
  graceDays: 14,
  discovery: 'AUTO',
};

interface Store {
  m: TestMerchant;
  key: string;
}

async function clearLimits() {
  const keys = [...(await redis.keys('rl:*')), ...(await redis.keys('otp:co:*')), ...(await redis.keys('confirm:*'))];
  if (keys.length) await redis.del(...keys);
}

async function setupStore(): Promise<Store> {
  const m = await signUpMerchant();
  expect((await json.put(m.agent, '/v1/merchant/rules', RULES)).status).toBe(200);
  expect((await json.put(m.agent, '/v1/merchant/domains', { domains: [shop.origin] })).status).toBe(200);
  const key = (await json.post(m.agent, '/v1/merchant/keys/roll', { mode: 'test' })).body.publicKey as string;
  await db.merchant.update({ where: { id: m.merchantId }, data: { paystackSubaccountTest: `ACCT_dash${m.merchantId.slice(-6)}` } });
  return { m, key };
}

const post = (path: string, body: object, token?: string) => {
  const r = request(app).post(path).set('Content-Type', 'application/json');
  return (token ? r.set('X-Checkout-Token', token) : r).send(body);
};

interface Buyer {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
}

const newBuyer = (over: Partial<Buyer> = {}): Buyer => ({ firstName: 'Ada', lastName: 'Buyer', email: `ada.dash${++n}.${Date.now()}@example.com`, phone: '08031234567', ...over });

/** A buyer goes through checkout and pays (mock Paystack). Returns the new plan's id. */
async function buy(store: Store, opts: { buyer?: Buyer; tenure?: number; product?: string; outcome?: 'success' | 'failed' } = {}) {
  await clearLimits();
  const buyer = opts.buyer ?? newBuyer();
  const tenure = opts.tenure ?? 6;
  const created = await request(app)
    .post(`/v1/checkout/sessions?key=${store.key}`)
    .set('Origin', shop.origin)
    .set('Content-Type', 'application/json')
    .send({ pageUrl: `${shop.origin}/products/${opts.product ?? 'smart-tv-55'}` });
  expect(created.status).toBe(201);
  const id = created.body.sessionId as string;
  const agreementHash = (await request(app).get(`/v1/checkout/sessions/${id}?tenure=${tenure}`)).body.agreement.hash as string;
  const started = await post(`/v1/checkout/sessions/${id}/start`, { tenure, agreementHash, ...buyer });
  expect(started.status).toBe(200);
  const token = (await post(`/v1/checkout/sessions/${id}/verify`, { code: started.body.testCode })).body.token as string;
  const pay = await post(`/v1/checkout/sessions/${id}/pay`, { agreementHash, autopay: true }, token);
  expect(pay.status).toBe(200);
  const reference = pay.body.reference as string;
  expect((await post(`/v1/sandbox/mock-pay/${reference}`, { outcome: opts.outcome ?? 'success' })).status).toBe(200);
  const st = await request(app).get(`/v1/checkout/sessions/${id}/status?reference=${reference}`);
  return { planId: st.body.planId as string | null, reference, buyer, sessionId: id };
}

const get = (s: Store, path: string) => s.m.agent.get(`/v1/merchant${path}`);
const act = (s: Store, path: string, body: object = {}) => json.post(s.m.agent, `/v1/merchant${path}`, body);
const setRole = (s: Store, role: 'OWNER' | 'ADMIN' | 'FINANCE' | 'SUPPORT' | 'DEVELOPER') =>
  db.merchantUser.updateMany({ where: { merchantId: s.m.merchantId }, data: { role } });

let a: Store;
let b: Store;

beforeAll(async () => {
  shop = await startDemoShop({ port: 0 });
  a = await setupStore();
  b = await setupStore();
});

beforeEach(clearLimits);

afterAll(async () => {
  await shop.close();
  await db.$disconnect();
});

describe('overview and badges', () => {
  it('starts at zero, then every number traces to rows', async () => {
    const fresh = await setupStore();
    const empty = await get(fresh, '/overview');
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ collectedKobo: '0', payments: 0, outstandingKobo: '0', dueNext30Kobo: '0', upcoming: [], activity: [], needsReview: 0 });
    expect(empty.body.plans).toEqual({ active: 0, overdue: 0, defaulted: 0, completed: 0, cancelled: 0, writtenOff: 0 });

    const { planId, reference } = await buy(fresh);
    const plan = await db.plan.findUniqueOrThrow({ where: { id: planId! }, include: { installments: { orderBy: { sequence: 'asc' } } } });
    const txn = await db.transaction.findUniqueOrThrow({ where: { paystackRef: reference } });
    const o = (await get(fresh, '/overview')).body;

    expect(o.collectedKobo).toBe(txn.amountKobo.toString());
    expect(o.paystackFeeKobo).toBe(txn.paystackFeeKobo.toString());
    expect(o.pvFeeKobo).toBe(txn.pvFeeKobo.toString());
    expect(o.merchantNetKobo).toBe(txn.merchantNetKobo.toString());
    expect(o.payments).toBe(1);
    expect(o.plans.active).toBe(1);
    expect(o.outstandingKobo).toBe((plan.totalKobo - plan.amountPaidKobo).toString());
    // installment 2 is due in about a month: inside the 30-day window or just outside it
    const second = plan.installments[1];
    expect(['0', second.amountKobo.toString()]).toContain(o.dueNext30Kobo);
    expect(o.upcoming[0]).toMatchObject({ planId, sequence: 2, tenure: 6, amountKobo: second.amountKobo.toString(), customer: 'Ada Buyer' });
    expect(o.upcoming).toHaveLength(5);
    expect(o.activity.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(['plan.created', 'payment.succeeded']));
    expect(o.activity.find((e: { type: string }) => e.type === 'plan.created').text).toContain('6-month plan');

    expect((await get(fresh, '/badges')).body).toEqual({ activePlans: 1, needsReview: 0 });
  });

  it('never shows another store’s numbers', async () => {
    const fresh = await setupStore();
    await buy(a);
    expect((await get(fresh, '/overview')).body.payments).toBe(0);
    expect((await get(fresh, '/badges')).body.activePlans).toBe(0);
  });
});

describe('plans list and detail', () => {
  it('filters, searches and pages', async () => {
    const s = await setupStore();
    const chidi = newBuyer({ firstName: 'Chidi', lastName: 'Okafor' });
    const p1 = await buy(s, { buyer: chidi });
    const p2 = await buy(s, { tenure: 3 });
    await act(s, `/plans/${p2.planId}/cancel`, { reason: 'Out of stock' });

    const all = (await get(s, '/plans')).body;
    expect(all.total).toBe(2);
    expect(all.counts).toMatchObject({ all: 2, active: 1, cancelled: 1, completed: 0 });
    expect(all.plans[0]).toMatchObject({ id: p2.planId, status: 'CANCELLED' }); // newest first
    expect(all.plans[1]).toMatchObject({ id: p1.planId, status: 'ACTIVE', paidCount: 1, tenure: 6, customer: { name: 'Chidi Okafor', email: chidi.email } });
    expect(all.plans[1].nextDueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    expect((await get(s, '/plans?status=active')).body.plans.map((p: { id: string }) => p.id)).toEqual([p1.planId]);
    expect((await get(s, '/plans?status=cancelled')).body.plans.map((p: { id: string }) => p.id)).toEqual([p2.planId]);
    expect((await get(s, '/plans?q=chidi%20okafor')).body.plans.map((p: { id: string }) => p.id)).toEqual([p1.planId]);
    expect((await get(s, `/plans?q=${encodeURIComponent(chidi.email)}`)).body.total).toBe(1);
    expect((await get(s, `/plans?q=${p2.planId}`)).body.plans[0].id).toBe(p2.planId);
    expect((await get(s, '/plans?q=smart')).body.total).toBe(2); // item name
    expect((await get(s, '/plans?q=nobody-here')).body.total).toBe(0);
    expect((await get(s, '/plans?page=2')).body.plans).toEqual([]);
    expect((await get(s, '/plans?status=weird')).status).toBe(400);
  });

  it('shows everything about one plan', async () => {
    const { planId, reference, buyer } = await buy(a);
    const res = await get(a, `/plans/${planId}`);
    expect(res.status).toBe(200);
    const d = res.body;
    expect(d.plan).toMatchObject({ id: planId, status: 'ACTIVE', tenure: 6, autopay: true, releasePolicy: 'ON_FULL_PAYMENT', releaseStatus: 'NOT_RELEASED', notes: '', feePaidBy: 'MERCHANT' });
    expect(d.customer).toMatchObject({ name: 'Ada Buyer', email: buyer.email, verified: true });
    expect(d.card).toMatchObject({ last4: '4081', brand: 'visa', active: true });
    expect(JSON.stringify(d)).not.toMatch(/AUTH_|authorizationCode/);
    expect(d.installments.map((i: { status: string }) => i.status)).toEqual(['PAID', 'UPCOMING', 'UPCOMING', 'UPCOMING', 'UPCOMING', 'UPCOMING']);
    expect(d.payments).toHaveLength(1);
    expect(d.payments[0]).toMatchObject({ reference, kind: 'FIRST_INSTALLMENT', sequence: 1, status: 'SUCCESS' });
    expect(d.refundableKobo).toBe(d.payments[0].amountKobo);
    const sum = d.installments.reduce((t: bigint, i: { amountKobo: string }) => t + BigInt(i.amountKobo), 0n);
    expect(sum.toString()).toBe(d.plan.totalKobo);
    expect(BigInt(d.plan.remainingKobo)).toBe(BigInt(d.plan.totalKobo) - BigInt(d.plan.amountPaidKobo));
    expect(d.activity.length).toBeGreaterThanOrEqual(2);
  });

  it('answers 404 for another store’s plan, and refuses live mode before approval', async () => {
    const { planId } = await buy(a);
    expect((await get(b, `/plans/${planId}`)).status).toBe(404);
    expect((await act(b, `/plans/${planId}/remind`)).status).toBe(404);
    expect((await act(b, `/plans/${planId}/cancel`, { reason: 'Not mine' })).status).toBe(404);
    expect((await a.m.agent.get(`/v1/merchant/plans/${planId}`).set('X-PV-Mode', 'live')).status).toBe(403);
  });
});

describe('plan actions', () => {
  it('sends a reminder once a day', async () => {
    const { planId, buyer } = await buy(a);
    const res = await act(a, `/plans/${planId}/remind`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ sentTo: buyer.email, sequence: 2 });
    const email = await db.notification.findFirstOrThrow({ where: { planId: planId!, template: 'customer_payment_reminder' } });
    expect(email).toMatchObject({ to: buyer.email, status: 'sent' });
    expect(email.data).toMatchObject({ sequence: '2', tenure: '6', overdue: '', card: 'Visa card ending 4081' });

    const again = await act(a, `/plans/${planId}/remind`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('already_reminded');
    expect(await db.auditLog.count({ where: { targetId: planId!, action: 'plan.reminded' } })).toBe(1);
  });

  it('releases the item once', async () => {
    const { planId } = await buy(a);
    expect((await act(a, `/plans/${planId}/release`)).body).toEqual({ releaseStatus: 'RELEASED' });
    expect((await db.plan.findUniqueOrThrow({ where: { id: planId! } })).releaseStatus).toBe('RELEASED');
    const again = await act(a, `/plans/${planId}/release`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('already_released');
  });

  it('keeps private notes', async () => {
    const { planId } = await buy(a);
    expect((await act(a, `/plans/${planId}/notes`, { notes: '  Collect at Ikeja branch  ' })).body).toEqual({ notes: 'Collect at Ikeja branch' });
    expect((await get(a, `/plans/${planId}`)).body.plan.notes).toBe('Collect at Ikeja branch');
    expect((await act(a, `/plans/${planId}/notes`, { notes: 'x'.repeat(2001) })).status).toBe(400);
    const log = await db.auditLog.findFirstOrThrow({ where: { targetId: planId!, action: 'plan.notes_updated' } });
    expect(JSON.stringify(log.after)).not.toContain('Ikeja'); // notes may be personal: not copied to the audit log
  });

  it('cancels with a partial refund', async () => {
    const { planId, reference, buyer } = await buy(a);
    const txn = await db.transaction.findUniqueOrThrow({ where: { paystackRef: reference } });
    const refund = txn.amountKobo / 2n;
    const spy = vi.spyOn(paystack, 'refund');

    expect((await act(a, `/plans/${planId}/cancel`, { refundKobo: (txn.amountKobo + 1n).toString(), reason: 'Out of stock' })).body.error.code).toBe('refund_too_large');
    expect((await act(a, `/plans/${planId}/cancel`, { reason: 'x' })).status).toBe(400);

    const res = await act(a, `/plans/${planId}/cancel`, { refundKobo: refund.toString(), reason: 'Out of stock' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'CANCELLED', refundedKobo: refund.toString(), refunds: 1 });
    expect(spy).toHaveBeenCalledWith({ mode: 'TEST', currency: 'NGN' }, expect.objectContaining({ transaction: reference, amount: refund }));
    spy.mockRestore();

    const plan = await db.plan.findUniqueOrThrow({ where: { id: planId! }, include: { installments: { orderBy: { sequence: 'asc' } } } });
    expect(plan).toMatchObject({ status: 'CANCELLED', autopay: false, nextDueDate: null });
    expect(plan.cancelledAt).not.toBeNull();
    expect(plan.installments.map((i) => i.status)).toEqual(['PAID', 'CANCELLED', 'CANCELLED', 'CANCELLED', 'CANCELLED', 'CANCELLED']);

    const after = await db.transaction.findUniqueOrThrow({ where: { id: txn.id }, include: { ledger: true } });
    expect(after).toMatchObject({ status: 'PARTIALLY_REFUNDED', refundedKobo: refund });
    expect(after.ledger.reduce((s, l) => s + l.amountKobo, 0n)).toBe(0n);
    expect(after.ledger.filter((l) => l.account === 'REFUND').map((l) => l.amountKobo)).toEqual([-refund]);
    expect(after.meta).toMatchObject({ refunds: [{ status: 'pending' }] });

    const email = await db.notification.findFirstOrThrow({ where: { planId: planId!, template: 'customer_plan_cancelled' } });
    expect(email).toMatchObject({ to: buyer.email, status: 'sent' });
    expect(email.data).toMatchObject({ reason: 'Out of stock', refund: expect.stringMatching(/^₦/) });

    const again = await act(a, `/plans/${planId}/cancel`, { reason: 'Again' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('plan_closed');
    expect((await act(a, `/plans/${planId}/remind`)).body.error.code).toBe('plan_closed');
    expect((await get(a, '/overview')).body.activity.some((e: { type: string }) => e.type === 'plan.cancelled')).toBe(true);
  });

  it('cancels with a full refund, or with none', async () => {
    const full = await buy(a);
    const txn = await db.transaction.findUniqueOrThrow({ where: { paystackRef: full.reference } });
    expect((await act(a, `/plans/${full.planId}/cancel`, { refundKobo: txn.amountKobo.toString(), reason: 'Customer changed their mind' })).status).toBe(200);
    expect((await db.transaction.findUniqueOrThrow({ where: { id: txn.id } })).status).toBe('REFUNDED');
    expect((await get(a, `/plans/${full.planId}`)).body.refundableKobo).toBe('0');

    const none = await buy(a);
    expect((await act(a, `/plans/${none.planId}/cancel`, { reason: 'Customer asked to stop' })).status).toBe(200);
    const t2 = await db.transaction.findUniqueOrThrow({ where: { paystackRef: none.reference }, include: { ledger: true } });
    expect(t2.status).toBe('SUCCESS');
    expect(t2.ledger.some((l) => l.account === 'REFUND')).toBe(false);
  });

  it('leaves the plan open when Paystack refuses the refund', async () => {
    const { planId, reference } = await buy(a);
    const spy = vi.spyOn(paystack, 'refund').mockRejectedValueOnce(new AppError(502, 'paystack_error', 'Insufficient balance for refund.'));
    const res = await act(a, `/plans/${planId}/cancel`, { refundKobo: '100000', reason: 'Out of stock' });
    spy.mockRestore();
    expect(res.status).toBe(502);
    expect(res.body.error).toMatchObject({ code: 'refund_failed', message: expect.stringContaining('Nothing was refunded') });
    expect((await db.plan.findUniqueOrThrow({ where: { id: planId! } })).status).toBe('ACTIVE');
    expect((await db.transaction.findUniqueOrThrow({ where: { paystackRef: reference } })).refundedKobo).toBe(0n);
    expect(await db.auditLog.count({ where: { targetId: planId!, action: 'plan.refund_failed' } })).toBe(1);
    // and it can be tried again
    expect((await act(a, `/plans/${planId}/cancel`, { refundKobo: '100000', reason: 'Out of stock' })).status).toBe(200);
  });

  it('checks roles: support can remind but not cancel, finance can cancel but not release', async () => {
    const s = await setupStore();
    const p1 = await buy(s);
    try {
      await setRole(s, 'SUPPORT');
      expect((await act(s, `/plans/${p1.planId}/remind`)).status).toBe(200);
      expect((await act(s, `/plans/${p1.planId}/cancel`, { reason: 'Nope' })).status).toBe(403);
      await setRole(s, 'FINANCE');
      expect((await act(s, `/plans/${p1.planId}/release`)).status).toBe(403);
      expect((await act(s, `/plans/${p1.planId}/notes`, { notes: 'hi' })).status).toBe(403);
      expect((await act(s, `/plans/${p1.planId}/cancel`, { reason: 'Finance cancels' })).status).toBe(200);
      await setRole(s, 'DEVELOPER');
      expect((await get(s, `/plans/${p1.planId}`)).status).toBe(200);
      expect((await act(s, `/plans/${p1.planId}/remind`)).status).toBe(403);
    } finally {
      await setRole(s, 'OWNER');
    }
  });
});

describe('customers', () => {
  it('lists customers with what they paid and owe, at this store only', async () => {
    const s = await setupStore();
    const other = await setupStore();
    const shared = newBuyer({ firstName: 'Bola', lastName: 'Shared' });
    const p1 = await buy(s, { buyer: shared });
    await buy(s, { buyer: shared, tenure: 3 });
    await buy(other, { buyer: shared }); // same person, another store

    const list = (await get(s, '/customers')).body;
    expect(list.total).toBe(1);
    const c = list.customers[0];
    expect(c).toMatchObject({ name: 'Bola Shared', email: shared.email, plans: 2 });
    const plans = await db.plan.findMany({ where: { merchantId: s.m.merchantId }, include: { installments: true } });
    const paid = plans.reduce((t, p) => t + p.amountPaidKobo, 0n);
    const owed = plans.flatMap((p) => p.installments).filter((i) => i.status !== 'PAID').reduce((t, i) => t + i.amountKobo, 0n);
    expect(c.paidKobo).toBe(paid.toString());
    expect(c.outstandingKobo).toBe(owed.toString());
    expect((await get(s, '/customers?q=bola')).body.total).toBe(1);
    expect((await get(s, '/customers?q=zzz')).body.total).toBe(0);

    const detail = (await get(s, `/customers/${c.id}`)).body;
    expect(detail.customer).toMatchObject({ name: 'Bola Shared', email: shared.email });
    expect(detail.plans).toHaveLength(2);
    expect(detail.payments).toHaveLength(2);
    expect(detail.plans.map((p: { id: string }) => p.id)).toContain(p1.planId);

    // the other store sees only its own plan with this person
    expect((await get(other, `/customers/${c.id}`)).body.plans).toHaveLength(1);
    // and a store that never sold to them can't look them up
    expect((await get(a, `/customers/${c.id}`)).status).toBe(404);
  });
});

describe('payments (payouts page)', () => {
  it('lists payments with fees and totals, and failed ones on request', async () => {
    const s = await setupStore();
    const ok1 = await buy(s);
    const ok2 = await buy(s, { tenure: 3 });
    await buy(s, { outcome: 'failed' });

    const paid = (await get(s, '/transactions')).body;
    expect(paid.total).toBe(2);
    const rows = await db.transaction.findMany({ where: { paystackRef: { in: [ok1.reference, ok2.reference] } } });
    const sum = (k: 'amountKobo' | 'paystackFeeKobo' | 'pvFeeKobo' | 'merchantNetKobo') => rows.reduce((t, r) => t + r[k], 0n).toString();
    expect(paid.totals).toMatchObject({ amountKobo: sum('amountKobo'), paystackFeeKobo: sum('paystackFeeKobo'), pvFeeKobo: sum('pvFeeKobo'), merchantNetKobo: sum('merchantNetKobo'), refundedKobo: '0' });
    expect(paid.payments[0]).toMatchObject({ reference: ok2.reference, kind: 'FIRST_INSTALLMENT', sequence: 1, customer: 'Ada Buyer', itemName: expect.any(String), tenure: 3 });

    const failed = (await get(s, '/transactions?status=failed')).body;
    expect(failed.total).toBe(1);
    expect(failed.payments[0]).toMatchObject({ status: 'FAILED', failureReason: 'Declined' });
    expect(failed.totals.amountKobo).toBe('0');
    expect((await get(s, '/transactions?status=all')).body.total).toBe(3);

    const today = new Date().toISOString().slice(0, 10);
    expect((await get(s, `/transactions?from=${today}&to=${today}`)).body.total).toBeGreaterThanOrEqual(1);
    expect((await get(s, '/transactions?from=2001-01-01&to=2001-01-31')).body.total).toBe(0);
    expect((await get(s, '/transactions?from=2026-02-30')).status).toBe(400);
    expect((await get(s, '/transactions?from=2026-03-02&to=2026-03-01')).body.error.code).toBe('bad_range');
  });

  it('exports CSV', async () => {
    const s = await setupStore();
    const p = await buy(s);
    const res = await get(s, '/transactions?format=csv');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="pennyvault-payments-test-\d{4}-\d{2}-\d{2}\.csv"/);
    const text = res.text.replace(/^\uFEFF/, '');
    const [head, row, ...rest] = text.trim().split('\r\n');
    expect(rest).toEqual([]);
    expect(head).toBe('Date,Reference,Status,Payment,Customer,Customer email,Item,Plan,Currency,Amount,Paystack fee,PennyVault fee,You receive,Refunded');
    const t = await db.transaction.findUniqueOrThrow({ where: { paystackRef: p.reference } });
    const major = (k: bigint) => `${k / 100n}.${(k % 100n).toString().padStart(2, '0')}`;
    expect(row).toContain(`,${p.reference},SUCCESS,First payment 1 of 6,Ada Buyer,`);
    expect(row.endsWith(`,NGN,${major(t.amountKobo)},${major(t.paystackFeeKobo)},${major(t.pvFeeKobo)},${major(t.merchantNetKobo)},0.00`)).toBe(true);
  });
});

describe('sandbox page', () => {
  it('opens a test checkout for a typed-in item or a catalog item', async () => {
    const res = await act(a, '/sandbox/checkout', { name: 'Toyota Corolla 2019', priceKobo: '1000000000' });
    expect(res.status).toBe(201);
    expect(res.body.checkoutUrl).toMatch(/\/checkout\/[a-z0-9]+$/);
    const s = await db.checkoutSession.findUniqueOrThrow({ where: { id: res.body.sessionId } });
    expect(s).toMatchObject({ mode: 'TEST', itemName: 'Toyota Corolla 2019', priceKobo: 1000000000n, merchantId: a.m.merchantId });
    expect(s.pageUrl).toMatch(/\/dashboard\/sandbox$/);
    const view = await request(app).get(`/v1/checkout/sessions/${s.id}`);
    expect(view.status).toBe(200);
    expect(view.body.plans.map((p: { tenure: number }) => p.tenure)).toEqual([3, 6]);

    const item = await json.post(a.m.agent, '/v1/merchant/catalog', { name: 'Chest freezer', priceKobo: '45000000' });
    expect(item.status).toBe(201);
    const fromCatalog = await act(a, '/sandbox/checkout', { productId: item.body.item.id });
    expect(fromCatalog.status).toBe(201);

    expect((await act(a, '/sandbox/checkout', { productId: 'nope' })).body.error.code).toBe('unknown_product');
    expect((await act(a, '/sandbox/checkout', { name: 'Gum', priceKobo: '1' })).status).toBe(422);
    expect((await act(a, '/sandbox/checkout', {})).status).toBe(400);
  });

  it('shows test events, emails included', async () => {
    const s = await setupStore();
    const { planId } = await buy(s);
    const events = (await get(s, '/sandbox/events')).body.events as { type: string; planId: string | null }[];
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['plan.created', 'payment.succeeded', 'email.sent']));
    expect(events.filter((e) => e.type === 'email.sent').every((e) => e.planId === planId)).toBe(true);
  });
});
```
