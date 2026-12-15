import request from 'supertest';
import argon2 from 'argon2';
import { authenticator } from 'otplib';
import type { AdminRole } from '@prisma/client';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db';
import { redis } from '../../src/redis';
import { encrypt } from '../../src/lib/crypto';
import { reconcile, runCleanup } from '../../src/services/reconciliation';
import { app, json, signUpMerchant, type TestMerchant } from './helpers';

/*
 * M10: going live. A business finishes the Get started list and submits; staff sign in to the
 * admin console (password + authenticator code) and approve, reject, suspend or reactivate it;
 * live mode opens; reconciliation and cleanup run.
 */

let n = 0;
const PASSWORD = 'Admin-Pass-2026!';

async function clearLimits() {
  const keys = [...(await redis.keys('rl:*')), ...(await redis.keys('otp:co:*')), ...(await redis.keys('confirm:*'))];
  if (keys.length) await redis.del(...keys);
}

beforeEach(clearLimits);

// ---------------------------------------------------------------- staff

interface Staff {
  agent: ReturnType<typeof request.agent>;
  id: string;
  email: string;
  secret: string;
}

async function makeAdmin(role: AdminRole = 'SUPER_ADMIN'): Promise<Omit<Staff, 'agent'>> {
  const secret = authenticator.generateSecret();
  const email = `staff${++n}.${Date.now()}@pennyvault.test`;
  const a = await db.adminUser.create({ data: { email, name: `Staff ${n}`, role, passwordHash: await argon2.hash(PASSWORD), totpSecretEnc: encrypt(secret) } });
  return { id: a.id, email, secret };
}

async function signInAdmin(role: AdminRole = 'SUPER_ADMIN'): Promise<Staff> {
  const s = await makeAdmin(role);
  const agent = request.agent(app);
  const res = await json.post(agent, '/v1/admin/auth/login', { email: s.email, password: PASSWORD, totp: authenticator.generate(s.secret) });
  expect(res.status).toBe(200);
  return { ...s, agent };
}

// ---------------------------------------------------------------- a business ready for review

const RULES = {
  allowedTenures: [3, 6],
  markupBpsByTenure: { '3': 500, '6': 1000 },
  minFirstPaymentBps: 0,
  feePaidBy: 'MERCHANT',
  releasePolicy: 'MERCHANT_DECIDES',
  graceDays: 0,
  minPriceKobo: '100000',
};
const post = (path: string, body: object, headers: Record<string, string> = {}) => request(app).post(path).set('Content-Type', 'application/json').set(headers).send(body);

/** Sign up, then do the whole Get started list except what `skip` names. */
async function readyMerchant(skip: ('profile' | 'bank' | 'domain' | 'testPlan')[] = []): Promise<TestMerchant & { secretKey: string }> {
  const m = await signUpMerchant();
  expect((await json.put(m.agent, '/v1/merchant/rules', RULES)).status).toBe(200);
  const secretKey = (await json.post(m.agent, '/v1/merchant/keys/roll', { mode: 'test' })).body.secretKey as string;
  if (!skip.includes('profile')) expect((await json.put(m.agent, '/v1/merchant/profile', { phone: '08031234567', rcNumber: 'RC123456' })).status).toBe(200);
  if (!skip.includes('bank')) expect((await json.post(m.agent, '/v1/merchant/bank', { bankCode: '058', accountNumber: '0123456789' })).status).toBe(200);
  if (!skip.includes('domain')) expect((await json.put(m.agent, '/v1/merchant/domains', { domains: ['https://shop.example.com'] })).status).toBe(200);
  if (!skip.includes('testPlan')) await testPlan(secretKey);
  return { ...m, secretKey };
}

/** A buyer gets as far as Paystack's page: the payment is started, not paid. */
async function startPayment(secretKey: string) {
  const made = await request(app)
    .post('/v1/sessions')
    .set('Authorization', `Bearer ${secretKey}`)
    .set('Content-Type', 'application/json')
    .send({ item: { name: 'Standing fan', priceKobo: '6000000' }, returnUrl: 'https://shop.example.com/thanks' });
  expect(made.status).toBe(201);
  const id = made.body.id as string;
  await clearLimits();
  const agreementHash = (await request(app).get(`/v1/checkout/sessions/${id}?tenure=3`)).body.agreement.hash as string;
  const started = await post(`/v1/checkout/sessions/${id}/start`, { tenure: 3, agreementHash, firstName: 'Ada', lastName: 'Buyer', email: `buyer${++n}.${Date.now()}@example.com`, phone: '08031234567' });
  expect(started.status).toBe(200);
  const token = (await post(`/v1/checkout/sessions/${id}/verify`, { code: started.body.testCode })).body.token as string;
  const pay = await post(`/v1/checkout/sessions/${id}/pay`, { agreementHash, autopay: true }, { 'X-Checkout-Token': token });
  expect(pay.status).toBe(200);
  return { sessionId: id, reference: pay.body.reference as string };
}

