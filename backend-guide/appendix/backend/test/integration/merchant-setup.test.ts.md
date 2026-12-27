# backend/test/integration/merchant-setup.test.ts

Copy this file to `project/backend/test/integration/merchant-setup.test.ts`. 182 lines. Generated from the real code: do not edit here.

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db';
import { quoteAll } from '../../src/services/quote';
import { json, signUpMerchant, type TestMerchant } from './helpers';

let a: TestMerchant;
let b: TestMerchant;

beforeAll(async () => {
  a = await signUpMerchant();
  b = await signUpMerchant();
});

afterAll(async () => {
  await db.$disconnect();
});

describe('catalog', () => {
  let itemId: string;

  it('creates an item with the price as a string of kobo', async () => {
    const res = await json.post(a.agent, '/v1/merchant/catalog', { name: 'Toyota Corolla 2019', sku: 'COR-2019', priceKobo: '1250000000', imageUrl: 'https://example.com/c.jpg' });
    expect(res.status).toBe(201);
    expect(res.body.item).toMatchObject({ name: 'Toyota Corolla 2019', sku: 'COR-2019', priceKobo: '1250000000', active: true });
    itemId = res.body.item.id;
  });

  it('validates input', async () => {
    const res = await json.post(a.agent, '/v1/merchant/catalog', { name: 'X', priceKobo: '0', imageUrl: 'http://insecure.example.com/a.jpg', sku: 'has space' });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.error.details).sort()).toEqual(['imageUrl', 'name', 'priceKobo', 'sku']);
  });

  it('refuses a duplicate SKU in the same catalog, but not in another merchant’s', async () => {
    const dup = await json.post(a.agent, '/v1/merchant/catalog', { name: 'Another car', sku: 'COR-2019', priceKobo: 100 });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('sku_taken');
    const other = await json.post(b.agent, '/v1/merchant/catalog', { name: 'Their car', sku: 'COR-2019', priceKobo: 100 });
    expect(other.status).toBe(201);
  });

  it('lists, searches and filters', async () => {
    await json.post(a.agent, '/v1/merchant/catalog', { name: 'Sofa set', priceKobo: '45000000' });
    const all = await a.agent.get('/v1/merchant/catalog');
    expect(all.body.items.map((i: { name: string }) => i.name).sort()).toEqual(['Sofa set', 'Toyota Corolla 2019']);
    const search = await a.agent.get('/v1/merchant/catalog?q=cor');
    expect(search.body.items).toHaveLength(1);
  });

  it('updates an item', async () => {
    const res = await json.put(a.agent, `/v1/merchant/catalog/${itemId}`, { priceKobo: '1200000000', sku: '' });
    expect(res.status).toBe(200);
    expect(res.body.item).toMatchObject({ priceKobo: '1200000000', sku: null });
  });

  it('keeps merchants apart: B cannot see, change or delete A’s items', async () => {
    const list = await b.agent.get('/v1/merchant/catalog');
    expect(list.body.items.map((i: { id: string }) => i.id)).not.toContain(itemId);
    expect((await json.put(b.agent, `/v1/merchant/catalog/${itemId}`, { priceKobo: 1 })).status).toBe(404);
    expect((await json.del(b.agent, `/v1/merchant/catalog/${itemId}`)).status).toBe(404);
    const still = await db.product.findUniqueOrThrow({ where: { id: itemId } });
    expect(still.priceKobo).toBe(1_200_000_000n);
  });

  it('archives instead of deleting an item a checkout used', async () => {
    await db.checkoutSession.create({
      data: { merchantId: a.merchantId, mode: 'TEST', source: 'catalog', productId: itemId, itemName: 'Toyota Corolla 2019', priceKobo: 1_200_000_000n, expiresAt: new Date(Date.now() + 60_000) },
    });
    const res = await json.del(a.agent, `/v1/merchant/catalog/${itemId}`);
    expect(res.body).toMatchObject({ archived: true, item: { active: false } });
    const archived = await a.agent.get('/v1/merchant/catalog?status=archived');
    expect(archived.body.items.map((i: { id: string }) => i.id)).toEqual([itemId]);
  });

  it('really deletes an unused item', async () => {
    const created = await json.post(a.agent, '/v1/merchant/catalog', { name: 'Throwaway', priceKobo: 500 });
    const res = await json.del(a.agent, `/v1/merchant/catalog/${created.body.item.id}`);
    expect(res.body).toEqual({ deleted: true });
    expect(await db.product.findUnique({ where: { id: created.body.item.id } })).toBeNull();
  });

  it('needs Installments turned on to add items', async () => {
    const harj = await signUpMerchant({ products: ['harjota'] });
    const res = await json.post(harj.agent, '/v1/merchant/catalog', { name: 'Thing', priceKobo: 500 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('product_not_enabled');
  });

  it('needs a session', async () => {
    const { app } = await import('./helpers');
    const { default: request } = await import('supertest');
    expect((await request(app).get('/v1/merchant/catalog')).status).toBe(401);
  });
});

