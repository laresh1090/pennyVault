# backend/test/integration/widget.test.ts

Copy this file to `project/backend/test/integration/widget.test.ts`. 275 lines. Generated from the real code: do not edit here.

```ts
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db';
import { redis } from '../../src/redis';
// The same pretend shop merchants use for manual testing (project/demo-shop).
import { startDemoShop, type DemoShop } from '../../../demo-shop/server.mjs';
import { app, json, signUpMerchant, type TestMerchant } from './helpers';

let shop: DemoShop;
let m: TestMerchant;
let key: string;

const RULES = {
  allowedTenures: [3, 6],
  markupBpsByTenure: { '3': 500, '6': 1000 },
  minFirstPaymentBps: 0,
  feePaidBy: 'MERCHANT',
  releasePolicy: 'ON_FULL_PAYMENT',
  graceDays: 14,
  discovery: 'REVIEW',
};

const page = (slug: string, query = '') => `${shop.origin}/products/${slug}${query}`;

/** A call from the widget on the demo shop (Origin = the shop). */
function widget(method: 'get' | 'post' | 'options', path: string, body?: object, origin = shop.origin, k = key) {
  const sep = path.includes('?') ? '&' : '?';
  const r = request(app)[method](`${path}${sep}key=${k}`).set('Origin', origin);
  return body ? r.set('Content-Type', 'application/json').send(body) : r;
}

const resolve = (body: object) => widget('post', '/v1/widget/resolve', body);

async function itemFor(slug: string, merchant = m) {
  const list = await merchant.agent.get('/v1/merchant/catalog?status=all');
  return list.body.items.find((i: { pageUrl: string | null }) => i.pageUrl === page(slug));
}

async function clearLimits() {
  const keys = await redis.keys('rl:*');
  if (keys.length) await redis.del(...keys);
}

beforeAll(async () => {
  shop = await startDemoShop({ port: 0 });
  m = await signUpMerchant();
  expect((await json.put(m.agent, '/v1/merchant/rules', RULES)).status).toBe(200);
  expect((await json.put(m.agent, '/v1/merchant/domains', { domains: [shop.origin] })).status).toBe(200);
  key = (await json.post(m.agent, '/v1/merchant/keys/roll', { mode: 'test' })).body.publicKey;
});

afterAll(async () => {
  await shop.close();
  await db.$disconnect();
});

describe('widget access', () => {
  it('needs a valid key', async () => {
    const res = await widget('get', '/v1/widget/config', undefined, shop.origin, 'pk_test_nope1234567890');
    expect(res.status).toBe(401);
  });

  it('only answers the merchant’s own websites', async () => {
    const res = await widget('get', '/v1/widget/config', undefined, 'https://someone-else.com');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('origin_not_allowed');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('gives the config with CORS for the shop, and answers the preflight', async () => {
    const res = await widget('get', '/v1/widget/config');
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe(shop.origin);
    expect(res.body).toMatchObject({ mode: 'test', available: true, discovery: 'review', tenures: [3, 6] });
    const pre = await widget('options', '/v1/checkout/sessions');
    expect(pre.status).toBe(204);
    expect(pre.headers['access-control-allow-methods']).toContain('POST');
  });

  it('refuses a page that is not on the allowed websites', async () => {
    const res = await resolve({ pageUrl: 'https://evil.example.com/products/x' });
    expect(res.body).toMatchObject({ available: false, reason: 'page_not_allowed' });
  });
});

describe('products found on the website', () => {
  it('finds a new product and waits for the merchant’s approval', async () => {
    const res = await resolve({ pageUrl: page('solar-inverter-5kva', '?utm_source=ig#top') });
    expect(res.body).toMatchObject({ available: false, reason: 'pending_review' });
    const review = await m.agent.get('/v1/merchant/catalog?status=review');
    expect(review.body.reviewCount).toBe(1);
    expect(review.body.items[0]).toMatchObject({
      name: 'Solar Inverter 5kVA (48V)',
      priceKobo: '125000000',
      source: 'website',
      pageUrl: page('solar-inverter-5kva'),
      needsReview: true,
      reviewReason: 'new',
    });
  });

  it('offers it once approved, at the price our server read', async () => {
    const item = await itemFor('solar-inverter-5kva');
    expect((await json.post(m.agent, `/v1/merchant/catalog/${item.id}/approve`)).status).toBe(200);
    const res = await resolve({ pageUrl: page('solar-inverter-5kva') });
    expect(res.body.available).toBe(true);
    expect(res.body.item).toMatchObject({ name: 'Solar Inverter 5kVA (48V)', priceKobo: '125000000', source: 'website' });
    expect(res.body.plans.map((p: { tenure: number }) => p.tenure)).toEqual([3, 6]);
    expect(res.body.from.tenure).toBe(6);
  });

  it('ignores a price edited in the shopper’s browser', async () => {
    const res = await resolve({ pageUrl: page('solar-inverter-5kva'), hint: { name: 'Solar Inverter', priceKobo: '100' } });
    expect(res.body.item.priceKobo).toBe('125000000');
  });

  it('prices the variant the shopper picked', async () => {
    await resolve({ pageUrl: page('office-chair') });
    const chair = await itemFor('office-chair');
    await json.post(m.agent, `/v1/merchant/catalog/${chair.id}/approve`);
    expect(chair.variants).toHaveLength(2);
    const plain = await resolve({ pageUrl: page('office-chair') });
    expect(plain.body.item).toMatchObject({ priceKobo: '9500000', variantName: null });
    const leather = await resolve({ pageUrl: page('office-chair', '?variant=222') });
    expect(leather.body.item).toMatchObject({ priceKobo: '15000000', variantName: 'Leather, brown' });
    const bySku = await resolve({ pageUrl: page('office-chair'), hint: { sku: 'KS-CH-LB' } });
    expect(bySku.body.item.priceKobo).toBe('15000000');
  });

  it('holds a big price drop for approval, applies a rise at once', async () => {
    const item = await itemFor('solar-inverter-5kva');
    shop.state.prices = { 'solar-inverter-5kva': 500000 }; // ₦1,250,000 → ₦500,000
    const checked = await json.post(m.agent, `/v1/merchant/catalog/${item.id}/recheck`);
    expect(checked.body.item).toMatchObject({ priceKobo: '125000000', pendingPriceKobo: '50000000', needsReview: true, reviewReason: 'price_drop' });
    // paused while waiting: the old price would overcharge, the new one may be a mistake
    const paused = await resolve({ pageUrl: page('solar-inverter-5kva') });
    expect(paused.body).toMatchObject({ available: false, reason: 'price_changed' });
    expect((await json.post(m.agent, `/v1/merchant/catalog/${item.id}/approve`)).body.item).toMatchObject({ priceKobo: '50000000', pendingPriceKobo: null, needsReview: false });

    shop.state.prices = { 'solar-inverter-5kva': 1300000 };
    const rose = await json.post(m.agent, `/v1/merchant/catalog/${item.id}/recheck`);
    expect(rose.body.item).toMatchObject({ priceKobo: '130000000', needsReview: false });

    shop.state.prices = { 'solar-inverter-5kva': 100000 };
    await json.post(m.agent, `/v1/merchant/catalog/${item.id}/recheck`);
    const kept = await json.post(m.agent, `/v1/merchant/catalog/${item.id}/reject`);
    expect(kept.body.item).toMatchObject({ priceKobo: '130000000', pendingPriceKobo: null, active: true, needsReview: false });
    shop.state.prices = {};
  });

  it('offers items at once with "allow all"', async () => {
    await json.put(m.agent, '/v1/merchant/rules', { discovery: 'AUTO' });
    const res = await resolve({ pageUrl: page('smart-tv-55') });
    expect(res.body).toMatchObject({ available: true, item: { name: '55" 4K Smart TV', priceKobo: '65000000' } });
    await json.put(m.agent, '/v1/merchant/rules', { discovery: 'REVIEW' });
  });

  it('reads Open Graph price tags when there is no JSON-LD', async () => {
    await resolve({ pageUrl: page('deep-freezer-300l') });
    const item = await itemFor('deep-freezer-300l');
    expect(item).toMatchObject({ name: 'Deep Freezer 300L', priceKobo: '38500000', needsReview: true });
  });

  it('uses per-item plan options, and keeps the page’s name and price on website items', async () => {
    const tv = await itemFor('smart-tv-55');
    const res = await json.put(m.agent, `/v1/merchant/catalog/${tv.id}`, {
      name: 'Renamed',
      priceKobo: '1',
      planOptions: { tenures: [12, 3], markupBpsByTenure: { '12': 1500, '9': 100 }, minFirstPaymentBps: 2000 },
    });
    expect(res.status).toBe(200);
    expect(res.body.item).toMatchObject({ name: '55" 4K Smart TV', priceKobo: '65000000', planOptions: { tenures: [3, 12], markupBpsByTenure: { '12': 1500 }, minFirstPaymentBps: 2000 } });
    const quoted = await resolve({ pageUrl: page('smart-tv-55') });
    expect(quoted.body.plans.map((p: { tenure: number; markupBps: number }) => [p.tenure, p.markupBps])).toEqual([
      [3, 500],
      [12, 1500],
    ]);
    // 12 months: first payment at least 20% of ₦747,500 = ₦149,500 (more than an even share)
    expect(quoted.body.plans[1].firstChargeKobo).toBe('14950000');
    const back = await json.put(m.agent, `/v1/merchant/catalog/${tv.id}`, { planOptions: null });
    expect(back.body.item.planOptions).toBeNull();
    expect((await json.put(m.agent, `/v1/merchant/catalog/${tv.id}`, { planOptions: { tenures: [1] } })).status).toBe(400);
  });

  it('hides an item the merchant removes, and does not add it back', async () => {
    const tv = await itemFor('smart-tv-55');
    const del = await json.del(m.agent, `/v1/merchant/catalog/${tv.id}`);
    expect(del.body.archived).toBe(true);
    expect((await resolve({ pageUrl: page('smart-tv-55') })).body).toMatchObject({ available: false, reason: 'hidden' });
    await json.put(m.agent, `/v1/merchant/catalog/${tv.id}`, { active: true });
  });
});

describe('catalog items and page prices', () => {
  it('sells a catalog item named on the button by SKU', async () => {
    await json.post(m.agent, '/v1/merchant/catalog', { name: 'Petrol Generator 3.5kVA', sku: 'KS-GEN-35', priceKobo: '42000000' });
    const res = await resolve({ product: 'KS-GEN-35', pageUrl: page('generator-3-5kva') });
    expect(res.body).toMatchObject({ available: true, item: { priceKobo: '42000000', source: 'catalog' } });
    expect((await resolve({ product: 'NOPE', pageUrl: page('generator-3-5kva') })).body.reason).toBe('unknown_product');
  });

  it('uses data-price only when the store allows page prices, within its limits', async () => {
    const hint = { name: 'Handwoven Aso-oke Rug', priceKobo: '18000000' };
    expect((await resolve({ pageUrl: page('handwoven-rug'), hint })).body).toMatchObject({ available: false, reason: 'no_price' });
    await json.put(m.agent, '/v1/merchant/rules', { priceSource: 'PAGE_PRICE_WITH_LIMITS', maxPriceKobo: '100000000' });
    const ok = await resolve({ pageUrl: page('handwoven-rug'), hint });
    expect(ok.body).toMatchObject({ available: true, item: { priceKobo: '18000000', source: 'page' } });
    const tooBig = await resolve({ pageUrl: page('handwoven-rug'), hint: { ...hint, priceKobo: '900000000' } });
    expect(tooBig.body).toMatchObject({ available: false, reason: 'price_above_maximum' });
    await json.put(m.agent, '/v1/merchant/rules', { priceSource: 'CATALOG_ONLY', maxPriceKobo: null });
  });
});

describe('checkout sessions', () => {
  it('creates a session at the server’s price and shows plans and the agreement', async () => {
    await clearLimits();
    const res = await widget('post', '/v1/checkout/sessions', { pageUrl: page('office-chair', '?variant=222'), hint: { priceKobo: '1' }, merchantRef: 'ORDER-77' });
    expect(res.status).toBe(201);
    expect(res.body.checkoutUrl).toMatch(/\/checkout\/[a-z0-9]+$/);
    const row = await db.checkoutSession.findUniqueOrThrow({ where: { id: res.body.sessionId } });
    expect(row).toMatchObject({ priceKobo: 15000000n, itemName: 'Ergonomic Office Chair (Leather, brown)', source: 'website', priceFromPage: false, merchantRef: 'ORDER-77', mode: 'TEST' });

    const view = await request(app).get(`/v1/checkout/sessions/${res.body.sessionId}?tenure=6`);
    expect(view.status).toBe(200);
    expect(view.body.session).toMatchObject({ status: 'OPEN', itemName: 'Ergonomic Office Chair (Leather, brown)', priceKobo: '15000000' });
    expect(view.body.tenure).toBe(6);
    expect(view.body.plans).toHaveLength(2);
    expect(view.body.agreement.title).toBe('Installment agreement: Ergonomic Office Chair (Leather, brown)');
    expect(view.body.agreement.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(view.body.agreement.sections)).toContain('Total you will pay: ₦165,000.');
  });

  it('refuses an item that is not available', async () => {
    const res = await widget('post', '/v1/checkout/sessions', { pageUrl: page('deep-freezer-300l') });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('pending_review');
    expect((await request(app).get('/v1/checkout/sessions/nope')).status).toBe(404);
  });
});

describe('import and merchant boundaries', () => {
  it('imports product pages from the sitemap', async () => {
    const b = await signUpMerchant();
    await json.put(b.agent, '/v1/merchant/rules', RULES);
    expect((await json.post(b.agent, '/v1/merchant/catalog/import', { url: 'https://not-mine.com' })).body.error.code).toBe('not_allowed_domain');
    await json.put(b.agent, '/v1/merchant/domains', { domains: [shop.origin] });
    const started = await json.post(b.agent, '/v1/merchant/catalog/import', { url: shop.origin });
    expect(started.status).toBe(202);
    let progress = started.body.progress;
    for (let i = 0; i < 50 && progress?.status !== 'done'; i++) {
      await new Promise((r) => setTimeout(r, 100));
      progress = (await b.agent.get('/v1/merchant/catalog/import')).body.progress;
    }
    // 6 product pages; the generator and rug pages have no product data
    expect(progress).toMatchObject({ status: 'done', found: 6, checked: 6, added: 4, skipped: 2 });
    const review = await b.agent.get('/v1/merchant/catalog?status=review');
    expect(review.body.items.map((i: { name: string }) => i.name).sort()).toEqual(['55" 4K Smart TV', 'Deep Freezer 300L', 'Ergonomic Office Chair', 'Solar Inverter 5kVA (48V)']);

    // merchants stay apart
    const theirs = review.body.items[0].id;
    expect((await json.post(m.agent, `/v1/merchant/catalog/${theirs}/approve`)).status).toBe(404);
    expect((await json.post(m.agent, `/v1/merchant/catalog/${theirs}/recheck`)).status).toBe(404);
  });

  it('previews the buyer agreement with the store’s rules', async () => {
    await json.put(m.agent, '/v1/merchant/rules', { lateFeeKobo: '250000', termsText: 'Collect from our Ikeja store.' });
    const res = await m.agent.get('/v1/merchant/agreement/preview');
    expect(res.status).toBe(200);
    const text: string = res.body.agreement.text;
    expect(text).toContain('SAMPLE: example numbers only');
    expect(text).toContain('late fee of ₦2,500');
    expect(text).toContain('Collect from our Ikeja store.');
  });
});
```