/** One paid test plan, bought through a server-made session (mock Paystack). */
async function testPlan(secretKey: string) {
  const { sessionId, reference } = await startPayment(secretKey);
  expect((await post(`/v1/sandbox/mock-pay/${reference}`, { outcome: 'success' })).status).toBe(200);
  const st = await request(app).get(`/v1/checkout/sessions/${sessionId}/status?reference=${reference}`);
  expect(st.body.planId).toBeTruthy();
  return { sessionId, reference };
}

const live = (a: TestMerchant['agent'], path: string) => a.get(path).set('X-PV-Mode', 'live');

// ================================================================ staff sign-in

describe('admin sign-in', () => {
  it('needs the password and a fresh authenticator code, and a code works once', async () => {
    const s = await makeAdmin('OPS');
    const agent = request.agent(app);
    expect((await json.post(agent, '/v1/admin/auth/login', { email: s.email, password: PASSWORD })).status).toBe(400);
    expect((await json.post(agent, '/v1/admin/auth/login', { email: s.email, password: PASSWORD, totp: '000000' })).status).toBe(401);
    expect((await json.post(agent, '/v1/admin/auth/login', { email: s.email, password: 'wrong-password', totp: authenticator.generate(s.secret) })).status).toBe(401);

    const code = authenticator.generate(s.secret);
    const ok = await json.post(agent, '/v1/admin/auth/login', { email: s.email, password: PASSWORD, totp: code });
    expect(ok.status).toBe(200);
    expect(ok.body.admin).toMatchObject({ email: s.email, role: 'OPS' });
    expect(ok.body.admin.permissions).toEqual(expect.arrayContaining(['read', 'review', 'payments']));
    expect(ok.body.admin.permissions).not.toContain('fee');

    // the same code again is refused, even with the right password
    expect((await json.post(request.agent(app), '/v1/admin/auth/login', { email: s.email, password: PASSWORD, totp: code })).status).toBe(401);

    expect((await agent.get('/v1/admin/auth/me')).body.admin.email).toBe(s.email);
    expect((await json.post(agent, '/v1/admin/auth/logout')).status).toBe(200);
    expect((await agent.get('/v1/admin/auth/me')).status).toBe(401);
  });

  it('keeps merchants and strangers out, and a disabled admin', async () => {
    expect((await request(app).get('/v1/admin/overview')).status).toBe(401);
    const m = await signUpMerchant();
    expect((await m.agent.get('/v1/admin/merchants')).status).toBe(401);

    const s = await signInAdmin('SUPPORT');
    expect((await s.agent.get('/v1/admin/overview')).status).toBe(200);
    await db.adminUser.update({ where: { id: s.id }, data: { active: false } });
    expect((await s.agent.get('/v1/admin/overview')).status).toBe(401);
  });
});

// ================================================================ review

describe('submit for review', () => {
  it('lists what is missing, then submits once', async () => {
    const m = await readyMerchant(['domain', 'testPlan']);
    const early = await json.post(m.agent, '/v1/merchant/review/submit');
    expect(early.status).toBe(400);
    expect(early.body.error.code).toBe('not_ready');
    expect(early.body.error.details.missing).toHaveLength(2);

    expect((await json.put(m.agent, '/v1/merchant/domains', { domains: ['https://shop.example.com'] })).status).toBe(200);
    await testPlan(m.secretKey);
    const me = (await m.agent.get('/v1/auth/me')).body;
    expect(me.checklist).toMatchObject({ profile: true, bank: true, domain: true, testPlan: true, submitted: false, readyToSubmit: true });

    const sent = await json.post(m.agent, '/v1/merchant/review/submit');
    expect(sent.status).toBe(200);
    expect(sent.body.merchant.status).toBe('PENDING_REVIEW');
    expect(sent.body.checklist.submitted).toBe(true);
    expect((await json.post(m.agent, '/v1/merchant/review/submit')).status).toBe(409);

    // the PennyVault team is told
    const mail = await db.notification.findFirst({ where: { template: 'ops_review_request', dedupeKey: { startsWith: `review-request:${m.merchantId}:` } } });
    expect(mail).toBeTruthy();
    // live mode is still closed
    expect((await live(m.agent, '/v1/auth/me')).status).toBe(403);
  });
});

