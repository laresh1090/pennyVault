# backend/src/services/product-extract.ts

Copy this file to `project/backend/src/services/product-extract.ts`. 339 lines. Generated from the real code: do not edit here.

```ts
/*
 * Read a product (name, price, image, variants) out of a web page's HTML. Pure: no I/O.
 *
 * Most shops already publish this for Google Shopping, so merchants don't type their products
 * into PennyVault twice. In order of trust:
 *   1. JSON-LD  <script type="application/ld+json"> with @type Product / ProductGroup
 *      (Shopify, WooCommerce, Wix, Yoast, Rank Math...)
 *   2. meta tags: product:price:amount, og:price:amount, og:title, og:image
 *   3. microdata: itemprop="price" / "priceCurrency" / "name" / "image"
 *
 * Prices become minor units (kobo, cents): every currency we support has 2 decimals.
 */

export interface ExtractedVariant {
  name: string | null;
  sku: string | null;
  priceKobo: bigint;
  /** variant id taken from the offer's URL (?variant=123), used to match the shopper's choice */
  ref: string | null;
}

export interface ExtractedProduct {
  name: string;
  priceKobo: bigint;
  currency: string | null;
  imageUrl: string | null;
  sku: string | null;
  variants: ExtractedVariant[];
  via: 'json-ld' | 'meta' | 'microdata';
}

const MAX_VARIANTS = 50;

// ---------------------------------------------------------------- small helpers

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (m, code: string) => {
    const c = code.toLowerCase();
    if (c.startsWith('#x')) return safeChar(parseInt(c.slice(2), 16), m);
    if (c.startsWith('#')) return safeChar(parseInt(c.slice(1), 10), m);
    return ENTITIES[c] ?? m;
  });
}

function safeChar(cp: number, fallback: string): string {
  return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : fallback;
}

const clean = (s: unknown, max = 200): string | null => {
  if (typeof s !== 'string' && typeof s !== 'number') return null;
  const v = decodeEntities(String(s)).replace(/\s+/g, ' ').trim();
  return v ? v.slice(0, max) : null;
};

/**
 * A price as written on a page or in JSON-LD → minor units, or null.
 * "1250000", "1,250,000.00", "₦1,250,000", "1.250.000,50", 1250000.5
 */
export function parsePrice(value: unknown): bigint | null {
  let s: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    s = value.toFixed(2);
  } else if (typeof value === 'string') {
    s = value.replace(/[^\d.,]/g, '');
  } else return null;
  if (!s || !/\d/.test(s)) return null;

  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  let whole: string;
  let frac = '';
  if (lastDot >= 0 && lastComma >= 0) {
    // both: whichever comes last is the decimal mark
    const dec = Math.max(lastDot, lastComma);
    const thousands = dec === lastDot ? ',' : '.';
    const head = s.slice(0, dec);
    if (!new RegExp(`^\\d{1,3}(\\${thousands}\\d{3})*$`).test(head)) return null;
    whole = head.replace(/[.,]/g, '');
    frac = s.slice(dec + 1);
  } else if (lastComma >= 0) {
    if (/^\d{1,3}(,\d{3})+$/.test(s)) whole = s.replace(/,/g, '');
    else if (/^\d+,\d{1,2}$/.test(s)) [whole, frac] = s.split(',');
    else return null;
  } else if (lastDot >= 0) {
    if (/^\d{1,3}(\.\d{3}){2,}$/.test(s)) whole = s.replace(/\./g, ''); // 1.250.000
    else if (/^\d*\.\d+$/.test(s)) [whole, frac] = s.split('.');
    else return null;
  } else whole = s;

  if (!/^\d*$/.test(whole) || !/^\d*$/.test(frac)) return null;
  whole = whole || '0';
  // round to 2 decimals (half up)
  let kobo = BigInt(whole) * 100n + BigInt((frac + '00').slice(0, 2));
  if (frac.length > 2 && Number(frac[2]) >= 5) kobo += 1n;
  if (whole.length > 15) return null;
  return kobo > 0n ? kobo : null;
}

const currencyOf = (v: unknown): string | null => {
  const c = typeof v === 'string' ? v.trim().toUpperCase() : '';
  return /^[A-Z]{3}$/.test(c) ? c : null;
};

function absoluteUrl(v: unknown, base: string): string | null {
  let raw: unknown = v;
  if (Array.isArray(raw)) raw = raw[0];
  if (raw && typeof raw === 'object') raw = (raw as Record<string, unknown>).url ?? (raw as Record<string, unknown>).contentUrl;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const u = new URL(decodeEntities(raw.trim()), base);
    if (u.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(u.hostname)) u.protocol = 'https:';
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.toString().slice(0, 500);
  } catch {
    return null;
  }
}

function variantRef(offerUrl: unknown, base: string): string | null {
  if (typeof offerUrl !== 'string') return null;
  try {
    const u = new URL(offerUrl, base);
    return u.searchParams.get('variant') ?? null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- JSON-LD

type Node = Record<string, unknown>;

const typesOf = (n: Node): string[] => {
  const t = n['@type'];
  return (Array.isArray(t) ? t : [t]).filter((x): x is string => typeof x === 'string').map((x) => x.replace(/^.*[/#]/, ''));
};

function parseJsonLoose(text: string): unknown {
  const t = text.trim().replace(/^<!\[CDATA\[|\]\]>$/g, '');
  try {
    return JSON.parse(t);
  } catch {
    // some themes leave raw newlines/tabs inside strings
    try {
      return JSON.parse(t.replace(/[\u0000-\u001f]+/g, ' '));
    } catch {
      return null;
    }
  }
}

function collectNodes(value: unknown, out: Node[], depth = 0): void {
  if (depth > 6 || value == null) return;
  if (Array.isArray(value)) {
    for (const v of value) collectNodes(v, out, depth + 1);
    return;
  }
  if (typeof value !== 'object') return;
  const n = value as Node;
  out.push(n);
  if (n['@graph']) collectNodes(n['@graph'], out, depth + 1);
  if (n.mainEntity) collectNodes(n.mainEntity, out, depth + 1);
}

interface OfferPrice {
  priceKobo: bigint;
  currency: string | null;
  sku: string | null;
  name: string | null;
  ref: string | null;
}

function offersOf(raw: unknown, base: string): OfferPrice[] {
  const out: OfferPrice[] = [];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const o of list) {
    if (!o || typeof o !== 'object') continue;
    const offer = o as Node;
    const types = typesOf(offer);
    if (types.includes('AggregateOffer')) {
      if (offer.offers) {
        out.push(...offersOf(offer.offers, base));
        continue;
      }
      const low = parsePrice(offer.lowPrice);
      const high = parsePrice(offer.highPrice);
      // a range without the individual offers can't be priced safely; equal ends are one price
      const price = low != null && (high == null || high === low) ? low : parsePrice(offer.price);
      if (price != null) out.push({ priceKobo: price, currency: currencyOf(offer.priceCurrency), sku: null, name: null, ref: null });
      continue;
    }
    const spec = Array.isArray(offer.priceSpecification) ? offer.priceSpecification[0] : offer.priceSpecification;
    const price = parsePrice(offer.price) ?? (spec && typeof spec === 'object' ? parsePrice((spec as Node).price) : null);
    if (price == null) continue;
    const currency = currencyOf(offer.priceCurrency) ?? (spec && typeof spec === 'object' ? currencyOf((spec as Node).priceCurrency) : null);
    out.push({ priceKobo: price, currency, sku: clean(offer.sku, 64), name: clean(offer.name), ref: variantRef(offer.url, base) });
  }
  return out;
}

function fromProductNode(n: Node, base: string): ExtractedProduct | null {
  const name = clean(n.name);
  if (!name) return null;
  const offers = offersOf(n.offers, base);
  const variants: ExtractedVariant[] = [];

  // ProductGroup: prices live on the variants
  if (typesOf(n).includes('ProductGroup') || n.hasVariant) {
    const list = Array.isArray(n.hasVariant) ? n.hasVariant : n.hasVariant ? [n.hasVariant] : [];
    for (const v of list) {
      if (!v || typeof v !== 'object') continue;
      const vo = offersOf((v as Node).offers, base);
      if (!vo.length) continue;
      variants.push({ name: clean((v as Node).name), sku: clean((v as Node).sku, 64) ?? vo[0].sku, priceKobo: vo[0].priceKobo, ref: vo[0].ref });
      offers.push(vo[0]);
    }
  } else if (offers.length > 1) {
    for (const o of offers) variants.push({ name: o.name, sku: o.sku, priceKobo: o.priceKobo, ref: o.ref });
  }
  if (!offers.length) return null;

  // Default price: the only one, or the lowest (shown as "from"); the shopper's choice is matched later.
  const lowest = offers.reduce((a, b) => (b.priceKobo < a.priceKobo ? b : a));
  const distinct = new Set(offers.map((o) => o.priceKobo.toString()));
  return {
    name,
    priceKobo: lowest.priceKobo,
    currency: lowest.currency ?? offers.find((o) => o.currency)?.currency ?? null,
    imageUrl: absoluteUrl(n.image, base),
    sku: clean(n.sku, 64) ?? (offers.length === 1 ? offers[0].sku : null),
    variants: distinct.size > 1 || variants.length > 1 ? variants.slice(0, MAX_VARIANTS) : [],
    via: 'json-ld',
  };
}

function fromJsonLd(html: string, base: string): ExtractedProduct | null {
  const re = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  const nodes: Node[] = [];
  for (const m of html.matchAll(re)) collectNodes(parseJsonLoose(m[1]), nodes);
  for (const n of nodes) {
    const t = typesOf(n);
    if (t.includes('Product') || t.includes('ProductGroup') || t.includes('IndividualProduct')) {
      const p = fromProductNode(n, base);
      if (p) return p;
    }
  }
  return null;
}

// ---------------------------------------------------------------- meta tags + microdata

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return out;
}

function metaMap(html: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    const key = (a.property ?? a.name ?? a.itemprop ?? '').toLowerCase();
    if (key && a.content != null && !map.has(key)) map.set(key, a.content);
  }
  return map;
}

function fromMeta(html: string, base: string): ExtractedProduct | null {
  const meta = metaMap(html);
  const price = parsePrice(meta.get('product:price:amount') ?? meta.get('og:price:amount') ?? meta.get('product:sale_price:amount'));
  if (price == null) return null;
  const title = meta.get('og:title') ?? html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const name = clean(title);
  if (!name) return null;
  return {
    name,
    priceKobo: price,
    currency: currencyOf(meta.get('product:price:currency') ?? meta.get('og:price:currency')),
    imageUrl: absoluteUrl(meta.get('og:image'), base),
    sku: clean(meta.get('product:retailer_item_id'), 64),
    variants: [],
    via: 'meta',
  };
}

function fromMicrodata(html: string, base: string): ExtractedProduct | null {
  const prop = (name: string): { value: string | null; tag: string } | null => {
    // the exact property ("price", not "priceCurrency"), on any tag (h1, span, meta...)
    const m = html.match(new RegExp(`<[a-z][a-z0-9]*\\b[^>]*itemprop\\s*=\\s*["']?${name}(?=["'\\s>])["']?[^>]*>([^<]*)`, 'i'));
    if (!m) return null;
    const a = attrs(m[0]);
    return { value: a.content ?? a.src ?? a.href ?? (m[1]?.trim() || null), tag: m[0] };
  };
  const price = parsePrice(prop('price')?.value);
  if (price == null) return null;
  const name = clean(prop('name')?.value);
  if (!name) return null;
  return {
    name,
    priceKobo: price,
    currency: currencyOf(prop('priceCurrency')?.value),
    imageUrl: absoluteUrl(prop('image')?.value, base),
    sku: clean(prop('sku')?.value, 64),
    variants: [],
    via: 'microdata',
  };
}

/** The product on this page, or null when the page doesn't describe one with a price. */
export function extractProduct(html: string, pageUrl: string): ExtractedProduct | null {
  return fromJsonLd(html, pageUrl) ?? fromMeta(html, pageUrl) ?? fromMicrodata(html, pageUrl);
}

/** Which variant the shopper picked: by variant id in the URL, then SKU, then price. */
export function pickVariant(
  variants: ExtractedVariant[],
  choice: { ref?: string | null; sku?: string | null; priceKobo?: bigint | null },
): ExtractedVariant | null {
  if (!variants.length) return null;
  if (choice.ref) {
    const v = variants.find((x) => x.ref === choice.ref);
    if (v) return v;
  }
  if (choice.sku) {
    const v = variants.find((x) => x.sku && x.sku.toLowerCase() === choice.sku!.toLowerCase());
    if (v) return v;
  }
  if (choice.priceKobo != null) {
    const v = variants.find((x) => x.priceKobo === choice.priceKobo);
    if (v) return v;
  }
  return null;
}
```
