# backend/src/services/discovery.ts

Copy this file to `project/backend/src/services/discovery.ts`. 350 lines. Generated from the real code: do not edit here.

```ts
/*
 * Products found on the merchant's own website.
 *
 * The widget tells us which page it is on; our server reads that page itself, finds the product
 * (services/product-extract.ts) and keeps a catalog item for it. The shopper's browser never
 * decides the price: at most it tells us "the price looks different now", which makes us read
 * the page again (not more than once every few minutes).
 *
 *   discovery OFF     only items typed into the catalog
 *   discovery REVIEW  found items wait in "Needs review" until the merchant approves them
 *   discovery AUTO    found items are offered at once (still within the store's price limits)
 *
 * A price DROP of more than 25% is never applied automatically: it waits for approval, so a
 * typo on the shop ("₦12,000" for "₦1,200,000") can't sell an item for 1% of its price.
 */

import type { Merchant, PlanRules, Prisma, Product } from '@prisma/client';
import { db, toJson } from '../db';
import { redis } from '../redis';
import { config } from '../config';
import { logger } from '../logger';
import { rateLimit } from '../lib/ratelimit';
import { sha256 } from '../lib/crypto';
import { FetchBlocked, fetchMerchantPage, onAllowedSite, type SafeFetchOptions } from '../lib/safe-fetch';
import { normalizePageUrl } from '../lib/page-url';
import { extractProduct, type ExtractedProduct, type ExtractedVariant } from './product-extract';

export const FRESH_MS = 6 * 60 * 60 * 1000; // read a page again after 6 hours
export const RECHECK_MIN_MS = 5 * 60 * 1000; // a price mismatch re-reads at most every 5 minutes
export const BIG_DROP_BPS = 2_500n; // drops above 25% wait for the merchant
const NO_PRODUCT_TTL = 10 * 60; // seconds before a page without a product is read again

export type DiscoverFail =
  | 'bad_url'
  | 'not_allowed_domain'
  | 'discovery_off'
  | 'no_product_data'
  | 'fetch_failed'
  | 'currency_mismatch'
  | 'busy'
  | 'hidden';

export type DiscoverResult = { ok: true; product: Product; checked: boolean } | { ok: false; reason: DiscoverFail; detail?: string };

type MerchantLite = Pick<Merchant, 'id' | 'currency' | 'allowedDomains'>;
type RulesLite = Pick<PlanRules, 'discovery'>;
type Fetcher = typeof fetchMerchantPage;

export { normalizePageUrl } from '../lib/page-url';

// ---------------------------------------------------------------- reading one page

function fetchOptions(merchant: MerchantLite, kind: 'html' | 'xml' = 'html'): SafeFetchOptions {
  return { allowedOrigins: merchant.allowedDomains, allowPrivate: config.DISCOVERY_ALLOW_PRIVATE, kind };
}

const variantsJson = (variants: ExtractedVariant[]) =>
  variants.length ? toJson(variants.map((v) => ({ name: v.name, sku: v.sku, priceKobo: v.priceKobo.toString(), ref: v.ref }))) : undefined;

/** Stored variants back as typed values. */
export function readVariants(value: Prisma.JsonValue | null): ExtractedVariant[] {
  if (!Array.isArray(value)) return [];
  const out: ExtractedVariant[] = [];
  for (const v of value) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const o = v as Record<string, unknown>;
    if (typeof o.priceKobo !== 'string' || !/^\d+$/.test(o.priceKobo)) continue;
    out.push({
      name: typeof o.name === 'string' ? o.name : null,
      sku: typeof o.sku === 'string' ? o.sku : null,
      priceKobo: BigInt(o.priceKobo),
      ref: typeof o.ref === 'string' ? o.ref : null,
    });
  }
  return out;
}

/** Is this price one the page actually offers (the item or one of its variants)? */
export function knownPrice(product: Pick<Product, 'priceKobo' | 'variants'> & { pendingPriceKobo?: bigint | null }, priceKobo: bigint): boolean {
  // While a drop waits for approval, the page last said the pending price, not the live one: a
  // shopper seeing the live price again means the shop changed it back, so read the page again.
  const lastRead = product.pendingPriceKobo ?? product.priceKobo;
  return lastRead === priceKobo || readVariants(product.variants).some((v) => v.priceKobo === priceKobo);
}

async function readPage(merchant: MerchantLite, url: string, fetcher: Fetcher): Promise<ExtractedProduct | DiscoverFail> {
  try {
    const page = await fetcher(url, fetchOptions(merchant));
    return extractProduct(page.html, page.url) ?? 'no_product_data';
  } catch (e) {
    if (e instanceof FetchBlocked) {
      logger.info({ merchantId: merchant.id, url, reason: e.reason }, 'discovery: page not read');
      return e.reason === 'not_allowed_domain' ? 'not_allowed_domain' : 'fetch_failed';
    }
    throw e;
  }
}

/** Save what we read: create the item, or update it (big price drops wait for approval). */
async function saveFound(merchant: MerchantLite, rules: RulesLite, url: string, found: ExtractedProduct, existing: Product | null): Promise<Product> {
  const now = new Date();
  const common = {
    name: found.name,
    imageUrl: found.imageUrl,
    currency: found.currency ?? merchant.currency,
    variants: variantsJson(found.variants) ?? (existing?.variants != null ? toJson([]) : undefined),
    lastCheckedAt: now,
  };

  if (!existing) {
    const review = rules.discovery !== 'AUTO';
    return db.product.upsert({
      where: { merchantId_pageUrl: { merchantId: merchant.id, pageUrl: url } },
      update: { ...common, priceKobo: found.priceKobo },
      create: {
        merchantId: merchant.id,
        source: 'website',
        pageUrl: url,
        priceKobo: found.priceKobo,
        needsReview: review,
        reviewReason: review ? 'new' : null,
        ...common,
      },
    });
  }

  const data: Prisma.ProductUpdateInput = { ...common };
  const old = existing.priceKobo;
  const next = found.priceKobo;
  if (next !== old) {
    const bigDrop = next < old && (old - next) * 10_000n > old * BIG_DROP_BPS;
    if (bigDrop) {
      data.pendingPriceKobo = next;
      data.needsReview = true;
      data.reviewReason = existing.reviewReason === 'new' ? 'new' : 'price_drop';
    } else {
      data.priceKobo = next;
      data.pendingPriceKobo = null;
      if (existing.reviewReason === 'price_drop') {
        data.needsReview = false;
        data.reviewReason = null;
      }
    }
  } else if (existing.pendingPriceKobo != null) {
    // the page went back to the live price: nothing to approve any more
    data.pendingPriceKobo = null;
    if (existing.reviewReason === 'price_drop') {
      data.needsReview = false;
      data.reviewReason = null;
    }
  }
  return db.product.update({ where: { id: existing.id }, data });
}

/**
 * The catalog item for a product page, reading the page when we have to.
 * `hintPriceKobo` is the price the shopper's browser saw: only used to decide whether to re-read.
 */
export async function discoverProduct(
  merchant: MerchantLite,
  rules: RulesLite,
  pageUrl: string,
  opts: { hintPriceKobo?: bigint | null; force?: boolean; fetcher?: Fetcher } = {},
): Promise<DiscoverResult> {
  if (rules.discovery === 'OFF') return { ok: false, reason: 'discovery_off' };
  const norm = normalizePageUrl(pageUrl);
  if (!norm) return { ok: false, reason: 'bad_url' };
  if (!onAllowedSite(norm.url, merchant.allowedDomains)) return { ok: false, reason: 'not_allowed_domain' };

  const existing = await db.product.findUnique({ where: { merchantId_pageUrl: { merchantId: merchant.id, pageUrl: norm.url } } });
  if (existing && !existing.active) return { ok: false, reason: 'hidden' };

  if (existing && !opts.force) {
    const age = Date.now() - (existing.lastCheckedAt?.getTime() ?? 0);
    const mismatch = opts.hintPriceKobo != null && !knownPrice(existing, opts.hintPriceKobo);
    if (age < FRESH_MS && !(mismatch && age >= RECHECK_MIN_MS)) return { ok: true, product: existing, checked: false };
  }

  // One read per page at a time, and a per-website budget so a busy (or abusive) page can't
  // make us hammer the merchant's server.
  const urlId = sha256(norm.url).slice(0, 32);
  // A page we recently found no product on isn't read again for a while.
  const noneKey = `disc:none:${merchant.id}:${urlId}`;
  if (!existing && !opts.force && (await redis.get(noneKey))) return { ok: false, reason: 'no_product_data' };

  const lockKey = `disc:lock:${merchant.id}:${urlId}`;
  const got = await redis.set(lockKey, '1', 'EX', 20, 'NX');
  if (got !== 'OK') return existing ? { ok: true, product: existing, checked: false } : { ok: false, reason: 'busy' };
  try {
    try {
      await rateLimit(`disc:${merchant.id}:${new URL(norm.url).host}`, 60, 60);
    } catch {
      return existing ? { ok: true, product: existing, checked: false } : { ok: false, reason: 'busy' };
    }
    const found = await readPage(merchant, norm.url, opts.fetcher ?? fetchMerchantPage);
    if (typeof found === 'string') {
      if (existing) {
        // keep offering the last known price, but don't try again on every page view
        await db.product.update({ where: { id: existing.id }, data: { lastCheckedAt: new Date() } });
        return { ok: true, product: existing, checked: true };
      }
      if (found === 'no_product_data') await redis.set(noneKey, '1', 'EX', NO_PRODUCT_TTL);
      return { ok: false, reason: found };
    }
    if ((found.currency ?? merchant.currency) !== merchant.currency) {
      return { ok: false, reason: 'currency_mismatch', detail: found.currency ?? undefined };
    }
    const product = await saveFound(merchant, rules, norm.url, found, existing);
    return { ok: true, product, checked: true };
  } finally {
    await redis.del(lockKey);
  }
}

// ---------------------------------------------------------------- importing a whole site

export interface ImportProgress {
  status: 'running' | 'done' | 'failed';
  site: string;
  found: number;
  checked: number;
  added: number;
  updated: number;
  skipped: number;
  message?: string;
  startedAt: string;
  finishedAt?: string;
}

const IMPORT_TTL = 60 * 60;
export const IMPORT_MAX = 50;
const importKey = (merchantId: string) => `disc:import:${merchantId}`;

export async function importProgress(merchantId: string): Promise<ImportProgress | null> {
  const raw = await redis.get(importKey(merchantId));
  return raw ? (JSON.parse(raw) as ImportProgress) : null;
}

async function saveProgress(merchantId: string, p: ImportProgress): Promise<void> {
  await redis.set(importKey(merchantId), JSON.stringify(p), 'EX', IMPORT_TTL);
}

const locs = (xml: string) => [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?([^<\]]+?)(?:\]\]>)?\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, '&').trim());
const looksLikeProduct = (url: string) => /\/(products?|shop|item|p)\/[^/?#]+/i.test(new URL(url).pathname);

/** Product page URLs from the site's sitemap, or from links on its home page. */
export async function findProductPages(merchant: MerchantLite, site: string, fetcher: Fetcher = fetchMerchantPage): Promise<string[]> {
  const origin = new URL(site).origin;
  const pages = new Set<string>();
  const sameSite = (u: string) => {
    try {
      return onAllowedSite(u, merchant.allowedDomains);
    } catch {
      return false;
    }
  };

  const tryXml = async (url: string) => {
    try {
      return (await fetcher(url, fetchOptions(merchant, 'xml'))).html;
    } catch {
      return null;
    }
  };

  let root: string | null = null;
  for (const path of ['/sitemap.xml', '/sitemap_index.xml', '/wp-sitemap.xml', '/product-sitemap.xml']) {
    root = await tryXml(origin + path);
    if (root) break;
  }
  if (root) {
    if (/<sitemapindex/i.test(root)) {
      const children = locs(root).filter(sameSite);
      const productMaps = children.filter((u) => /product/i.test(u));
      for (const child of (productMaps.length ? productMaps : children).slice(0, 3)) {
        const xml = await tryXml(child);
        if (!xml) continue;
        for (const u of locs(xml)) if (sameSite(u) && (productMaps.length || looksLikeProduct(u))) pages.add(u);
        if (pages.size >= IMPORT_MAX) break;
      }
    } else {
      for (const u of locs(root)) if (sameSite(u) && looksLikeProduct(u)) pages.add(u);
    }
  }

  if (!pages.size) {
    // No sitemap: collect product links from the home page.
    try {
      const home = await fetcher(origin + '/', fetchOptions(merchant));
      for (const m of home.html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["']/gi)) {
        try {
          const u = new URL(m[1], home.url).toString();
          if (sameSite(u) && looksLikeProduct(u)) pages.add(u);
        } catch {
          /* not a URL */
        }
      }
    } catch {
      /* nothing to read */
    }
  }

  const unique = new Map<string, string>();
  for (const p of pages) {
    const n = normalizePageUrl(p);
    if (n && !unique.has(n.url)) unique.set(n.url, n.url);
  }
  return [...unique.values()].slice(0, IMPORT_MAX);
}

/**
 * Read up to IMPORT_MAX product pages from the merchant's site into the catalog. Runs in the
 * background; progress is kept in Redis for the dashboard to poll. Found items follow the
 * store's discovery setting (REVIEW: wait for approval; AUTO: offered at once).
 */
export async function runImport(merchant: MerchantLite, rules: RulesLite, site: string, fetcher: Fetcher = fetchMerchantPage): Promise<ImportProgress> {
  const progress: ImportProgress = { status: 'running', site, found: 0, checked: 0, added: 0, updated: 0, skipped: 0, startedAt: new Date().toISOString() };
  await saveProgress(merchant.id, progress);
  try {
    const urls = await findProductPages(merchant, site, fetcher);
    progress.found = urls.length;
    await saveProgress(merchant.id, progress);
    const effective: RulesLite = { discovery: rules.discovery === 'OFF' ? 'REVIEW' : rules.discovery };

    let next = 0;
    const worker = async () => {
      while (next < urls.length) {
        const url = urls[next++];
        const before = await db.product.findUnique({ where: { merchantId_pageUrl: { merchantId: merchant.id, pageUrl: url } }, select: { id: true } });
        const r = await discoverProduct(merchant, effective, url, { force: true, fetcher });
        progress.checked++;
        if (!r.ok) progress.skipped++;
        else if (before) progress.updated++;
        else progress.added++;
        await saveProgress(merchant.id, progress);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    progress.status = 'done';
    if (!urls.length) progress.message = "We couldn't find product pages on this website. Check the address, or add items by hand.";
  } catch (e) {
    logger.error({ err: e, merchantId: merchant.id }, 'discovery import failed');
    progress.status = 'failed';
    progress.message = 'The import stopped unexpectedly. Please try again.';
  }
  progress.finishedAt = new Date().toISOString();
  await saveProgress(merchant.id, progress);
  return progress;
}
```
