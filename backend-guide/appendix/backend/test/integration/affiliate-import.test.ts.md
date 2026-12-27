# backend/test/integration/affiliate-import.test.ts

Copy this file to `project/backend/test/integration/affiliate-import.test.ts`. 121 lines. Generated from the real code: do not edit here.

```ts
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { db } from '../../src/db';
import { redis } from '../../src/redis';
import { app, json, signUpMerchant, type TestMerchant } from './helpers';

/*
 * E1: a nested store (5%, then 2% and 1% for the uplines) with one partner, Ada, brings its other
 * partners in from a CSV: preview first, then import.
 */

const PROGRAM = {
  programName: 'Import Partners',
  commissionType: 'PERCENT',
  commissionBps: 500,
  approval: 'MANUAL',
  payoutSchedule: 'WEEKLY',
  holdDays: 14,
  cookieDays: 30,
  structure: 'NESTED',
  levels: 3,
  levelBps: [200, 100],
  minPayoutKobo: 0,
};

let store: TestMerchant;
const tag = Date.now().toString(36);
const ada = `ada.${tag}@example.com`;
const mail = (who: string) => `${who}.${tag}@example.com`;

async function clearLimits() {
  const keys = await redis.keys('rl:*');
  if (keys.length) await redis.del(...keys);
}
const send = (url: string, body: unknown) => request(app).post(url).set('Content-Type', 'application/json').send(body as object);
const upload = (csv: string, extra: object = {}) => json.post(store.agent, '/v1/merchant/affiliates/import', { csv, ...extra });

const FILE = [
  'Full Name,Email,Referred by,Commission %,Ref code,Phone',
  `Chi Eze,${mail('chi')},${mail('bola')},,,`,
  `Bola Ade,${mail('bola')},${ada},4%,,08031112222`,
  `Ada Again,${ada},,,,`,
  `Bad Row,not-an-email,,,,`,
  `Dan Okafor,${mail('dan')},,,dano,`,
].join('\n');

beforeAll(async () => {
  store = await signUpMerchant({ products: ['affiliates'] });
  expect((await json.put(store.agent, '/v1/merchant/domains', { domains: ['https://shop.example.com'] })).status).toBe(200);
  expect((await upload('name,email\nA B,a@b.co')).body.error.code).toBe('no_program');
  expect((await json.put(store.agent, '/v1/merchant/affiliates/program', PROGRAM)).status).toBe(200);
  await clearLimits();
  const slug = (await db.merchant.findUniqueOrThrow({ where: { id: store.merchantId } })).slug;
  const otp = await send(`/v1/join/${slug}/code`, { email: ada });
  expect((await send(`/v1/join/${slug}`, { name: 'Ada Obi', email: ada, otp: otp.body.testCode, acceptTerms: true })).status).toBe(201);
  const a = await db.affiliate.findFirstOrThrow({ where: { merchantId: store.merchantId, email: ada } });
  await db.affiliate.update({ where: { id: a.id }, data: { status: 'ACTIVE' } });
});

describe('Importing partners from a CSV (E1)', () => {
  it('refuses a file it cannot read', async () => {
    const res = await upload('foo,bar\n1,2');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_file');
  });

  it('previews every row without creating anyone', async () => {
    const res = await upload(FILE);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 0, counts: { ok: 3, skip: 1, error: 1 } });
    const rows = res.body.rows as { line: number; status: string; code: string | null; problems: string[] }[];
    expect(rows.find((r) => r.line === 2)).toMatchObject({ status: 'ok', code: 'chi' });
    expect(rows.find((r) => r.line === 5)!.problems[0]).toMatch(/Email/);
    expect(await db.affiliate.count({ where: { merchantId: store.merchantId } })).toBe(1);
  });

  it('a file bigger than ordinary requests is still read', async () => {
    const big = ['name,email,note', ...Array.from({ length: 1_200 }, (_, i) => `Person ${i},p${i}.${tag}@example.com,${'x'.repeat(60)}`)].join('\n');
    expect(big.length).toBeGreaterThan(100_000);
    const res = await upload(big);
    expect(res.status).toBe(200);
    expect(res.body.counts.ok).toBe(1_200);
  });

  it('imports the good rows, uplines first, active, with coupons and welcome emails', async () => {
    const res = await upload(FILE, { commit: true, welcome: true });
    expect(res.status).toBe(201);
    expect(res.body.imported).toBe(3);

    const people = await db.affiliate.findMany({ where: { merchantId: store.merchantId }, include: { coupons: true } });
    const by = (email: string) => people.find((p) => p.email === email)!;
    expect(people).toHaveLength(4);
    expect(by(mail('bola'))).toMatchObject({ status: 'ACTIVE', parentId: by(ada).id, depth: 1, commissionBps: 400, phone: '08031112222', code: 'bola' });
    expect(by(mail('chi'))).toMatchObject({ parentId: by(mail('bola')).id, ancestorIds: [by(mail('bola')).id, by(ada).id], depth: 2, commissionBps: null });
    expect(by(mail('dan'))).toMatchObject({ code: 'dano', parentId: null, emailVerifiedAt: null });
    expect(by(mail('dan')).approvedAt).not.toBeNull();
    expect(by(mail('chi')).coupons.map((c) => c.code)).toEqual(['CHI']);

    const welcome = await db.notification.findMany({ where: { template: 'affiliate_approved', to: { in: [mail('bola'), mail('chi'), mail('dan')] } } });
    expect(welcome).toHaveLength(3);
    const log = await db.auditLog.findFirstOrThrow({ where: { merchantId: store.merchantId, action: 'merchant.affiliates.import' } });
    expect(log.after).toMatchObject({ imported: 3, skipped: 1, errors: 1, welcome: true });
  });

  it('the same file again imports nobody: everyone is already in', async () => {
    const res = await upload(FILE, { commit: true });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('nothing_to_import');
    const again = await upload(FILE);
    expect(again.body.counts).toEqual({ ok: 0, skip: 4, error: 1 });
  });

  it('a new upline that is already in the program, without welcome emails', async () => {
    const res = await upload(`name,email,upline\nEve Uche,${mail('eve')},chi`, { commit: true });
    expect(res.status).toBe(201);
    const eve = await db.affiliate.findFirstOrThrow({ where: { merchantId: store.merchantId, email: mail('eve') } });
    expect(eve.depth).toBe(3);
    expect(await db.notification.count({ where: { template: 'affiliate_approved', to: mail('eve') } })).toBe(0);
  });
});
```