describe('approve, reject, suspend', () => {
  it('approving opens live mode with a live subaccount; the business makes live keys', async () => {
    const m = await readyMerchant();
    expect((await json.post(m.agent, '/v1/merchant/review/submit')).status).toBe(200);
    const s = await signInAdmin('OPS');

    const queue = await s.agent.get('/v1/admin/merchants?status=PENDING_REVIEW');
    expect(queue.body.merchants.map((x: { id: string }) => x.id)).toContain(m.merchantId);
    const detail = await s.agent.get(`/v1/admin/merchants/${m.merchantId}`);
    expect(detail.body.checklist.missing).toEqual([]);
    expect(detail.body.subaccounts.live).toBeNull();

    // OPS can't change the fee while approving
    expect((await json.post(s.agent, `/v1/admin/merchants/${m.merchantId}/approve`, { pvFeeBps: 100 })).status).toBe(403);
    const ok = await json.post(s.agent, `/v1/admin/merchants/${m.merchantId}/approve`, { note: 'Documents checked' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: 'ACTIVE', liveEnabled: true });
    expect(ok.body.subaccounts.live).toMatch(/^ACCT_/);
    expect((await json.post(s.agent, `/v1/admin/merchants/${m.merchantId}/approve`)).status).toBe(409);

    // the dashboard can switch to live, and live keys can be made
    const me = await live(m.agent, '/v1/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.mode).toBe('live');
    const keys = await json.post(m.agent, '/v1/merchant/keys/roll', { mode: 'live' });
    expect(keys.status).toBe(200);
    expect(keys.body.secretKey).toMatch(/^sk_live_/);
    const plans = await request(app).get('/v1/plans?merchantRef=nothing').set('Authorization', `Bearer ${keys.body.secretKey}`);
    expect(plans.status).toBe(200);
    expect(plans.body.data).toEqual([]);

    // emailed and audited
    expect(await db.notification.count({ where: { template: 'merchant_review_approved', dedupeKey: { startsWith: `approved:${m.merchantId}:` } } })).toBe(1);
    const audit = await s.agent.get(`/v1/admin/audit?merchantId=${m.merchantId}&action=merchant.approve`);
    expect(audit.body.entries).toHaveLength(1);
    expect(audit.body.entries[0]).toMatchObject({ actorType: 'ADMIN', actorId: s.id, actorName: expect.any(String) });
  });

  it('rejecting needs a reason; the business keeps test mode and can submit again', async () => {
    const m = await readyMerchant();
    expect((await json.post(m.agent, '/v1/merchant/review/submit')).status).toBe(200);
    const s = await signInAdmin();
    expect((await json.post(s.agent, `/v1/admin/merchants/${m.merchantId}/reject`, {})).status).toBe(400);
    const no = await json.post(s.agent, `/v1/admin/merchants/${m.merchantId}/reject`, { reason: 'Your RC number does not match the business name.' });
    expect(no.status).toBe(200);
    expect(no.body).toMatchObject({ status: 'REJECTED', liveEnabled: false, reviewNote: 'Your RC number does not match the business name.' });

    const me = (await m.agent.get('/v1/auth/me')).body;
    expect(me.merchant.reviewNote).toContain('RC number');
    await testPlan(m.secretKey); // test mode still works
    expect((await json.post(m.agent, '/v1/merchant/review/submit')).body.merchant.status).toBe('PENDING_REVIEW');
  });

  it('suspending closes the dashboard, the API and the widget; reactivating restores them', async () => {
    const m = await readyMerchant();
    const s = await signInAdmin('OPS');
    expect((await json.post(s.agent, `/v1/admin/merchants/${m.merchantId}/suspend`, { reason: 'Customer complaints under review' })).body.status).toBe('SUSPENDED');

    expect((await m.agent.get('/v1/auth/me')).status).toBe(401); // signed out
    expect((await request(app).get('/v1/plans?merchantRef=x').set('Authorization', `Bearer ${m.secretKey}`)).status).toBe(403);
    expect((await json.post(s.agent, `/v1/admin/merchants/${m.merchantId}/suspend`, { reason: 'Again, please' })).status).toBe(409);

    const back = await json.post(s.agent, `/v1/admin/merchants/${m.merchantId}/reactivate`);
    // never approved, so back to onboarding (not live)
    expect(back.body).toMatchObject({ status: 'ONBOARDING', liveEnabled: false });
    expect((await request(app).get('/v1/plans?merchantRef=x').set('Authorization', `Bearer ${m.secretKey}`)).status).toBe(200);
  });

  it('only allowed roles can decide; finance sets the fee', async () => {
    const m = await readyMerchant(['testPlan']);
    const support = await signInAdmin('SUPPORT');
    expect((await support.agent.get(`/v1/admin/merchants/${m.merchantId}`)).status).toBe(200);
    expect((await json.post(support.agent, `/v1/admin/merchants/${m.merchantId}/suspend`, { reason: 'Not my call to make' })).status).toBe(403);
    expect((await json.put(support.agent, `/v1/admin/merchants/${m.merchantId}/fee`, { pvFeeBps: 100 })).status).toBe(403);

    const finance = await signInAdmin('FINANCE');
    expect((await json.put(finance.agent, `/v1/admin/merchants/${m.merchantId}/fee`, { pvFeeBps: 5000 })).status).toBe(400);
    const fee = await json.put(finance.agent, `/v1/admin/merchants/${m.merchantId}/fee`, { pvFeeBps: 120, pvFeeCapKobo: '500000' });
    expect(fee.status).toBe(200);
    expect(fee.body).toMatchObject({ pvFeeBps: 120, pvFeeCapKobo: '500000' });
    expect((await json.post(finance.agent, `/v1/admin/merchants/${m.merchantId}/approve`)).status).toBe(403);
  });
});

// ================================================================ payments, reconciliation, flags

describe('payments and reconciliation', () => {
  it('a payment waiting for review is listed and can be closed with a note', async () => {
    const m = await readyMerchant(['testPlan']);
    const { reference } = await testPlan(m.secretKey);
    const t = await db.transaction.update({ where: { paystackRef: reference }, data: { needsReview: true, reviewNote: 'Amount differs' } });
    const s = await signInAdmin('FINANCE');

    const list = await s.agent.get(`/v1/admin/transactions?review=true&merchantId=${m.merchantId}`);
    expect(list.body.transactions.map((x: { id: string }) => x.id)).toEqual([t.id]);
    expect((await s.agent.get('/v1/admin/overview')).body.paymentsNeedingReview.test).toBeGreaterThanOrEqual(1);

    expect((await json.post(s.agent, `/v1/admin/transactions/${t.id}/resolve`, { note: 'x' })).status).toBe(400);
    const done = await json.post(s.agent, `/v1/admin/transactions/${t.id}/resolve`, { note: 'Refunded the difference in Paystack' });
    expect(done.status).toBe(200);
    const after = await db.transaction.findUniqueOrThrow({ where: { id: t.id } });
    expect(after.needsReview).toBe(false);
    expect(after.reviewNote).toContain('Refunded the difference');
    expect((await json.post(s.agent, `/v1/admin/transactions/${t.id}/resolve`, { note: 'Twice is too many' })).status).toBe(409);
  });

  it('reconciliation applies a missed payment, fails abandoned ones and flags differences', async () => {
    const m = await readyMerchant(['testPlan']);
    const paid = await testPlan(m.secretKey);
    const plan = await db.transaction.findUniqueOrThrow({ where: { paystackRef: paid.reference } });

    // another buyer paid at "Paystack" three hours ago, but the webhook never came
    const now = new Date();
    const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
    const started = await startPayment(m.secretKey);
    const missed = await db.transaction.update({ where: { paystackRef: started.reference }, data: { createdAt: hoursAgo(3) } });
    const store = await db.merchant.findUniqueOrThrow({ where: { id: m.merchantId } });
    const { mockPayment } = await import('../../src/lib/paystack');
    await mockPayment({ reference: missed.paystackRef, outcome: 'success', amount: missed.amountKobo, currency: 'NGN', email: 'late@example.com', pvFee: missed.pvFeeKobo, subaccount: store.paystackSubaccountTest });
    const base = { mode: 'TEST' as const, merchantId: m.merchantId, customerId: plan.customerId, planId: plan.planId, amountKobo: 2_000_000n };
    // a payment page left open for two days
    const abandoned = await db.transaction.create({ data: { ...base, kind: 'PAYOFF', paystackRef: `pv_rec_gone_${Date.now()}`, createdAt: hoursAgo(48) } });
    // too new to touch
    const fresh = await db.transaction.create({ data: { ...base, kind: 'PAYOFF', paystackRef: `pv_rec_new_${Date.now()}`, createdAt: hoursAgo(1) } });
    // recorded as paid, but "Paystack" has a different amount
    await db.transaction.update({ where: { id: plan.id }, data: { amountKobo: plan.amountKobo + 1n } });

    const run = await reconcile('TEST', now);
    const found = run.mismatches as { kind: string; transactionId: string }[];
    expect(found).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'missed_webhook', transactionId: missed.id }), expect.objectContaining({ kind: 'amount_mismatch', transactionId: plan.id })]));
    expect((await db.transaction.findUniqueOrThrow({ where: { id: abandoned.id } })).status).toBe('FAILED');
    expect((await db.transaction.findUniqueOrThrow({ where: { id: fresh.id } })).status).toBe('PENDING');
    // the missed payment made its plan
    expect((await db.transaction.findUniqueOrThrow({ where: { id: missed.id } })).planId).toBeTruthy();
    expect(await db.notification.count({ where: { template: 'ops_alert', dedupeKey: `reconcile:TEST:${run.date.toISOString().slice(0, 10)}` } })).toBe(1);

    // a second run the same day replaces the first
    const again = await reconcile('TEST', now);
    expect(again.id).toBe(run.id);
    const s = await signInAdmin('OPS');
    const runs = await s.agent.get('/v1/admin/reconciliation?mode=test');
    expect(runs.body[0]).toMatchObject({ id: run.id, mode: 'test' });
    expect((await json.post(s.agent, '/v1/admin/reconciliation/run', { mode: 'test' })).status).toBe(200);
  });

  it('cleanup deletes old delivered webhooks and expired codes only', async () => {
    const m = await signUpMerchant();
    const ep = await db.webhookEndpoint.create({ data: { merchantId: m.merchantId, mode: 'TEST', url: 'https://hooks.example.com/x', secretEnc: encrypt('whsec_test') } });
    const old = new Date(Date.now() - 40 * 24 * 3_600_000);
    const mk = (eventId: string, status: string, createdAt: Date) => db.webhookDelivery.create({ data: { endpointId: ep.id, eventId, event: 'plan.created', payload: {}, status, createdAt } });
    const gone = await mk('evt_old_ok', 'delivered', old);
    const keptFailed = await mk('evt_old_failed', 'failed', old);
    const keptNew = await mk('evt_new_ok', 'delivered', new Date());
    await runCleanup();
    const left = (await db.webhookDelivery.findMany({ where: { endpointId: ep.id } })).map((d) => d.id);
    expect(left).not.toContain(gone.id);
    expect(left).toEqual(expect.arrayContaining([keptFailed.id, keptNew.id]));
  });
});

