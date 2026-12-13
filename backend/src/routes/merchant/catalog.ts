import { Router } from 'express';
import { z } from 'zod';
import type { Prisma, Product } from '@prisma/client';
import { db, isUniqueError } from '../../db';
import { can, merchantCtx } from '../../middleware/auth';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { audit } from '../../lib/audit';
import { minorUnits } from '../../lib/validate';

/**
 * The merchant's catalog: items customers can buy on installments. With the default price
 * protection ("catalog only") the widget's price always comes from here, never from the web page.
 * Called "catalog" because "products" already means Installments / Affiliates / Harjota.
 *
 *   GET    /v1/merchant/catalog?q=&status=active|archived|all
 *   POST   /v1/merchant/catalog
 *   PUT    /v1/merchant/catalog/:id
 *   DELETE /v1/merchant/catalog/:id    deletes, or archives if a checkout already used it
 *
 * Catalog items are shared by test and live mode.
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
});

function view(p: Product) {
  return { id: p.id, name: p.name, sku: p.sku, priceKobo: p.priceKobo, imageUrl: p.imageUrl, active: p.active, createdAt: p.createdAt, updatedAt: p.updatedAt };
}

function assertInstallments(enabled: string[]) {
  if (!enabled.includes('installments')) throw badRequest('product_not_enabled', 'Turn on Installments for your business first.');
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
    .object({ q: z.string().trim().max(100).optional(), status: z.enum(['active', 'archived', 'all']).default('active') })
    .parse(req.query);
  const where: Prisma.ProductWhereInput = { merchantId: merchant.id };
  if (q.status !== 'all') where.active = q.status === 'active';
  if (q.q) where.OR = [{ name: { contains: q.q, mode: 'insensitive' } }, { sku: { contains: q.q, mode: 'insensitive' } }];
  const items = await db.product.findMany({ where, orderBy: [{ active: 'desc' }, { createdAt: 'desc' }], take: 500 });
  res.json({ items: items.map(view) });
});

r.post('/catalog', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  assertInstallments(merchant.enabledProducts);
  const body = itemSchema.parse(req.body);
  const item = await db.product
    .create({ data: { merchantId: merchant.id, name: body.name, sku: body.sku ?? null, priceKobo: body.priceKobo, imageUrl: body.imageUrl ?? null, active: body.active ?? true } })
    .catch(skuTaken);
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.catalog.create', after: view(item), ip: req.ip });
  res.status(201).json({ item: view(item) });
});

r.put('/catalog/:id', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const before = await findOwn(merchant.id, req.params.id);
  const body = itemSchema.partial().parse(req.body);
  const item = await db.product.update({ where: { id: before.id }, data: body }).catch(skuTaken);
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.catalog.update', before: view(before), after: view(item), ip: req.ip });
  res.json({ item: view(item) });
});

r.delete('/catalog/:id', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const item = await findOwn(merchant.id, req.params.id);
  // Keep items that checkouts or plans point at, so their history still makes sense: archive instead.
  const used = await db.checkoutSession.count({ where: { productId: item.id } });
  if (used > 0) {
    const archived = await db.product.update({ where: { id: item.id }, data: { active: false } });
    await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.catalog.archive', before: view(item), ip: req.ip });
    res.json({ archived: true, item: view(archived) });
    return;
  }
  await db.product.delete({ where: { id: item.id } });
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.catalog.delete', before: view(item), ip: req.ip });
  res.json({ deleted: true });
});