describe('allowed domains', () => {
  it('normalises websites to origins and removes duplicates', async () => {
    const res = await json.put(a.agent, '/v1/merchant/domains', { domains: ['shop.com', 'https://www.shop.com/products?x=1', 'SHOP.com', 'http://localhost:5500'] });
    expect(res.status).toBe(200);
    expect(res.body.domains).toEqual(['https://shop.com', 'https://www.shop.com', 'http://localhost:5500']);
    expect(res.body.localOnly).toEqual(['http://localhost:5500']);
    expect((await a.agent.get('/v1/merchant/domains')).body.domains).toHaveLength(3);
  });

  it('says which entries are wrong', async () => {
    const res = await json.put(a.agent, '/v1/merchant/domains', { domains: ['good.com', 'http://plain-http.com', 'not a site', 'ftp://x.com'] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_domains');
    expect(Object.keys(res.body.error.details)).toEqual(['1', '2', '3']);
    expect(res.body.error.details['1']).toMatch(/https/);
  });

  it('allows clearing the list', async () => {
    const res = await json.put(a.agent, '/v1/merchant/domains', { domains: [] });
    expect(res.body.domains).toEqual([]);
  });
});

describe('installments rules', () => {
  it('saves price limits, payoff discount, late fee, price source and terms', async () => {
    const res = await json.put(a.agent, '/v1/merchant/rules', {
      allowedTenures: [3, 6],
      markupBpsByTenure: { '3': 500, '6': 1000 },
      minPriceKobo: '5000000',
      maxPriceKobo: '2000000000',
      earlyPayoffDiscountBps: 200,
      lateFeeKobo: 0,
      priceSource: 'PAGE_PRICE_WITH_LIMITS',
      termsText: '  Items are delivered after the last payment.  ',
    });
    expect(res.status).toBe(200);
    expect(res.body.settings).toMatchObject({ minPriceKobo: '5000000', maxPriceKobo: '2000000000', earlyPayoffDiscountBps: 200, priceSource: 'PAGE_PRICE_WITH_LIMITS', termsText: 'Items are delivered after the last payment.' });
  });

  it('feeds the saved rules into quotes', async () => {
    const rules = await db.planRules.findUniqueOrThrow({ where: { merchantId: a.merchantId } });
    const merchant = await db.merchant.findUniqueOrThrow({ where: { id: a.merchantId } });
    const quotes = quoteAll({ rules, fees: merchant, currency: merchant.currency }, 1_000_000_00n);
    expect(quotes.map((q) => [q.tenure, q.totalKobo])).toEqual([
      [3, 1_050_000_00n],
      [6, 1_100_000_00n],
    ]);
    expect(() => quoteAll({ rules, fees: merchant, currency: 'NGN' }, 1_000n)).toThrow(/smallest amount/);
  });

  it('refuses a maximum below the minimum', async () => {
    const res = await json.put(a.agent, '/v1/merchant/rules', { maxPriceKobo: '100' });
    expect(res.status).toBe(400);
    expect(res.body.error.details.maxPriceKobo).toBeTruthy();
  });

  it('refuses page prices without a maximum', async () => {
    const res = await json.put(a.agent, '/v1/merchant/rules', { maxPriceKobo: null });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/maximum price/);
    const ok = await json.put(a.agent, '/v1/merchant/rules', { maxPriceKobo: null, priceSource: 'CATALOG_ONLY' });
    expect(ok.status).toBe(200);
    expect(ok.body.settings.maxPriceKobo).toBeNull();
  });
});

describe('API keys', () => {
  it('rolls the test keys: new secret shown once, old keys revoked', async () => {
    const before = (await a.agent.get('/v1/merchant/keys')).body;
    const res = await json.post(a.agent, '/v1/merchant/keys/roll', { mode: 'test' });
    expect(res.status).toBe(200);
    expect(res.body.publicKey).toMatch(/^pk_test_/);
    expect(res.body.secretKey).toMatch(/^sk_test_/);
    const after = (await a.agent.get('/v1/merchant/keys')).body;
    expect(after).toHaveLength(1);
    expect(after[0].publicKey).toBe(res.body.publicKey);
    expect(after[0].publicKey).not.toBe(before[0].publicKey);
    expect(after[0].secretKeyHint.endsWith(res.body.secretKey.slice(-4))).toBe(true);
    expect(JSON.stringify(after)).not.toContain(res.body.secretKey);
  });

  it('cannot roll live keys before live mode is approved', async () => {
    const res = await json.post(a.agent, '/v1/merchant/keys/roll', { mode: 'live' });
    expect(res.status).toBe(403);
  });
});
```
