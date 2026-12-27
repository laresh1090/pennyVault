# backend/test/unit/product-extract.test.ts

Copy this file to `project/backend/test/unit/product-extract.test.ts`. 191 lines. Generated from the real code: do not edit here.

```ts
import { describe, expect, it } from 'vitest';
import { decodeEntities, extractProduct, parsePrice, pickVariant } from '../../src/services/product-extract';

const page = (head: string, body = '') => `<!doctype html><html><head><title>Shop</title>${head}</head><body>${body}</body></html>`;
const ld = (obj: unknown) => `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;
const URL_ = 'https://shop.example.com/products/inverter';

describe('parsePrice', () => {
  it.each([
    ['1250000', 125000000n],
    ['1,250,000', 125000000n],
    ['1,250,000.00', 125000000n],
    ['₦1,250,000.50', 125000050n],
    ['NGN 45,000', 4500000n],
    ['1.250.000,50', 125000050n],
    ['1.250.000', 125000000n],
    ['12.5', 1250n],
    ['12,50', 1250n],
    ['0.999', 100n],
    ['19.994', 1999n],
    [1250000, 125000000n],
    [99.9, 9990n],
  ])('%s → %s', (input, expected) => {
    expect(parsePrice(input)).toBe(expected);
  });

  it.each([[''], ['free'], ['0'], ['0.00'], [0], [-5], [Number.NaN], [null], [undefined], [{}], ['1,2,3'], ['1.2.3,4.5'], ['12,3456'], ['1234567890123456']])(
    'rejects %s',
    (input) => {
      expect(parsePrice(input)).toBeNull();
    },
  );
});

describe('decodeEntities', () => {
  it('decodes named and numeric entities, leaves unknown ones', () => {
    expect(decodeEntities('Tom &amp; Jerry&#39;s &#x20A6;5 &quot;x&quot; &nbsp;&bogus; &#0;')).toBe(`Tom & Jerry's ₦5 "x"  &bogus; &#0;`);
  });
});

describe('extractProduct: JSON-LD', () => {
  it('reads a simple product (Offer)', () => {
    const html = page(
      ld({
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: 'Solar Inverter 5kVA',
        image: ['/img/inv.jpg'],
        sku: 'INV-5K',
        offers: { '@type': 'Offer', price: '1250000.00', priceCurrency: 'NGN' },
      }),
    );
    expect(extractProduct(html, URL_)).toEqual({
      name: 'Solar Inverter 5kVA',
      priceKobo: 125000000n,
      currency: 'NGN',
      imageUrl: 'https://shop.example.com/img/inv.jpg',
      sku: 'INV-5K',
      variants: [],
      via: 'json-ld',
    });
  });

  it('finds the product inside @graph (Yoast / Rank Math) and decodes entities in the name', () => {
    const html = page(
      ld({
        '@context': 'https://schema.org',
        '@graph': [
          { '@type': 'WebPage', name: 'Page' },
          { '@type': ['Product', 'Thing'], name: 'Fridge &amp; Freezer', image: { '@type': 'ImageObject', url: 'http://cdn.example.com/f.jpg' }, offers: [{ '@type': 'Offer', price: 450000, priceCurrency: 'ngn' }] },
        ],
      }),
    );
    const p = extractProduct(html, URL_)!;
    expect(p.name).toBe('Fridge & Freezer');
    expect(p.priceKobo).toBe(45000000n);
    expect(p.currency).toBe('NGN');
    expect(p.imageUrl).toBe('https://cdn.example.com/f.jpg'); // http image upgraded to https
  });

  it('reads variants from an offers list (Shopify) and uses the lowest as the default price', () => {
    const html = page(
      ld({
        '@type': 'Product',
        name: 'Office Chair',
        offers: [
          { '@type': 'Offer', name: 'Black', sku: 'CH-B', price: '95000', priceCurrency: 'NGN', url: '/products/chair?variant=111' },
          { '@type': 'Offer', name: 'Leather', sku: 'CH-L', price: '150000', priceCurrency: 'NGN', url: '/products/chair?variant=222' },
        ],
      }),
    );
    const p = extractProduct(html, URL_)!;
    expect(p.priceKobo).toBe(9500000n);
    expect(p.variants).toEqual([
      { name: 'Black', sku: 'CH-B', priceKobo: 9500000n, ref: '111' },
      { name: 'Leather', sku: 'CH-L', priceKobo: 15000000n, ref: '222' },
    ]);
  });

  it('reads a ProductGroup with hasVariant', () => {
    const html = page(
      ld({
        '@type': 'ProductGroup',
        name: 'Generator',
        hasVariant: [
          { '@type': 'Product', name: 'Generator 3.5kVA', sku: 'G35', offers: { price: '420000', priceCurrency: 'NGN' } },
          { '@type': 'Product', name: 'Generator 7.5kVA', offers: { price: '780000', priceCurrency: 'NGN', sku: 'G75' } },
          { '@type': 'Product', name: 'No price' },
          'junk',
        ],
      }),
    );
    const p = extractProduct(html, URL_)!;
    expect(p.priceKobo).toBe(42000000n);
    expect(p.variants.map((v) => [v.name, v.sku])).toEqual([
      ['Generator 3.5kVA', 'G35'],
      ['Generator 7.5kVA', 'G75'],
    ]);
  });

  it('uses priceSpecification and AggregateOffer with equal ends; refuses a bare range', () => {
    const spec = page(ld({ '@type': 'Product', name: 'TV', offers: { '@type': 'Offer', priceSpecification: [{ price: '300000', priceCurrency: 'NGN' }] } }));
    expect(extractProduct(spec, URL_)!.priceKobo).toBe(30000000n);
    const same = page(ld({ '@type': 'Product', name: 'TV', offers: { '@type': 'AggregateOffer', lowPrice: '300000', highPrice: '300000', priceCurrency: 'NGN' } }));
    expect(extractProduct(same, URL_)!.priceKobo).toBe(30000000n);
    const range = page(ld({ '@type': 'Product', name: 'TV', offers: { '@type': 'AggregateOffer', lowPrice: '300000', highPrice: '500000' } }));
    expect(extractProduct(range, URL_)).toBeNull();
    const nested = page(ld({ '@type': 'Product', name: 'TV', offers: { '@type': 'AggregateOffer', offers: [{ price: 1, sku: 'a' }, { price: 2, sku: 'b' }] } }));
    expect(extractProduct(nested, URL_)!.variants).toHaveLength(2);
  });

  it('copes with broken JSON, raw newlines inside strings, CDATA and pages without products', () => {
    const broken = page(`<script type="application/ld+json">{ not json</script>`);
    expect(extractProduct(broken, URL_)).toBeNull();
    const newlines = page(`<script type='application/ld+json'>{"@type":"Product","name":"Line\nbreak","offers":{"price":"1000"}}</script>`);
    expect(extractProduct(newlines, URL_)!.name).toBe('Line break');
    const cdata = page(`<script type="application/ld+json"><![CDATA[{"@type":"Product","name":"C","offers":{"price":"5"}}]]></script>`);
    expect(extractProduct(cdata, URL_)!.priceKobo).toBe(500n);
    expect(extractProduct(page(ld({ '@type': 'Organization', name: 'Shop' })), URL_)).toBeNull();
    expect(extractProduct(page(ld({ '@type': 'Product', offers: { price: '5' } })), URL_)).toBeNull(); // no name
    expect(extractProduct(page(ld({ '@type': 'Product', name: 'Free', offers: { price: '0' } })), URL_)).toBeNull();
  });
});

