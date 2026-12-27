# backend/test/integration/admin-helpers.ts

Copy this file to `project/backend/test/integration/admin-helpers.ts`. 101 lines. Generated from the real code: do not edit here.

```ts
import request from 'supertest';
import argon2 from 'argon2';
import { authenticator } from 'otplib';
import type { AdminRole } from '@prisma/client';
import { expect } from 'vitest';
import { db } from '../../src/db';
import { redis } from '../../src/redis';
import { encrypt } from '../../src/lib/crypto';
import { app, json, signUpMerchant, type TestMerchant } from './helpers';

/* Staff accounts and a business ready for review, shared by the admin test files. */

let n = 0;
export const uniq = () => `${++n}.${Date.now()}`;
export const PASSWORD = 'Admin-Pass-2026!';

export async function clearLimits() {
  const keys = [...(await redis.keys('rl:*')), ...(await redis.keys('otp:co:*')), ...(await redis.keys('confirm:*'))];
  if (keys.length) await redis.del(...keys);
}


// ---------------------------------------------------------------- staff

export interface Staff {
  agent: ReturnType<typeof request.agent>;
  id: string;
  email: string;
  secret: string;
}

export async function makeAdmin(role: AdminRole = 'SUPER_ADMIN'): Promise<Omit<Staff, 'agent'>> {
  const secret = authenticator.generateSecret();
  const email = `staff${++n}.${Date.now()}@pennyvault.test`;
  const a = await db.adminUser.create({ data: { email, name: `Staff ${n}`, role, passwordHash: await argon2.hash(PASSWORD), totpSecretEnc: encrypt(secret) } });
  return { id: a.id, email, secret };
}

export async function signInAdmin(role: AdminRole = 'SUPER_ADMIN'): Promise<Staff> {
  const s = await makeAdmin(role);
  const agent = request.agent(app);
  const res = await json.post(agent, '/v1/admin/auth/login', { email: s.email, password: PASSWORD, totp: authenticator.generate(s.secret) });
  expect(res.status).toBe(200);
  return { ...s, agent };
}

// ---------------------------------------------------------------- a business ready for review

export const RULES = {
  allowedTenures: [3, 6],
  markupBpsByTenure: { '3': 500, '6': 1000 },
  minFirstPaymentBps: 0,
  feePaidBy: 'MERCHANT',
  releasePolicy: 'MERCHANT_DECIDES',
  graceDays: 0,
  minPriceKobo: '100000',
};
export const post = (path: string, body: object, headers: Record<string, string> = {}) => request(app).post(path).set('Content-Type', 'application/json').set(headers).send(body);

/** Sign up, then do the whole Get started list except what `skip` names. */
export async function readyMerchant(skip: ('profile' | 'bank' | 'domain' | 'testPlan')[] = []): Promise<TestMerchant & { secretKey: string }> {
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
export async function startPayment(secretKey: string) {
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
export async function testPlan(secretKey: string) {
  const { sessionId, reference } = await startPayment(secretKey);
  expect((await post(`/v1/sandbox/mock-pay/${reference}`, { outcome: 'success' })).status).toBe(200);
  const st = await request(app).get(`/v1/checkout/sessions/${sessionId}/status?reference=${reference}`);
  expect(st.body.planId).toBeTruthy();
  return { sessionId, reference };
}

export const live = (a: TestMerchant['agent'], path: string) => a.get(path).set('X-PV-Mode', 'live');
```
