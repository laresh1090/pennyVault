# backend/src/routes/public/widget.ts

Copy this file to `project/backend/src/routes/public/widget.ts`. 378 lines. Generated from the real code: do not edit here.

```ts
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { db } from '../../db';
import { config } from '../../config';
import { AppError, notFound } from '../../lib/errors';
import { rateLimit } from '../../lib/ratelimit';
import { onAllowedSite } from '../../lib/safe-fetch';
import { frameAncestors } from '../../lib/validate';
import { QuoteError, quoteAll, type Quote } from '../../services/quote';
import { rulesForItem } from '../../services/plan-options';
import { buildAgreement } from '../../services/agreement';
import { installmentsOf, loadScriptKey, resolveItem, storeUnavailable, type ScriptKey, type WidgetKey } from '../../services/widget-resolve';
import { recordClick, recordSale, trackingOn } from '../../services/referrals';
import { emailSchema, minorUnits } from '../../lib/validate';

/**
 * What the script tag (pv.js) on a merchant's website talks to. Public: identified by the
 * merchant's PUBLIC key, and only answered for pages on the merchant's allowed websites.
 *
 *   GET  /v1/widget/config?key=pk_...          store name, plan lengths, limits
 *   POST /v1/widget/resolve?key=pk_...         { product?, pageUrl, hint? } → item + plans, or why not
 *   POST /v1/widget/session/:id?key=pk_...     { pageUrl } → a session the store's server made (data-session)
 *   POST /v1/widget/click?key=pk_...           { code, visitorId, pageUrl } → an affiliate click (Affiliates)
 *   POST /v1/widget/sale?key=pk_...            PennyVault.track('sale'): a sale that waits for review
 *   POST /v1/checkout/sessions?key=pk_...      same body → a 30-minute checkout session
 *   GET  /v1/checkout/sessions/:id?tenure=     what the checkout page shows (item, plans, agreement)
 *
 * The key goes in the query string so the browser's CORS preflight (which has no body) can be
 * checked against the right merchant. A store with Affiliates only has a key too: the installment
 * calls then answer "not set up", and the referral calls work.
 */
export const widgetRouter = Router();
export const checkoutRouter = Router();

const SESSION_MINUTES = 30;

declare module 'express-serve-static-core' {
  interface Locals {
    script?: ScriptKey;
  }
}

/** Find the merchant from ?key=, and only let their own websites call us (CORS + Origin check). */
export const widgetAccess: RequestHandler = async (req, res, next) => {
  const key = typeof req.query.key === 'string' ? req.query.key : '';
  const w = key ? await loadScriptKey(key) : null;
  if (!w) throw new AppError(401, 'invalid_key', 'This PennyVault key is not valid.');

  const origin = req.get('origin');
  if (!origin || !onAllowedSite(origin, w.merchant.allowedDomains)) {
    // No CORS headers: the browser hides the answer from the page, and we say why for developers.
    throw new AppError(403, 'origin_not_allowed', 'Add this website to your allowed websites in PennyVault (Settings → Integration).');
  }
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
    res.status(204).end();
    return;
  }
  res.locals.script = w;
  next();
};

const script = (res: { locals: { script?: ScriptKey } }): ScriptKey => res.locals.script!;
/** The Installments side of the key, or null when the store hasn't set Installments up. */
const widget = (res: { locals: { script?: ScriptKey } }): WidgetKey | null => installmentsOf(script(res));
const NOT_SET_UP = { available: false, reason: 'not_enabled', message: "This store hasn't finished setting up installments." } as const;

const priceHint = z
  .union([z.string().trim().regex(/^\d{1,15}$/), z.number().int().positive().max(Number.MAX_SAFE_INTEGER)])
  .transform((v) => BigInt(v));

const resolveBody = z.object({
  product: z.string().trim().min(1).max(64).optional(),
  pageUrl: z.string().trim().url().max(1000),
  hint: z
    .object({
      name: z.string().trim().max(160).optional(),
      priceKobo: priceHint.optional(),
      sku: z.string().trim().max(64).optional(),
      imageUrl: z.string().trim().max(500).optional(),
    })
    .optional(),
  merchantRef: z.string().trim().max(100).optional(),
});

/** Just the numbers a button or plan picker needs. */
export function publicQuote(q: Quote) {
  return {
    tenure: q.tenure,
    markupBps: q.markupBps,
    firstChargeKobo: q.firstChargeKobo,
    monthlyChargeKobo: q.monthlyChargeKobo,
    customerTotalKobo: q.customerTotalKobo,
    convenienceFeeKobo: q.convenienceFeeKobo,
    schedule: q.schedule.map((l) => ({ sequence: l.sequence, dueDate: l.dueDate, chargeKobo: l.chargeKobo })),
  };
}

function cheapest(quotes: Quote[]) {
  const best = quotes.reduce((a, b) => (b.monthlyChargeKobo < a.monthlyChargeKobo ? b : a));
  return { tenure: best.tenure, monthlyChargeKobo: best.monthlyChargeKobo };
}

widgetRouter.use(widgetAccess);

widgetRouter.get('/config', async (_req, res) => {
  const s = script(res);
  const w = widget(res);
  const blocked = w ? storeUnavailable(w) : 'not_enabled';
  const program = await db.affiliateProgram.findUnique({ where: { merchantId: s.merchant.id } });
  res.json({
    store: { name: s.merchant.businessName, slug: s.merchant.slug, logoUrl: s.merchant.logoUrl },
    mode: s.mode.toLowerCase(),
    currency: s.merchant.currency,
    // Installments: the buttons
    available: !blocked,
    reason: blocked,
    tenures: w?.rules.allowedTenures ?? [],
    minPriceKobo: w?.rules.minPriceKobo ?? null,
    maxPriceKobo: w?.rules.maxPriceKobo ?? null,
    // a store without Installments never gets a button placed for it
    discovery: w && s.merchant.enabledProducts.includes('installments') ? w.rules.discovery.toLowerCase() : 'off',
    checkoutOrigin: new URL(config.CHECKOUT_URL).origin,
    // Affiliates: referral tracking (?ref=<code>), null when the store doesn't run a program
    affiliates: trackingOn(s.merchant, program, s.mode)
      ? { cookieDays: program.cookieDays, attribution: program.attribution === 'FIRST_CLICK' ? 'first' : 'last' }
      : null,
  });
});

widgetRouter.post('/resolve', async (req, res) => {
  const w = widget(res);
  if (!w) {
    res.json(NOT_SET_UP);
    return;
  }
  await rateLimit(`widget:${w.key.id}:${req.ip}`, 120, 60);
  const body = resolveBody.parse(req.body);
  const r = await resolveItem(w, body);
  if (!r.ok) {
    res.json({ available: false, reason: r.reason, message: r.message });
    return;
  }
  res.json({
    available: true,
    item: { name: r.item.name, variantName: r.item.variantName, imageUrl: r.item.imageUrl, priceKobo: r.item.priceKobo, currency: r.item.currency, source: r.item.source },
    from: cheapest(r.quotes),
    plans: r.quotes.map(publicQuote),
  });
});

/**
 * A button for a checkout the store's server already made (POST /v1/sessions, then
 * <div data-pennyvault data-session="<id>">). The price is the server's: nothing from the page is
 * used. Works for "server sessions only" stores, which is what they are for.
 */
widgetRouter.post('/session/:id', async (req, res) => {
  const w = widget(res);
  if (!w) {
    res.json(NOT_SET_UP);
    return;
  }
  await rateLimit(`widget:${w.key.id}:${req.ip}`, 120, 60);
  const { pageUrl } = z.object({ pageUrl: z.string().trim().url().max(1000) }).parse(req.body);
  const blocked = storeUnavailable(w);
  if (blocked && blocked !== 'server_sessions_only') {
    res.json({ available: false, reason: blocked, message: "This store's installments are not available right now." });
    return;
  }
  const s = await db.checkoutSession.findFirst({ where: { id: req.params.id, merchantId: w.merchant.id, mode: w.mode, source: 'server' }, include: { product: true } });
  if (!s) {
    res.json({ available: false, reason: 'unknown_session', message: "This checkout isn't valid. Refresh the page." });
    return;
  }
  if (!(s.status === 'OPEN' || s.status === 'VERIFIED') || s.expiresAt < new Date()) {
    res.json({ available: false, reason: 'session_closed', message: 'This checkout has expired or is already paid. Refresh the page.' });
    return;
  }
  let quotes: Quote[];
  try {
    quotes = quoteAll({ rules: rulesForItem(w.rules, s.product?.planOptions ?? null), fees: { pvFeeBps: w.merchant.pvFeeBps, pvFeeCapKobo: w.merchant.pvFeeCapKobo }, currency: s.currency }, s.priceKobo);
  } catch (e) {
    if (!(e instanceof QuoteError)) throw e;
    quotes = [];
  }
  if (!quotes.length) {
    res.json({ available: false, reason: 'no_plans', message: 'No installment plan fits this price.' });
    return;
  }
  // The page the button is on: where the checkout overlay sends its messages.
  if (!s.pageUrl && onAllowedSite(pageUrl, w.merchant.allowedDomains)) {
    await db.checkoutSession.update({ where: { id: s.id }, data: { pageUrl } });
  }
  res.json({
    available: true,
    item: { name: s.itemName, variantName: null, imageUrl: s.itemImageUrl, priceKobo: s.priceKobo, currency: s.currency, source: 'server' },
    from: cheapest(quotes),
    plans: quotes.map(publicQuote),
    checkoutUrl: `${config.CHECKOUT_URL}/checkout/${s.id}`,
  });
});

// ---------------------------------------------------------------- affiliates: clicks and sales

const clickBody = z.object({
  code: z.string().trim().min(1).max(40),
  /** a random id the script keeps on the visitor's device */
  visitorId: z.string().trim().regex(/^[A-Za-z0-9_-]{8,64}$/),
  pageUrl: z.string().trim().url().max(1000),
});

/** A visitor arrived with ?ref=<code>. Answers the code and a click id to keep for the cookie window. */
widgetRouter.post('/click', async (req, res) => {
  const s = script(res);
  await rateLimit(`aff-click:${req.ip}`, 60, 60);
  const body = clickBody.parse(req.body);
  const program = await db.affiliateProgram.findUnique({ where: { merchantId: s.merchant.id } });
  if (!trackingOn(s.merchant, program, s.mode)) {
    res.json({ ok: false, reason: 'not_enabled' });
    return;
  }
  const click = await recordClick(s.merchant, s.mode, { code: body.code, visitorId: body.visitorId, landingUrl: body.pageUrl, ip: req.ip });
  if (!click) {
    res.json({ ok: false, reason: 'unknown_code' });
    return;
  }
  res.json({ ok: true, code: click.code, clickId: click.clickId, cookieDays: program.cookieDays });
});

const saleBody = z
  .object({
    orderRef: z.string().trim().min(1).max(100),
    amountKobo: minorUnits.refine((v) => v > 0n, 'Must be more than 0'),
    currency: z.string().trim().length(3).optional(),
    email: emailSchema.optional(),
    coupon: z.string().trim().min(1).max(40).optional(),
    ref: z.object({ code: z.string().trim().min(1).max(40).optional(), clickId: z.string().trim().min(1).max(40).optional() }).optional(),
  })
  .refine((b) => b.coupon || b.ref?.code || b.ref?.clickId, { message: 'Send the referral or a coupon', path: ['ref'] });

/**
 * PennyVault.track('sale', ...) on the store's thank-you page. Anyone can call this from a browser,
 * so the sale waits for the store to approve it on the dashboard (or the store reports it from its
 * server instead: POST /v1/referrals).
 */
widgetRouter.post('/sale', async (req, res) => {
  const s = script(res);
  await rateLimit(`aff-sale:${req.ip}`, 20, 60 * 60);
  const b = saleBody.parse(req.body);
  const r = await recordSale(s.merchant, s.mode, 'BROWSER', {
    orderRef: b.orderRef,
    amountKobo: b.amountKobo,
    currency: b.currency,
    customerEmail: b.email,
    coupon: b.coupon,
    ref: b.ref?.code,
    clickId: b.ref?.clickId,
  });
  res.status(201).json({ ok: true, status: r.status });
});

// ---------------------------------------------------------------- checkout sessions

checkoutRouter.options('/sessions', widgetAccess);

checkoutRouter.post('/sessions', widgetAccess, async (req, res) => {
  const w = widget(res);
  if (!w) throw new AppError(422, NOT_SET_UP.reason, NOT_SET_UP.message);
  await rateLimit(`checkout:${req.ip}`, 20, 60);
  const body = resolveBody.parse(req.body);
  // Price again on our side: the browser's numbers are never used except a page price the store allowed.
  const r = await resolveItem(w, body);
  if (!r.ok) throw new AppError(422, r.reason, r.message);
  const session = await db.checkoutSession.create({
    data: {
      merchantId: w.merchant.id,
      mode: w.mode,
      source: r.item.source,
      productId: r.item.productId,
      itemName: r.item.variantName ? `${r.item.name} (${r.item.variantName})` : r.item.name,
      itemImageUrl: r.item.imageUrl,
      priceKobo: r.item.priceKobo,
      currency: r.item.currency,
      priceFromPage: r.item.priceFromPage,
      pageUrl: body.pageUrl,
      merchantRef: body.merchantRef ?? null,
      expiresAt: new Date(Date.now() + SESSION_MINUTES * 60_000),
    },
  });
  res.status(201).json({ sessionId: session.id, checkoutUrl: `${config.CHECKOUT_URL}/checkout/${session.id}`, expiresAt: session.expiresAt });
});

/**
 * Which websites may frame this checkout. The checkout site's proxy asks before serving the page
 * and sends `Content-Security-Policy: frame-ancestors` with the answer, so another site can't put
 * a store's checkout inside its own page.
 */
checkoutRouter.get('/sessions/:id/frame', async (req, res) => {
  const s = await db.checkoutSession.findUnique({ where: { id: req.params.id }, select: { mode: true, pageUrl: true, merchant: { select: { allowedDomains: true } } } });
  if (!s) throw notFound('Checkout');
  res.set('Cache-Control', 'private, max-age=60');
  res.json({ frameAncestors: frameAncestors(s.merchant.allowedDomains, s.pageUrl, s.mode) });
});

function prefillView(v: unknown): { firstName?: string; lastName?: string; email?: string; phone?: string } | null {
  if (!v || typeof v !== 'object') return null;
  const p = v as Record<string, unknown>;
  const str = (x: unknown) => (typeof x === 'string' && x ? x : undefined);
  const phone = str(p.phone);
  return { firstName: str(p.firstName), lastName: str(p.lastName), email: str(p.email), phone: phone ? `+${phone}` : undefined };
}

/** What the checkout page shows. The session id is the only thing needed (M4 adds the buyer's OTP). */
checkoutRouter.get('/sessions/:id', async (req, res) => {
  await rateLimit(`checkout-view:${req.ip}`, 120, 60);
  const s = await db.checkoutSession.findUnique({
    where: { id: req.params.id },
    include: { merchant: { include: { rules: true } }, product: true },
  });
  if (!s || !s.merchant.rules) throw notFound('Checkout');
  const expired = s.status === 'EXPIRED' || ((s.status === 'OPEN' || s.status === 'VERIFIED') && s.expiresAt < new Date());
  const rules = rulesForItem(s.merchant.rules, s.product?.planOptions ?? null);
  const quotes = expired ? [] : quoteAll({ rules, fees: { pvFeeBps: s.merchant.pvFeeBps, pvFeeCapKobo: s.merchant.pvFeeCapKobo }, currency: s.currency }, s.priceKobo);
  const tenure = z.coerce.number().int().optional().parse(req.query.tenure);
  // An explicit ?tenure wins; otherwise the plan the buyer already picked, then the shortest.
  const chosen = quotes.find((q) => q.tenure === (tenure ?? s.tenure)) ?? quotes[0];
  const agreement = chosen
    ? buildAgreement({
        store: { businessName: s.merchant.businessName, supportEmail: s.merchant.supportEmail, email: s.merchant.email },
        rules: s.merchant.rules,
        itemName: s.itemName,
        quote: chosen,
      })
    : null;
  res.json({
    session: {
      id: s.id,
      status: expired ? 'EXPIRED' : s.status,
      mode: s.mode.toLowerCase(),
      itemName: s.itemName,
      itemImageUrl: s.itemImageUrl,
      priceKobo: s.priceKobo,
      currency: s.currency,
      priceFromPage: s.priceFromPage,
      expiresAt: s.expiresAt,
      // where "Back to the store" goes (the store's server may give an app link), and the page
      // that framed the checkout (where the overlay's messages go)
      returnUrl: s.returnUrl ?? s.pageUrl,
      pageUrl: s.pageUrl,
      // the buyer's details the store's server sent: the form starts filled in, only while it is open
      prefill: !expired && (s.status === 'OPEN' || s.status === 'VERIFIED') ? prefillView(s.prefill) : null,
    },
    store: {
      name: s.merchant.businessName,
      logoUrl: s.merchant.logoUrl,
      releasePolicy: s.merchant.rules.releasePolicy,
      contact: s.merchant.supportEmail ?? s.merchant.email,
    },
    // The same rules the agreement is written from, for the checkout's "key points".
    terms: {
      lateFeeKobo: s.merchant.rules.lateFeeKobo,
      graceDays: s.merchant.rules.graceDays,
      earlyPayoffDiscountBps: s.merchant.rules.earlyPayoffDiscountBps,
      reminderDaysBefore: s.merchant.rules.reminderDaysBefore,
      retryDays: s.merchant.rules.retryDays,
      hasStoreTerms: Boolean(s.merchant.rules.termsText?.trim()),
    },
    plans: quotes.map(publicQuote),
    tenure: chosen?.tenure ?? null,
    agreement: agreement && { version: agreement.version, title: agreement.title, sections: agreement.sections, consent: agreement.consent, hash: agreement.hash },
  });
});
```
