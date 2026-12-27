# backend/test/integration/affiliates.test.ts

Copy this file to `project/backend/test/integration/affiliates.test.ts`. 237 lines. Generated from the real code: do not edit here.

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { db } from '../../src/db';
import { redis } from '../../src/redis';
import { app, json, signUpMerchant, type TestMerchant } from './helpers';

let m: TestMerchant;

const BASE = {
  programName: 'Kemi Partners',
  commissionType: 'PERCENT',
  commissionBps: 500,
  approval: 'MANUAL',
  payoutSchedule: 'WEEKLY',
  holdDays: 14,
  cookieDays: 30,
};

beforeAll(async () => {
  // Affiliates on its own: no Installments
  m = await signUpMerchant({ products: ['affiliates'] });
  expect((await json.put(m.agent, '/v1/merchant/domains', { domains: ['https://shop.example.com'] })).status).toBe(200);
});

afterAll(async () => {
  await db.$disconnect();
});

describe('program settings', () => {
  it('saves a direct program with the old payload (onboarding) and fills the defaults', async () => {
    const res = await json.put(m.agent, '/v1/merchant/affiliates/program', BASE);
    expect(res.status).toBe(200);
    expect(res.body.settings).toMatchObject({ structure: 'DIRECT', levels: 1, levelBps: [], attribution: 'LAST_CLICK', minPayoutKobo: '0', paused: false });
    expect(res.body.merchant.onboarding.setupDone).toContain('affiliates');
  });

  it('saves a nested program with a rate per upline level', async () => {
    const res = await json.put(m.agent, '/v1/merchant/affiliates/program', {
      ...BASE,
      structure: 'NESTED',
      levels: 3,
      levelBps: [200, 100],
      levelKobo: [5],
      minPayoutKobo: 500_000,
      attribution: 'FIRST_CLICK',
      terms: 'No paid ads on our brand name.',
      landingUrl: 'https://shop.example.com/sale',
    });
    expect(res.status).toBe(200);
    expect(res.body.settings).toMatchObject({ structure: 'NESTED', levels: 3, levelBps: [200, 100], levelKobo: [], minPayoutKobo: '500000', attribution: 'FIRST_CLICK', landingUrl: 'https://shop.example.com/sale' });
  });

  it('keeps fixed upline amounts for a fixed program, and drops levels for a direct one', async () => {
    const fixed = await json.put(m.agent, '/v1/merchant/affiliates/program', { ...BASE, commissionType: 'FIXED', commissionKobo: 1_000_000, structure: 'NESTED', levels: 2, levelKobo: [200_000], levelBps: [100] });
    expect(fixed.body.settings).toMatchObject({ commissionBps: 0, commissionKobo: '1000000', levelKobo: ['200000'], levelBps: [] });
    const direct = await json.put(m.agent, '/v1/merchant/affiliates/program', { ...BASE, structure: 'DIRECT', levels: 4, levelBps: [1, 1, 1] });
    expect(direct.body.settings).toMatchObject({ levels: 1, levelBps: [], levelKobo: [] });
  });

  it('refuses nested programs without upline rates, over 50% in total, or with a landing page elsewhere', async () => {
    const res = await json.put(m.agent, '/v1/merchant/affiliates/program', { ...BASE, structure: 'NESTED', levels: 3, levelBps: [200], landingUrl: 'https://elsewhere.example.org/' });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.error.details).sort()).toEqual(['landingUrl', 'levelBps']);
    const tooMuch = await json.put(m.agent, '/v1/merchant/affiliates/program', { ...BASE, commissionBps: 4_000, structure: 'NESTED', levels: 2, levelBps: [1_500] });
    expect(String(tooMuch.body.error.details.levelBps)).toMatch(/50%/);
    const one = await json.put(m.agent, '/v1/merchant/affiliates/program', { ...BASE, structure: 'NESTED', levels: 1 });
    expect(one.body.error.details.levels).toBeDefined();
  });

  it('only offers commission per installment to stores with Installments', async () => {
    const res = await json.put(m.agent, '/v1/merchant/affiliates/program', { ...BASE, commissionType: 'PER_INSTALLMENT' });
    expect(res.status).toBe(400);
    expect(String(res.body.error.details.commissionType)).toMatch(/Installments/);
  });
});

// ---------------------------------------------------------------- A2: join page, approval, the tree

