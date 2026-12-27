# backend/src/routes/merchant/catalog.ts

Copy this file to `project/backend/src/routes/merchant/catalog.ts`. 290 lines. Generated from the real code: do not edit here.

```ts
import { Router } from 'express';
import { z } from 'zod';
import { Prisma, type Product } from '@prisma/client';
import { db, isUniqueError } from '../../db';
import { can, merchantCtx } from '../../middleware/auth';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { audit } from '../../lib/audit';
import { minorUnits, normalizeOrigin } from '../../lib/validate';
import { onAllowedSite } from '../../lib/safe-fetch';
import { toJson } from '../../db';
import { planOptionsSchema, readPlanOptions } from '../../services/plan-options';
import { discoverProduct, importProgress, readVariants, runImport, type ImportProgress } from '../../services/discovery';
import { buildAgreement } from '../../services/agreement';
import { quoteAll } from '../../services/quote';

/**
 * The merchant's catalog: items customers can buy on installments. With the default price
 * protection ("catalog only") the widget's price always comes from here, never from the web page.
 * Called "catalog" because "products" already means Installments / Affiliates / Harjota.
 *
 *   GET    /v1/merchant/catalog?q=&status=active|review|archived|all
 *   POST   /v1/merchant/catalog
 *   PUT    /v1/merchant/catalog/:id          (also per-item plan options)
 *   DELETE /v1/merchant/catalog/:id          deletes, or archives if a checkout used it / it came from the website
 *   POST   /v1/merchant/catalog/:id/approve  offer an item found on the website / accept its new price
 *   POST   /v1/merchant/catalog/:id/reject   don't offer it / keep the old price
 *   POST   /v1/merchant/catalog/:id/recheck  read its page again now
 *   POST   /v1/merchant/catalog/import       { url } read product pages from the website (background)
 *   GET    /v1/merchant/catalog/import       progress of the last import
 *   GET    /v1/merchant/agreement/preview    the buyer agreement with sample numbers
 *
 * Catalog items are shared by test and live mode. Items found on the website (services/discovery.ts)
 * have source "website"; their name, price and picture follow the page.
 */
export const merchantCatalogRouter = Router();
const r = merchantCatalogRouter;

const MAX_PRICE = 10_000_000_000_00n; // ₦10bn in kobo: a sanity limit, not a business rule

const itemSchema = z.object({
  name: z.string().trim().min(2, 'Enter the item name').max(160),
  sku: z
    .string()
    .trim()
    .max(64)
    .regex(/^[A-Za-z0-9._-]*$/, 'Use letters, numbers, dots, dashes or underscores')
    .transform((v) => v || null)
    .nullable()
    .optional(),
  priceKobo: minorUnits.refine((v) => v > 0n, 'Enter a price').refine((v) => v <= MAX_PRICE, 'That price is too high'),
  imageUrl: z
    .string()
    .trim()
    .max(500)
    .refine((v) => v === '' || /^https:\/\//i.test(v), 'Use an https:// image link')
    .transform((v) => v || null)
    .nullable()
    .optional(),
  active: z.boolean().optional(),
  // null = use the store's plan rules
  planOptions: planOptionsSchema.nullable().optional(),
});

function view(p: Product) {
  return {
    id: p.id,
    name: p.name,
    sku: p.sku,
    priceKobo: p.priceKobo,
    imageUrl: p.imageUrl,
    active: p.active,
    source: p.source,
    pageUrl: p.pageUrl,
    needsReview: p.needsReview,
    reviewReason: p.reviewReason,
    pendingPriceKobo: p.pendingPriceKobo,
    planOptions: readPlanOptions(p.planOptions),
    variants: readVariants(p.variants).map((v) => ({ name: v.name, sku: v.sku, priceKobo: v.priceKobo })),
    lastCheckedAt: p.lastCheckedAt,
    lastSeenAt: p.lastSeenAt,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

/** Plan options must only use plan lengths 2-24; markups for lengths not offered are dropped. */
function cleanOptions(o: z.infer<typeof planOptionsSchema> | null | undefined, storeTenures: number[]) {
  if (o === undefined) return undefined;
  if (o === null) return Prisma.DbNull;
  const tenures = o.tenures ?? storeTenures;
  const markup = o.markupBpsByTenure ? Object.fromEntries(Object.entries(o.markupBpsByTenure).filter(([k]) => tenures.includes(Number(k)))) : undefined;
  const clean = { ...o, markupBpsByTenure: markup && Object.keys(markup).length ? markup : undefined };
  return readPlanOptions(clean) ? toJson(clean) : Prisma.DbNull;
}

function assertInstallments(enabled: string[]) {
  if (!enabled.includes('installments')) throw badRequest('product_not_enabled', 'Turn on Installments for your business first.');
}

async function storeTenures(merchantId: string): Promise<number[]> {
  const rules = await db.planRules.findUnique({ where: { merchantId }, select: { allowedTenures: true } });
  return rules?.allowedTenures ?? [];
}

async function findOwn(merchantId: string, id: string): Promise<Product> {
  const item = await db.product.findFirst({ where: { id, merchantId } });
  if (!item) throw notFound('Catalog item');
  return item;
}

function skuTaken(e: unknown): never {
  if (isUniqueError(e)) throw conflict('sku_taken', 'Another item already uses this SKU.');
  throw e;
}

r.get('/catalog', can('read'), async (req, res) => {
  const { merchant } = merchantCtx(req);
  const q = z
    .object({ q: z.string().trim().max(100).optional(), status: z.enum(['active', 'review', 'archived', 'all']).default('active') })
    .parse(req.query);
  const where: Prisma.ProductWhereInput = { merchantId: merchant.id };
  // "active" = on offer: live items, including ones whose new lower price is waiting (they still sell at the old price)
  if (q.status === 'active') Object.assign(where, { active: true, NOT: { needsReview: true, reviewReason: 'new' } });
  if (q.status === 'review') Object.assign(where, { active: true, needsReview: true });
  if (q.status === 'archived') where.active = false;
  if (q.q) where.OR = [{ name: { contains: q.q, mode: 'insensitive' } }, { sku: { contains: q.q, mode: 'insensitive' } }];
  const [items, reviewCount] = await Promise.all([
    db.product.findMany({ where, orderBy: [{ active: 'desc' }, { createdAt: 'desc' }], take: 500 }),
    db.product.count({ where: { merchantId: merchant.id, active: true, needsReview: true } }),
  ]);
  res.json({ items: items.map(view), reviewCount });
});

r.post('/catalog', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  assertInstallments(merchant.enabledProducts);
  const body = itemSchema.parse(req.body);
  const item = await db.product
    .create({
      data: {
        merchantId: merchant.id,
        name: body.name,
        sku: body.sku ?? null,
        priceKobo: body.priceKobo,
        imageUrl: body.imageUrl ?? null,
        active: body.active ?? true,
        planOptions: cleanOptions(body.planOptions, await storeTenures(merchant.id)),
      },
    })
    .catch(skuTaken);
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.catalog.create', after: view(item), ip: req.ip });
  res.status(201).json({ item: view(item) });
});

r.put('/catalog/:id', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const before = await findOwn(merchant.id, req.params.id);
  const body = itemSchema.partial().parse(req.body);
  const { planOptions, ...rest } = body;
  // Items read from the website take their name, price and picture from the page.
  if (before.source === 'website') {
    delete rest.name;
    delete rest.priceKobo;
    delete rest.imageUrl;
  }
  const item = await db.product
    .update({ where: { id: before.id }, data: { ...rest, planOptions: cleanOptions(planOptions, await storeTenures(merchant.id)) } })
    .catch(skuTaken);
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.catalog.update', before: view(before), after: view(item), ip: req.ip });
  res.json({ item: view(item) });
});

r.delete('/catalog/:id', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const item = await findOwn(merchant.id, req.params.id);
  // Keep items that checkouts or plans point at, so their history still makes sense: archive instead.
  // Website items are hidden rather than deleted, or the next shopper visit would add them back.
  const used = await db.checkoutSession.count({ where: { productId: item.id } });
  if (used > 0 || item.source === 'website') {
    const archived = await db.product.update({ where: { id: item.id }, data: { active: false } });
    await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.catalog.archive', before: view(item), ip: req.ip });
    res.json({ archived: true, item: view(archived) });
    return;
  }
  await db.product.delete({ where: { id: item.id } });
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.catalog.delete', before: view(item), ip: req.ip });
  res.json({ deleted: true });
});

// ================================================================ ITEMS FOUND ON THE WEBSITE

r.post('/catalog/:id/approve', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const before = await findOwn(merchant.id, req.params.id);
  const item = await db.product.update({
    where: { id: before.id },
    data: {
      active: true,
      needsReview: false,
      reviewReason: null,
      pendingPriceKobo: null,
      ...(before.pendingPriceKobo != null ? { priceKobo: before.pendingPriceKobo } : {}),
    },
  });
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.catalog.approve', before: view(before), after: view(item), ip: req.ip });
  res.json({ item: view(item) });
});

r.post('/catalog/:id/reject', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const before = await findOwn(merchant.id, req.params.id);
  // A new item is hidden; a held price drop is dropped and the current price stays.
  const data: Prisma.ProductUpdateInput =
    before.reviewReason === 'price_drop'
      ? { needsReview: false, reviewReason: null, pendingPriceKobo: null }
      : { active: false, needsReview: false, reviewReason: null, pendingPriceKobo: null };
  const item = await db.product.update({ where: { id: before.id }, data });
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.catalog.reject', before: view(before), after: view(item), ip: req.ip });
  res.json({ item: view(item) });
});

r.post('/catalog/:id/recheck', can('settings'), async (req, res) => {
  const { merchant } = merchantCtx(req);
  const item = await findOwn(merchant.id, req.params.id);
  if (item.source !== 'website' || !item.pageUrl) throw badRequest('not_from_website', 'Only items found on your website can be checked again.');
  const rules = await db.planRules.findUniqueOrThrow({ where: { merchantId: merchant.id } });
  const found = await discoverProduct(merchant, { discovery: rules.discovery === 'OFF' ? 'REVIEW' : rules.discovery }, item.pageUrl, { force: true });
  if (!found.ok) {
    const messages: Record<string, string> = {
      not_allowed_domain: "This page isn't on your allowed websites any more.",
      no_product_data: "We couldn't find a product with a price on this page.",
      fetch_failed: "We couldn't open this page. Check that it's online.",
      busy: 'We are already checking this page. Try again in a minute.',
      hidden: 'This item is hidden. Restore it first.',
      currency_mismatch: "The page's price is in a different currency from your store.",
    };
    throw badRequest(found.reason, messages[found.reason] ?? "We couldn't check this page.");
  }
  res.json({ item: view(found.product) });
});

r.get('/catalog/import', can('read'), async (req, res) => {
  const { merchant } = merchantCtx(req);
  res.json({ progress: await importProgress(merchant.id) });
});

r.post('/catalog/import', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  assertInstallments(merchant.enabledProducts);
  const { url } = z.object({ url: z.string().trim().min(3, 'Enter your website address').max(300) }).parse(req.body);
  const origin = normalizeOrigin(url);
  if (!origin) throw badRequest('invalid_input', 'Enter a website address like shop.com.', { url: ['Enter a website address like shop.com'] });
  if (!onAllowedSite(origin, merchant.allowedDomains)) {
    throw badRequest('not_allowed_domain', 'Add this website to your allowed websites first (Settings → Integration).', { url: ['Not one of your allowed websites'] });
  }
  const current = await importProgress(merchant.id);
  if (current?.status === 'running' && Date.now() - Date.parse(current.startedAt) < 10 * 60_000) {
    throw badRequest('import_running', 'An import is already running. It will finish in a few minutes.');
  }
  const rules = await db.planRules.findUniqueOrThrow({ where: { merchantId: merchant.id } });
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.catalog.import', after: { site: origin }, ip: req.ip });
  // Runs after we answer; the dashboard polls GET /catalog/import.
  const started: ImportProgress = { status: 'running', site: origin, found: 0, checked: 0, added: 0, updated: 0, skipped: 0, startedAt: new Date().toISOString() };
  void runImport(merchant, rules, origin).catch(() => undefined);
  res.status(202).json({ progress: started });
});

// ================================================================ BUYER AGREEMENT

r.get('/agreement/preview', can('read'), async (req, res) => {
  const { merchant } = merchantCtx(req);
  const rules = await db.planRules.findUniqueOrThrow({ where: { merchantId: merchant.id } });
  // Sample: an item halfway between the store's limits (or 500,000), on the longest plan.
  const min = rules.minPriceKobo;
  const max = rules.maxPriceKobo;
  let price = max != null ? (min + max) / 2n : min > 50_000_000n ? min : 50_000_000n;
  if (price <= 0n) price = 50_000_000n;
  const quotes = quoteAll({ rules, fees: { pvFeeBps: merchant.pvFeeBps, pvFeeCapKobo: merchant.pvFeeCapKobo }, currency: merchant.currency }, price);
  const q = quotes[quotes.length - 1];
  if (!q) throw badRequest('no_plans', 'Set at least one plan length to preview the agreement.');
  const agreement = buildAgreement({
    store: { businessName: merchant.businessName, supportEmail: merchant.supportEmail, email: merchant.email },
    rules,
    itemName: 'Sample item',
    quote: q,
    sample: true,
  });
  res.json({ agreement });
});
```
