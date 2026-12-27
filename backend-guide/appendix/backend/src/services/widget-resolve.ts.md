# backend/src/services/widget-resolve.ts

Copy this file to `project/backend/src/services/widget-resolve.ts`. 257 lines. Generated from the real code: do not edit here.

```ts
/*
 * What a widget button is selling and for how much. Used by the button (to show "from X/month")
 * and again by checkout, which never trusts the browser's numbers.
 *
 * Where the price comes from, in order:
 *   1. data-product="<id or SKU>"      → the catalog
 *   2. the page itself (discovery)     → our server reads the page; the catalog keeps the result
 *   3. data-price on the page          → only with "prices from my web pages" (within limits)
 * "Server sessions only" stores accept none of these (sessions come from their server, M9).
 */

import type { ApiKey, Merchant, Mode, PlanRules, Product } from '@prisma/client';
import { db } from '../db';
import { QuoteError, quoteAll, type Quote } from './quote';
import { rulesForItem } from './plan-options';
import { discoverProduct, normalizePageUrl, readVariants, type DiscoverFail } from './discovery';
import { pickVariant } from './product-extract';
import { onAllowedSite } from '../lib/safe-fetch';
import { availableCurrencies } from '../lib/paystack';

export interface WidgetKey {
  key: ApiKey;
  merchant: Merchant;
  rules: PlanRules;
  mode: Mode;
}

/** The store side of a WidgetKey: all the pricing code needs. */
export type Store = Pick<WidgetKey, 'merchant' | 'rules' | 'mode'>;

/** What the script tag's key gives: the store, and Installments' rules if it is set up (else null). */
export type ScriptKey = Omit<WidgetKey, 'rules'> & { rules: PlanRules | null };

/**
 * A public key → its store, or null (unknown or revoked). A store without Installments (say,
 * Affiliates only) still gets one: the script tracks referrals for it.
 */
export async function loadScriptKey(publicKey: string): Promise<ScriptKey | null> {
  if (!/^pk_(test|live)_[A-Za-z0-9]{10,64}$/.test(publicKey)) return null;
  const key = await db.apiKey.findUnique({ where: { publicKey }, include: { merchant: { include: { rules: true } } } });
  if (!key || key.revokedAt) return null;
  const { rules, ...merchant } = key.merchant;
  return { key, merchant, rules, mode: key.mode };
}

/** The Installments side of a script key, or null when Installments isn't set up. */
export const installmentsOf = (s: ScriptKey): WidgetKey | null => (s.rules ? { ...s, rules: s.rules } : null);

export type Unavailable =
  | 'not_enabled'
  | 'live_not_approved'
  | 'server_sessions_only'
  | 'unknown_product'
  | 'pending_review'
  | 'price_changed'
  | 'hidden'
  | 'no_price'
  | 'price_below_minimum'
  | 'price_above_maximum'
  | 'no_plans'
  | 'busy'
  | 'currency_mismatch'
  | 'currency_not_supported'
  | 'page_not_allowed';

/**
 * Items the store still has to look at. A big price drop is held until approved, and until then
 * we can't quote either price: the old one overcharges the buyer, the new one may be a mistake.
 */
function waiting(p: Product): Unavailable | null {
  if (p.needsReview && p.reviewReason === 'new') return 'pending_review';
  if (p.pendingPriceKobo != null) return 'price_changed';
  return null;
}

const MESSAGES: Record<Unavailable, string> = {
  not_enabled: "This store hasn't finished setting up installments.",
  live_not_approved: "This store's installments aren't live yet.",
  server_sessions_only: 'This store creates installment checkouts from its own server.',
  unknown_product: "This item isn't in the store's installment catalog.",
  pending_review: 'The store is still reviewing this item for installments.',
  price_changed: "This item's price just changed. Installments will be back once the store confirms it.",
  hidden: "The store doesn't offer installments on this item.",
  no_price: "We couldn't find this item's price.",
  price_below_minimum: 'This item costs less than the smallest amount the store offers installments for.',
  price_above_maximum: 'This item costs more than the largest amount the store offers installments for.',
  no_plans: 'No installment plan fits this price.',
  busy: 'Checking this item. Please try again in a moment.',
  currency_mismatch: "This item's currency doesn't match the store's.",
  currency_not_supported: "Installments aren't available in this store's currency yet.",
  page_not_allowed: "This website isn't on the store's list of allowed websites.",
};

export interface PageHint {
  name?: string | null;
  priceKobo?: bigint | null;
  sku?: string | null;
  imageUrl?: string | null;
}

export interface ResolveInput {
  product?: string | null;
  pageUrl: string;
  hint?: PageHint;
}

export interface ResolvedItem {
  productId: string | null;
  name: string;
  variantName: string | null;
  imageUrl: string | null;
  priceKobo: bigint;
  currency: string;
  /** catalog (typed in or approved), website (read by our server), page (data-price, not checked) */
  source: 'catalog' | 'website' | 'page';
  priceFromPage: boolean;
}

export type Resolution =
  | { ok: true; item: ResolvedItem; rules: PlanRules; quotes: Quote[]; product: Product | null }
  | { ok: false; reason: Unavailable; message: string };

const no = (reason: Unavailable): Resolution => ({ ok: false, reason, message: MESSAGES[reason] });

const DISCOVER_TO_UNAVAILABLE: Partial<Record<DiscoverFail, Unavailable>> = {
  hidden: 'hidden',
  busy: 'busy',
  currency_mismatch: 'currency_mismatch',
  not_allowed_domain: 'page_not_allowed',
};

/** Store-level checks that don't depend on the item. */
export function storeUnavailable(w: Store): Unavailable | null {
  const m = w.merchant;
  if (!m.enabledProducts.includes('installments') || !m.setupDone.includes('installments')) return 'not_enabled';
  // A rejected business keeps test mode while it fixes things; live is off until approved.
  if (m.status === 'SUSPENDED') return 'not_enabled';
  if (w.mode === 'LIVE' && !m.liveEnabled) return 'live_not_approved';
  if (w.rules.priceSource === 'SERVER_SESSION') return 'server_sessions_only';
  // Paystack must take the store's currency, and this server needs an account for it (lib/paystack.ts)
  if (!availableCurrencies(w.mode).includes(m.currency)) return 'currency_not_supported';
  return null;
}

function priceQuotes(w: Store, item: ResolvedItem, product: Product | null): Resolution {
  // an item priced in another currency (e.g. the store changed currency) is never re-read as this one
  if (item.currency !== w.merchant.currency) return no('currency_mismatch');
  const rules = rulesForItem(w.rules, product?.planOptions ?? null);
  try {
    const quotes = quoteAll({ rules, fees: { pvFeeBps: w.merchant.pvFeeBps, pvFeeCapKobo: w.merchant.pvFeeCapKobo }, currency: w.merchant.currency }, item.priceKobo);
    if (!quotes.length) return no('no_plans');
    return { ok: true, item, rules, quotes, product };
  } catch (e) {
    if (e instanceof QuoteError) {
      if (e.code === 'price_below_minimum' || e.code === 'price_above_maximum') return no(e.code);
      return no('no_plans');
    }
    throw e;
  }
}

function fromProduct(w: Store, p: Product, source: ResolvedItem['source'], choice: { ref?: string | null; hint?: PageHint }): ResolvedItem {
  const variant = pickVariant(readVariants(p.variants), { ref: choice.ref, sku: choice.hint?.sku, priceKobo: choice.hint?.priceKobo });
  return {
    productId: p.id,
    name: p.name,
    variantName: variant?.name && variant.name !== p.name ? variant.name : null,
    imageUrl: p.imageUrl,
    priceKobo: variant?.priceKobo ?? p.priceKobo,
    currency: p.currency ?? w.merchant.currency,
    source,
    priceFromPage: false,
  };
}

export async function resolveItem(w: WidgetKey, input: ResolveInput): Promise<Resolution> {
  const blocked = storeUnavailable(w);
  if (blocked) return no(blocked);
  if (!onAllowedSite(input.pageUrl, w.merchant.allowedDomains)) return no('page_not_allowed');
  const norm = normalizePageUrl(input.pageUrl);
  if (!norm) return no('page_not_allowed');

  // 1. a catalog item named on the button
  if (input.product) {
    const ref = input.product.trim();
    const p = await db.product.findFirst({ where: { merchantId: w.merchant.id, OR: [{ id: ref }, { sku: ref }] } });
    if (!p) return no('unknown_product');
    if (!p.active) return no('hidden');
    const held = waiting(p);
    if (held) return no(held);
    return priceQuotes(w, fromProduct(w, p, p.source === 'website' ? 'website' : 'catalog', { ref: norm.variantRef, hint: input.hint }), p);
  }

  // 2. the product on this page, read by our server
  if (w.rules.discovery !== 'OFF') {
    const found = await discoverProduct(w.merchant, w.rules, input.pageUrl, { hintPriceKobo: input.hint?.priceKobo ?? null });
    if (found.ok) {
      const p = found.product;
      const held = waiting(p);
      if (held) return no(held);
      void touchSeen(p);
      return priceQuotes(w, fromProduct(w, p, 'website', { ref: norm.variantRef, hint: input.hint }), p);
    }
    const mapped = DISCOVER_TO_UNAVAILABLE[found.reason];
    if (mapped) return no(mapped);
    // no product data on the page: fall through to a page price, if the store allows it
  }

  // 3. a price written on the page (data-price): shoppers can edit it, so only within limits
  if (w.rules.priceSource === 'PAGE_PRICE_WITH_LIMITS' && input.hint?.priceKobo && input.hint.name) {
    return priceQuotes(
      w,
      {
        productId: null,
        name: input.hint.name,
        variantName: null,
        imageUrl: input.hint.imageUrl ?? null,
        priceKobo: input.hint.priceKobo,
        currency: w.merchant.currency,
        source: 'page',
        priceFromPage: true,
      },
      null,
    );
  }
  return no(w.rules.discovery === 'OFF' ? 'unknown_product' : 'no_price');
}

/** Remember the item is still on the site (at most once an hour, to avoid a write per page view). */
async function touchSeen(p: Product): Promise<void> {
  if (p.lastSeenAt && Date.now() - p.lastSeenAt.getTime() < 60 * 60 * 1000) return;
  await db.product.update({ where: { id: p.id }, data: { lastSeenAt: new Date() } }).catch(() => undefined);
}

/**
 * A test checkout started from the dashboard's Sandbox page (TEST mode only): a catalog item, or a
 * name and price the store types in. The store is signed in, so no website check is needed, and
 * "server sessions only" stores can try their checkout too.
 */
export async function resolveForDashboard(w: Store, input: { productId: string } | { name: string; priceKobo: bigint }): Promise<Resolution> {
  const blocked = storeUnavailable(w);
  if (blocked && blocked !== 'server_sessions_only') return no(blocked);
  if ('productId' in input) {
    const p = await db.product.findFirst({ where: { merchantId: w.merchant.id, id: input.productId } });
    if (!p) return no('unknown_product');
    if (!p.active) return no('hidden');
    const held = waiting(p);
    if (held) return no(held);
    return priceQuotes(w, fromProduct(w, p, p.source === 'website' ? 'website' : 'catalog', {}), p);
  }
  return priceQuotes(
    w,
    { productId: null, name: input.name, variantName: null, imageUrl: null, priceKobo: input.priceKobo, currency: w.merchant.currency, source: 'catalog', priceFromPage: false },
    null,
  );
}
```