describe('extractProduct: meta tags and microdata', () => {
  it('reads Open Graph product price tags', () => {
    const html = page(`
      <meta property="og:title" content="Deep Freezer 300L">
      <meta property='og:image' content='/f.jpg'>
      <meta property="product:price:amount" content="385,000.00">
      <meta property="product:price:currency" content="NGN">`);
    expect(extractProduct(html, URL_)).toMatchObject({ name: 'Deep Freezer 300L', priceKobo: 38500000n, currency: 'NGN', imageUrl: 'https://shop.example.com/f.jpg', via: 'meta' });
  });

  it('falls back to <title> for the name', () => {
    const html = `<html><head><title>Rice 50kg | Shop</title><meta name="og:price:amount" content=65000></head></html>`;
    expect(extractProduct(html, URL_)).toMatchObject({ name: 'Rice 50kg | Shop', priceKobo: 6500000n });
  });

  it('reads microdata', () => {
    const html = page(
      '',
      `<div itemscope itemtype="https://schema.org/Product">
        <h1 itemprop="name">Water Pump</h1>
        <img itemprop="image" src="https://cdn.example.com/p.jpg">
        <span itemprop="price" content="78000">₦78,000</span>
        <meta itemprop="priceCurrency" content="NGN">
      </div>`,
    );
    expect(extractProduct(html, URL_)).toMatchObject({ name: 'Water Pump', priceKobo: 7800000n, currency: 'NGN', imageUrl: 'https://cdn.example.com/p.jpg', via: 'microdata' });
  });

  it('returns null with no price anywhere', () => {
    expect(extractProduct(page('<meta property="og:title" content="About us">'), URL_)).toBeNull();
  });
});

describe('pickVariant', () => {
  const variants = [
    { name: 'Black', sku: 'CH-B', priceKobo: 100n, ref: '111' },
    { name: 'Leather', sku: 'CH-L', priceKobo: 200n, ref: '222' },
  ];
  it('matches by variant id, then SKU, then price', () => {
    expect(pickVariant(variants, { ref: '222' })?.name).toBe('Leather');
    expect(pickVariant(variants, { ref: 'nope', sku: 'ch-b' })?.name).toBe('Black');
    expect(pickVariant(variants, { priceKobo: 200n })?.name).toBe('Leather');
    expect(pickVariant(variants, { priceKobo: 150n })).toBeNull();
    expect(pickVariant([], { ref: '111' })).toBeNull();
  });
});
```
