# backend/test/integration/helpers.ts

Copy this file to `project/backend/test/integration/helpers.ts`. 49 lines. Generated from the real code: do not edit here.

```ts
import request from 'supertest';
import type { Express } from 'express';
import { buildApp } from '../../src/app';
import { redis } from '../../src/redis';

export const app: Express = buildApp();

let counter = 0;

export interface TestMerchant {
  /** supertest agent that keeps the session cookie */
  agent: ReturnType<typeof request.agent>;
  merchantId: string;
  email: string;
}

/** Sign up a fresh merchant through the real API (and get its session cookie). */
export async function signUpMerchant(over: Record<string, unknown> = {}): Promise<TestMerchant> {
  // Sign-ups are rate limited per IP and tests share one IP: clear just the limiter (not sessions).
  const limits = await redis.keys('rl:*');
  if (limits.length) await redis.del(...limits);
  const n = ++counter;
  // random part: test files run in separate processes, each counting from 1
  const email = `owner${n}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}@example.com`;
  const agent = request.agent(app);
  const res = await agent
    .post('/v1/auth/signup')
    .set('Content-Type', 'application/json')
    .send({
      businessName: `Test Shop ${n}`,
      name: 'Ada Owner',
      email,
      password: 'Test-Pass-2026!',
      industry: 'Retail',
      country: 'NG',
      products: ['installments'],
      ...over,
    });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { agent, merchantId: res.body.merchant.id, email };
}

/** JSON write helpers (the API refuses writes that aren't JSON). */
export const json = {
  post: (a: TestMerchant['agent'], url: string, body: unknown = {}) => a.post(url).set('Content-Type', 'application/json').send(body as object),
  put: (a: TestMerchant['agent'], url: string, body: unknown = {}) => a.put(url).set('Content-Type', 'application/json').send(body as object),
  del: (a: TestMerchant['agent'], url: string) => a.delete(url).set('Content-Type', 'application/json').send({}),
};
```
