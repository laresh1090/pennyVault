# backend/src/routes/merchant/products.ts

Copy this file to `project/backend/src/routes/merchant/products.ts`. 271 lines. Generated from the real code: do not edit here.

```ts
import { Router } from 'express';
import { z } from 'zod';
import type { Merchant } from '@prisma/client';
import { db } from '../../db';
import { can, merchantCtx } from '../../middleware/auth';
import { badRequest } from '../../lib/errors';
import { audit } from '../../lib/audit';
import { emailSchema, minorUnits, type ProductKey } from '../../lib/validate';
import { publicMerchant } from '../../services/views';
import { MAX_LEVELS, MAX_TAX_BPS, MAX_TOTAL_BPS, MIN_TAX_BPS, rateIssues } from '../../services/affiliate-math';
import { retaxDrafts } from '../../services/affiliate-payouts';
import { onAllowedSite } from '../../lib/safe-fetch';

/**
 * Per-product setup, used by the onboarding wizard (one step per product) and later by
 * the dashboard settings pages. Saving a product's settings marks its setup as done.
 *
 *   GET / PUT  /v1/merchant/rules              Installments: plan lengths, markup, first payment, fees, release
 *   GET / PUT  /v1/merchant/affiliates/program Affiliates: commission, direct or nested levels, approval, payouts
 *   GET / PUT  /v1/merchant/harjota/setup      Harjota: outlets, cost categories, weekly report
 *
 * Every PUT answers { settings, merchant } so the client gets the new onboarding status too.
 */
export const merchantProductsRouter = Router();
const r = merchantProductsRouter;

function assertEnabled(merchant: Merchant, product: ProductKey) {
  if (!merchant.enabledProducts.includes(product)) {
    throw badRequest('product_not_enabled', `Turn on ${product} for your business first.`);
  }
}

/** Record that a product's setup step is finished (no-op if it already was). */
async function markSetupDone(merchant: Merchant, product: ProductKey): Promise<Merchant> {
  if (merchant.setupDone.includes(product)) return db.merchant.findUniqueOrThrow({ where: { id: merchant.id } });
  return db.merchant.update({ where: { id: merchant.id }, data: { setupDone: { push: product } } });
}

// ================================================================ TURN A PRODUCT ON

/**
 * Turn on another product from the dashboard. Its setup is then pending, so the client sends the
 * merchant back into the onboarding wizard, which resumes at that product's step (and at the payout
 * step first if the new product moves money and no bank is saved yet).
 */
r.post('/products/:key/enable', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const key = z.enum(['installments', 'affiliates', 'harjota']).parse(req.params.key);
  if (merchant.enabledProducts.includes(key)) {
    res.json({ merchant: publicMerchant(merchant) });
    return;
  }
  const updated = await db.merchant.update({ where: { id: merchant.id }, data: { enabledProducts: { push: key } } });
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.product.enable', after: { product: key }, ip: req.ip });
  res.json({ merchant: publicMerchant(updated) });
});

// ================================================================ INSTALLMENTS: plan rules

r.get('/rules', can('read'), async (req, res) => {
  const { merchant } = merchantCtx(req);
  res.json(await db.planRules.findUniqueOrThrow({ where: { merchantId: merchant.id } }));
});

r.put('/rules', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  assertEnabled(merchant, 'installments');
  const body = z
    .object({
      allowedTenures: z.array(z.number().int().min(2).max(24)).min(1, 'Pick at least one plan length').max(12),
      // {"3": 500, "6": 1000} = 5% added for 3-month plans, 10% for 6-month plans
      markupBpsByTenure: z.record(z.string().regex(/^\d+$/), z.number().int().min(0).max(5_000)),
      minFirstPaymentBps: z.number().int().min(0).max(9_000),
      feePaidBy: z.enum(['MERCHANT', 'CUSTOMER']),
      releasePolicy: z.enum(['ON_FIRST_PAYMENT', 'ON_FULL_PAYMENT', 'MERCHANT_DECIDES']),
      graceDays: z.number().int().min(0).max(90),
      // smallest / largest item price that can go on installments (null = no limit)
      minPriceKobo: minorUnits,
      maxPriceKobo: minorUnits.refine((v) => v > 0n, 'Enter a maximum above zero').nullable(),
      earlyPayoffDiscountBps: z.number().int().min(0).max(5_000),
      lateFeeKobo: minorUnits,
      priceSource: z.enum(['CATALOG_ONLY', 'PAGE_PRICE_WITH_LIMITS', 'SERVER_SESSION']),
      // items found on the merchant's website: OFF, wait for approval (REVIEW) or offer at once (AUTO)
      discovery: z.enum(['OFF', 'REVIEW', 'AUTO']),
      termsText: z
        .string()
        .trim()
        .max(5_000)
        .transform((v) => v || null)
        .nullable(),
      // what happens when a plan defaults (plan-defaults.ts)
      defaultAction: z.enum(['KEEP_CHARGING', 'STOP_CHARGING', 'COLLECTIONS', 'WRITE_OFF']),
      // the debt collection agency the store works with (needed for COLLECTIONS)
      collectionsEmail: z
        .string()
        .trim()
        .max(200)
        .transform((v) => v.toLowerCase() || null)
        .pipe(emailSchema.nullable())
        .nullable(),
    })
    .partial()
    .parse(req.body);

  const before = await db.planRules.findUniqueOrThrow({ where: { merchantId: merchant.id } });
  const defaultAction = body.defaultAction ?? before.defaultAction;
  const collectionsEmail = body.collectionsEmail === undefined ? before.collectionsEmail : body.collectionsEmail;
  if (defaultAction === 'COLLECTIONS' && !collectionsEmail) {
    throw badRequest('invalid_input', "Add your collections partner's email to send defaulted plans to collections.", { collectionsEmail: ['Required when defaulted plans go to collections'] });
  }
  const minPrice = body.minPriceKobo ?? before.minPriceKobo;
  const maxPrice = body.maxPriceKobo === undefined ? before.maxPriceKobo : body.maxPriceKobo;
  if (maxPrice != null && maxPrice < minPrice) {
    throw badRequest('invalid_input', 'The maximum price must be at least the minimum price.', { maxPriceKobo: ['Must be at least the minimum price'] });
  }
  // Page prices can be edited by shoppers, so they only make sense with an upper limit (see the widget's price protection).
  const priceSource = body.priceSource ?? before.priceSource;
  if (priceSource === 'PAGE_PRICE_WITH_LIMITS' && maxPrice == null) {
    throw badRequest('invalid_input', 'Set a maximum price before allowing prices from your web pages.', { maxPriceKobo: ['Required when prices come from your web pages'] });
  }

  if (body.allowedTenures) body.allowedTenures = [...new Set(body.allowedTenures)].sort((a, b) => a - b);
  if (body.markupBpsByTenure && body.allowedTenures) {
    // Only keep markups for plan lengths that are actually offered
    const allowed = new Set(body.allowedTenures.map(String));
    body.markupBpsByTenure = Object.fromEntries(Object.entries(body.markupBpsByTenure).filter(([k]) => allowed.has(k)));
  }

  const settings = await db.planRules.update({ where: { merchantId: merchant.id }, data: body });
  const updated = await markSetupDone(merchant, 'installments');
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.rules.update', before, after: settings, ip: req.ip });
  res.json({ settings, merchant: publicMerchant(updated) });
});

// ================================================================ AFFILIATES: program

r.get('/affiliates/program', can('read'), async (req, res) => {
  const { merchant } = merchantCtx(req);
  res.json(await db.affiliateProgram.findUnique({ where: { merchantId: merchant.id } }));
});

r.put('/affiliates/program', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  assertEnabled(merchant, 'affiliates');
  const kobo = z.number().int().min(0).max(1_000_000_000); // up to ₦10m
  const body = z
    .object({
      programName: z.string().trim().min(2, 'Give your program a name').max(80),
      commissionType: z.enum(['PERCENT', 'FIXED', 'PER_INSTALLMENT']),
      commissionBps: z.number().int().min(0).max(MAX_TOTAL_BPS).default(0), // up to 50%
      commissionKobo: kobo.default(0),
      approval: z.enum(['MANUAL', 'AUTO']),
      payoutSchedule: z.enum(['WEEKLY', 'MONTHLY']),
      holdDays: z.number().int().min(0).max(90),
      cookieDays: z.number().int().min(1).max(365),
      // direct (only the seller earns) or nested (their upline earns too, real-estate style)
      structure: z.enum(['DIRECT', 'NESTED']).default('DIRECT'),
      levels: z.number().int().min(1).max(MAX_LEVELS).default(1),
      levelBps: z.array(z.number().int().min(0).max(MAX_TOTAL_BPS)).max(MAX_LEVELS - 1).default([]),
      levelKobo: z.array(kobo).max(MAX_LEVELS - 1).default([]),
      attribution: z.enum(['LAST_CLICK', 'FIRST_CLICK']).default('LAST_CLICK'),
      minPayoutKobo: kobo.default(0),
      // withholding tax kept back from each payout line (E2): 0 = off, else 0.5% to 25%
      // (left out = unchanged, so the onboarding wizard never resets it)
      taxBps: z.number().int().min(0).max(MAX_TAX_BPS).optional(),
      terms: z.string().trim().max(5_000).nullish(),
      landingUrl: z.string().trim().url('Enter a full web address, e.g. https://yourshop.com').max(500).nullish(),
      paused: z.boolean().default(false),
    })
    .superRefine((b, ctx) => {
      if (b.commissionType === 'FIXED' && b.commissionKobo <= 0) {
        ctx.addIssue({ code: 'custom', path: ['commissionKobo'], message: 'Enter the amount paid per sale' });
      }
      if (b.commissionType !== 'FIXED' && b.commissionBps <= 0) {
        ctx.addIssue({ code: 'custom', path: ['commissionBps'], message: 'Enter a commission percentage' });
      }
      if (b.commissionType === 'PER_INSTALLMENT' && !merchant.enabledProducts.includes('installments')) {
        ctx.addIssue({ code: 'custom', path: ['commissionType'], message: 'Commission per installment needs PennyVault Installments. Choose % of each sale.' });
      }
      const fixed = b.commissionType === 'FIXED';
      const issues = rateIssues({ ...b, commissionKobo: BigInt(b.commissionKobo), levelKobo: b.levelKobo.map(BigInt) });
      for (const [field, message] of Object.entries(issues)) {
        ctx.addIssue({ code: 'custom', path: [field === 'levelRates' ? (fixed ? 'levelKobo' : 'levelBps') : field], message });
      }
      if (b.taxBps && b.taxBps < MIN_TAX_BPS) {
        ctx.addIssue({ code: 'custom', path: ['taxBps'], message: `Use at least ${MIN_TAX_BPS / 100}%, or turn tax off` });
      }
      if (b.landingUrl && !/^https?:\/\//i.test(b.landingUrl)) {
        ctx.addIssue({ code: 'custom', path: ['landingUrl'], message: 'Enter a web address starting with https://' });
      } else if (b.landingUrl && !onAllowedSite(b.landingUrl, merchant.allowedDomains)) {
        ctx.addIssue({ code: 'custom', path: ['landingUrl'], message: 'Use a page on one of your websites (Settings → Integration).' });
      }
    })
    .parse(req.body);

  const fixed = body.commissionType === 'FIXED';
  const nested = body.structure === 'NESTED';
  const data = {
    ...body,
    // keep only the fields that apply to the chosen type and structure
    commissionBps: fixed ? 0 : body.commissionBps,
    commissionKobo: BigInt(fixed ? body.commissionKobo : 0),
    levels: nested ? body.levels : 1,
    levelBps: nested && !fixed ? body.levelBps : [],
    levelKobo: nested && fixed ? body.levelKobo.map(BigInt) : [],
    minPayoutKobo: BigInt(body.minPayoutKobo),
    terms: body.terms || null,
    landingUrl: body.landingUrl || null,
  };
  const before = await db.affiliateProgram.findUnique({ where: { merchantId: merchant.id } });
  const settings = await db.affiliateProgram.upsert({
    where: { merchantId: merchant.id },
    create: { merchantId: merchant.id, ...data },
    update: data,
  });
  const updated = await markSetupDone(merchant, 'affiliates');
  if ((before?.taxBps ?? 0) !== settings.taxBps) await retaxDrafts(merchant.id, settings.taxBps);
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.affiliates.program.update', before, after: settings, ip: req.ip });
  res.json({ settings, merchant: publicMerchant(updated) });
});

// ================================================================ HARJOTA: workspace + outlets

r.get('/harjota/setup', can('read'), async (req, res) => {
  const { merchant } = merchantCtx(req);
  const [workspace, outlets] = await Promise.all([
    db.harjotaWorkspace.findUnique({ where: { merchantId: merchant.id } }),
    db.harjotaOutlet.findMany({ where: { merchantId: merchant.id, active: true }, orderBy: { createdAt: 'asc' } }),
  ]);
  res.json({ workspace, outlets });
});

r.put('/harjota/setup', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  assertEnabled(merchant, 'harjota');
  const body = z
    .object({
      outlets: z
        .array(
          z.object({
            name: z.string().trim().min(1, 'Name each outlet').max(80),
            kind: z.enum(['SHOP', 'WEBSITE', 'SOCIAL', 'MARKETPLACE', 'PENNYVAULT', 'OTHER']),
          }),
        )
        .min(1, 'Add at least one place you sell')
        .max(30),
      costCategories: z.array(z.string().trim().min(1).max(40)).max(30),
      weekStartsOn: z.number().int().min(0).max(6),
      reportEmail: emailSchema,
    })
    .parse(req.body);

  const costCategories = [...new Set(body.costCategories)];
  const settings = await db.$transaction(async (tx) => {
    const workspace = await tx.harjotaWorkspace.upsert({
      where: { merchantId: merchant.id },
      create: { merchantId: merchant.id, weekStartsOn: body.weekStartsOn, reportEmail: body.reportEmail, costCategories },
      update: { weekStartsOn: body.weekStartsOn, reportEmail: body.reportEmail, costCategories },
    });
    // The outlet list is replaced as a whole. Old outlets are switched off, not deleted,
    // so past reports that mention them still make sense.
    await tx.harjotaOutlet.updateMany({ where: { merchantId: merchant.id, active: true }, data: { active: false } });
    await tx.harjotaOutlet.createMany({ data: body.outlets.map((o) => ({ ...o, merchantId: merchant.id })) });
    const outlets = await tx.harjotaOutlet.findMany({ where: { merchantId: merchant.id, active: true }, orderBy: { createdAt: 'asc' } });
    return { workspace, outlets };
  });
  const updated = await markSetupDone(merchant, 'harjota');
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.harjota.setup.update', after: body, ip: req.ip });
  res.json({ settings, merchant: publicMerchant(updated) });
});
```