describe('flags and framing', () => {
  it('only a super admin switches flags, and it is audited', async () => {
    await db.featureFlag.upsert({ where: { key: 'test_flag_m10' }, create: { key: 'test_flag_m10', enabled: false }, update: { enabled: false } });
    const ops = await signInAdmin('OPS');
    expect((await json.put(ops.agent, '/v1/admin/flags/test_flag_m10', { enabled: true })).status).toBe(403);
    const boss = await signInAdmin('SUPER_ADMIN');
    expect((await json.put(boss.agent, '/v1/admin/flags/test_flag_m10', { enabled: true })).body.enabled).toBe(true);
    expect((await json.put(boss.agent, '/v1/admin/flags/nope', { enabled: true })).status).toBe(404);
    expect(await db.auditLog.count({ where: { action: 'flag.update', targetId: 'test_flag_m10', actorId: boss.id } })).toBe(1);
  });

  it('a checkout may only be framed by the store\'s websites', async () => {
    const m = await readyMerchant(['testPlan']);
    const { sessionId } = await testPlan(m.secretKey);
    const res = await request(app).get(`/v1/checkout/sessions/${sessionId}/frame`);
    expect(res.status).toBe(200);
    expect(res.body.frameAncestors).toEqual(['https://shop.example.com']);
    expect((await request(app).get('/v1/checkout/sessions/nope/frame')).status).toBe(404);
  });
});
