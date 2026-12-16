import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db';
import { json, signUpMerchant, type TestMerchant } from './helpers';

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