const anon = () => request(app);
const send = (method: 'post' | 'patch', url: string, body: unknown, agent: TestMerchant['agent'] | ReturnType<typeof anon> = anon()) =>
  agent[method](url).set('Content-Type', 'application/json').send(body as object);
const sent = (to: string, template: string) => db.notification.findMany({ where: { to, template } });

let slug = '';

async function clearLimits() {
  const limits = await redis.keys('rl:*');
  if (limits.length) await redis.del(...limits);
}

/** Prove the email and join; answers the apply response. */
async function join(name: string, email: string, extra: Record<string, unknown> = {}) {
  await clearLimits(); // the page allows 10 codes per IP per 15 minutes; every test shares one IP
  const code = await send('post', `/v1/join/${slug}/code`, { email });
  expect(code.status).toBe(200);
  return send('post', `/v1/join/${slug}`, { name, email, otp: code.body.testCode, acceptTerms: true, ...extra });
}

const byEmail = (email: string) => db.affiliate.findFirstOrThrow({ where: { merchantId: m.merchantId, email } });
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

describe('join page and approval', () => {
  beforeAll(async () => {
    slug = (await db.merchant.findUniqueOrThrow({ where: { id: m.merchantId } })).slug;
    const res = await json.put(m.agent, '/v1/merchant/affiliates/program', { ...BASE, structure: 'NESTED', levels: 3, levelBps: [200, 100], terms: 'Be honest.' });
    expect(res.status).toBe(200);
  });

  it('shows the store, the program in words and the recruiter', async () => {
    const res = await anon().get(`/v1/join/${slug}`);
    expect(res.status).toBe(200);
    expect(res.body.program).toMatchObject({ commission: '5% of every sale you make', structure: 'NESTED', approval: 'MANUAL', terms: 'Be honest.' });
    expect(res.body.program.upline).toMatch(/2% on sales by people you recruit, 1% on sales 2 levels down/);
    expect(res.body.recruiter).toBeNull();
    expect((await anon().get('/v1/join/no-such-store-here')).status).toBe(404);
  });

  it('refuses a wrong code, then takes the application as pending and emails both sides', async () => {
    const email = `tunde.${uniq()}@example.com`;
    await clearLimits();
    const code = await send('post', `/v1/join/${slug}/code`, { email });
    const form = { name: 'Tunde Bakare', email, promoteWhere: 'Instagram', acceptTerms: true };
    const wrong = await send('post', `/v1/join/${slug}`, { ...form, otp: '000000' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe('code_wrong');

    const res = await send('post', `/v1/join/${slug}`, { ...form, otp: code.body.testCode });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'PENDING', link: null });
    expect(res.body.code).toMatch(/^tunde/);
    expect(await sent(email, 'affiliate_applied')).toHaveLength(1);
    expect((await sent(m.email, 'merchant_affiliate_applied')).length).toBeGreaterThan(0);

    // asking again is stopped before a code is sent
    const again = await send('post', `/v1/join/${slug}/code`, { email });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('already_joined');
  });

  it('lets a person pick their own code once, and refuses reserved or taken ones', async () => {
    const code = `kemi${uniq()}`.slice(0, 20);
    const ok = await join('Kemi Ade', `kemi.${uniq()}@example.com`, { code });
    expect(ok.body.code).toBe(code);
    const taken = await join('Kemi Other', `kemi2.${uniq()}@example.com`, { code });
    expect(taken.status).toBe(409);
    const reserved = await join('Admin Person', `adm.${uniq()}@example.com`, { code: 'admin' });
    expect(reserved.status).toBe(400);
  });

  it('approves, then the recruit link puts a new person under them', async () => {
    const email = `ngozi.${uniq()}@example.com`;
    await join('Ngozi Eze', email);
    const ngozi = await byEmail(email);

    const approve = await json.post(m.agent, `/v1/merchant/affiliates/${ngozi.id}/approve`);
    expect(approve.status).toBe(200);
    expect(approve.body.affiliate.status).toBe('ACTIVE');
    expect(await sent(email, 'affiliate_approved')).toHaveLength(1);
    expect((await json.post(m.agent, `/v1/merchant/affiliates/${ngozi.id}/resume`)).status).toBe(400);

    const page = await anon().get(`/v1/join/${slug}?by=${ngozi.code}`);
    expect(page.body.recruiter).toEqual({ name: 'Ngozi', code: ngozi.code });

    const recruitEmail = `obi.${uniq()}@example.com`;
    await join('Obi Okafor', recruitEmail, { by: ngozi.code });
    const obi = await byEmail(recruitEmail);
    expect(obi).toMatchObject({ parentId: ngozi.id, ancestorIds: [ngozi.id], depth: 1, status: 'PENDING' });

    const detail = await m.agent.get(`/v1/merchant/affiliates/${ngozi.id}`);
    expect(detail.body.recruits.map((x: { id: string }) => x.id)).toContain(obi.id);
    expect(detail.body.links.recruit).toContain(`/join/${slug}?by=${ngozi.code}`);
    expect(detail.body.actions).toEqual(['pause', 'remove']);

    // can't go under their own recruit; can go to the top of the tree
    expect((await json.post(m.agent, `/v1/merchant/affiliates/${ngozi.id}/move`, { parentId: obi.id })).status).toBe(400);
    const top = await json.post(m.agent, `/v1/merchant/affiliates/${obi.id}/move`, { parentId: null });
    expect(top.body.affiliate).toMatchObject({ parentId: null, depth: 0 });
  });

  it('sets and clears a person’s own rate within the 50% ceiling, and keeps a note', async () => {
    const email = `femi.${uniq()}@example.com`;
    await join('Femi Lawal', email);
    const femi = await byEmail(email);
    const url = `/v1/merchant/affiliates/${femi.id}`;

    const set = await send('patch', url, { commissionBps: 1_000, note: 'Top seller on WhatsApp' }, m.agent);
    expect(set.status).toBe(200);
    expect(set.body.affiliate).toMatchObject({ commissionBps: 1_000, commissionKobo: null, note: 'Top seller on WhatsApp' });

    const tooMuch = await send('patch', url, { commissionBps: 4_800 }, m.agent); // + 3% upline > 50%
    expect(tooMuch.status).toBe(400);

    const cleared = await send('patch', url, { commissionBps: null }, m.agent);
    expect(cleared.body.affiliate.commissionBps).toBeNull();
  });

  it('an invite email lets that person in without approval', async () => {
    const email = `bisi.${uniq()}@example.com`;
    const invite = await json.post(m.agent, '/v1/merchant/affiliates/invite', { email, name: 'Bisi' });
    expect(invite.status).toBe(201);
    const [mail] = await sent(email, 'affiliate_invite');
    const token = new URL(String((mail.data as { link: string }).link)).searchParams.get('invite')!;

    expect((await anon().get(`/v1/join/${slug}?invite=${token}`)).body.invitedEmail).toBe(email);
    const res = await join('Bisi Cole', email, { invite: token });
    expect(res.body.status).toBe('ACTIVE');
    expect(res.body.link).toContain('ref=');
    expect(res.body.recruit).toContain(`/join/${slug}?by=`);

    // used up: someone else can't use it to skip approval
    const other = await join('Not Bisi', `x.${uniq()}@example.com`, { invite: token });
    expect(other.body.status).toBe('PENDING');
  });

  it('lists people with filters and counts, and the tree one level at a time', async () => {
    const all = await m.agent.get('/v1/merchant/affiliates');
    expect(all.status).toBe(200);
    expect(all.body.counts.PENDING).toBeGreaterThan(0);
    expect(all.body.affiliates[0].stats).toEqual({ clicks: 0, sales: 0, salesKobo: '0', earnedKobo: '0' });

    const pending = await m.agent.get('/v1/merchant/affiliates?status=PENDING');
    expect(pending.body.affiliates.every((a: { status: string }) => a.status === 'PENDING')).toBe(true);

    const tree = await m.agent.get('/v1/merchant/affiliates/tree');
    expect(tree.body.people.length).toBeGreaterThan(0);
    expect((await m.agent.get('/v1/merchant/affiliates/links')).body.join).toContain(`/join/${slug}`);
  });

  it('stops new applications while the program is paused', async () => {
    await json.put(m.agent, '/v1/merchant/affiliates/program', { ...BASE, paused: true });
    await clearLimits();
    const res = await send('post', `/v1/join/${slug}/code`, { email: `late.${uniq()}@example.com` });
    expect(res.status).toBe(409);
    await json.put(m.agent, '/v1/merchant/affiliates/program', BASE);
  });
});
```
