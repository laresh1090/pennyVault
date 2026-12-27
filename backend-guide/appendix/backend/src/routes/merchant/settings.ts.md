# backend/src/routes/merchant/settings.ts

Copy this file to `project/backend/src/routes/merchant/settings.ts`. 291 lines. Generated from the real code: do not edit here.

```ts
import { Router } from 'express';
import { z } from 'zod';
import type { Mode } from '@prisma/client';
import { db } from '../../db';
import { can, merchantCtx } from '../../middleware/auth';
import { availableCurrencies, isPaystackCurrency, paystack } from '../../lib/paystack';
import { bankList, bankSchema, canResolve, lookupTarget } from '../../lib/banks';
import { rateLimit } from '../../lib/ratelimit';
import { audit } from '../../lib/audit';
import { CURRENCIES, emailSchema, isLocalOrigin, normalizeOrigin } from '../../lib/validate';
import { badRequest, conflict, forbidden } from '../../lib/errors';
import { issueApiKeys } from '../../services/keys';
import { upsertSubaccount } from '../../services/subaccounts';
import { merchantChecklist, needsPayoutAccount, publicMerchant } from '../../services/views';
import { submitForReview } from '../../services/review';
import { connectPaystack, disconnectPaystack, paystackLinks } from '../../services/affiliate-payouts';
import { billingView, confirmCheckout, removeCard, startCheckout } from '../../services/billing';

// Product setup (rules, affiliate program, Harjota) is in ./products.ts and the catalog in
// ./catalog.ts. Webhooks, team and review are added when those dashboard pages are built.
export const merchantSettingsRouter = Router();
const r = merchantSettingsRouter;

// ================================================================ PROFILE

r.get('/profile', can('read'), (req, res) => {
  res.json(publicMerchant(merchantCtx(req).merchant));
});

r.put('/profile', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const body = z
    .object({
      businessName: z.string().trim().min(2).max(120),
      industry: z.string().trim().max(60).nullable(),
      phone: z.string().trim().max(30).nullable(),
      rcNumber: z.string().trim().min(2, 'Enter your RC or BN number').max(30).nullable(),
      logoUrl: z.string().url().max(500).nullable(),
      supportEmail: emailSchema.nullable(),
    })
    .partial()
    .parse(req.body);

  const updated = await db.merchant.update({ where: { id: merchant.id }, data: body });
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.profile.update', before: publicMerchant(merchant), after: body, ip: req.ip });
  res.json(publicMerchant(updated));
});

// ================================================================ CURRENCY

/**
 * Currencies the store can sell in with installments: what Paystack takes and this server has an
 * account for (lib/paystack.ts). Harjota-only stores can keep any currency.
 */
r.get('/currencies', can('read'), (req, res) => {
  const { merchant } = merchantCtx(req);
  res.json({ current: merchant.currency, installments: availableCurrencies('TEST'), live: availableCurrencies('LIVE'), currentSupported: availableCurrencies('TEST').includes(merchant.currency) });
});

/**
 * Change the store's currency. Amounts are never converted, so this is only allowed while nothing
 * is running in the old currency: no open plans, no unfinished payments, not live yet. The payout
 * account belongs to the old currency's country, so it is cleared (add it again), and catalog
 * items keep their old currency (they stop being offered until their price is entered again).
 */
r.put('/currency', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const { currency } = z.object({ currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Choose a currency') }).parse(req.body);
  if (currency === merchant.currency) {
    res.json(publicMerchant(merchant));
    return;
  }
  const movesMoney = needsPayoutAccount(merchant);
  if (movesMoney && !availableCurrencies('TEST').includes(currency)) {
    throw badRequest('currency_not_supported', `Card payments in ${currency} aren't available yet. You can choose: ${availableCurrencies('TEST').join(', ')}.`);
  }
  if (!movesMoney && !(CURRENCIES as readonly string[]).includes(currency)) throw badRequest('invalid_input', 'Choose a currency');
  if (merchant.liveEnabled) throw conflict('live_enabled', 'Your business is live. Contact PennyVault support to change its currency.');
  const [open, pending] = await Promise.all([
    db.plan.count({ where: { merchantId: merchant.id, status: { in: ['ACTIVE', 'OVERDUE', 'DEFAULTED'] } } }),
    db.transaction.count({ where: { merchantId: merchant.id, status: 'PENDING' } }),
  ]);
  if (open || pending) throw conflict('plans_running', `You have ${open} plan(s) still running${pending ? ' or payments in progress' : ''} in ${merchant.currency}. Finish or cancel them first.`);

  const updated = await db.$transaction(async (tx) => {
    // keep each catalog price in the currency it was entered in
    await tx.product.updateMany({ where: { merchantId: merchant.id, currency: null }, data: { currency: merchant.currency } });
    return tx.merchant.update({
      where: { id: merchant.id },
      data: {
        currency,
        settlementBankCode: null,
        settlementBankName: null,
        settlementAccountNo: null,
        settlementAccountName: null,
        paystackSubaccountTest: null,
        paystackSubaccountLive: null,
      },
    });
  });
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.currency.update', before: { currency: merchant.currency }, after: { currency }, ip: req.ip });
  res.json(publicMerchant(updated));
});

// ================================================================ BANK ACCOUNT

/** Banks in the country of the store's currency (Paystack's list, cached for a day). */
r.get('/banks', can('read'), async (req, res) => {
  res.json(await bankList(merchantCtx(req).merchant.currency));
});

/** Show the account name before saving, so the merchant can see it's the right account. */
r.post('/bank/resolve', can('bank'), async (req, res) => {
  const { merchant } = merchantCtx(req);
  const body = bankSchema(merchant.currency).parse(req.body);
  await rateLimit(`bank-resolve:${merchant.id}`, 20, 3600);
  if (!canResolve(merchant.currency)) {
    res.json({ accountName: null, accountNumber: body.accountNumber, typeName: true });
    return;
  }
  const account = await paystack.resolveAccount(lookupTarget(merchant.currency), body.accountNumber, body.bankCode);
  res.json({ accountName: account.account_name, accountNumber: account.account_number });
});

/** Save the payout account and create the Paystack subaccount (step 3 of onboarding). */
r.post('/bank', can('bank'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const body = bankSchema(merchant.currency).extend({ bankName: z.string().max(100).optional() }).parse(req.body);
  await rateLimit(`bank-save:${merchant.id}`, 10, 3600);
  if (!isPaystackCurrency(merchant.currency)) {
    throw badRequest('currency_not_supported', `Card payments in ${merchant.currency} aren't available. Change your currency in Settings first.`);
  }

  let account: { account_name: string };
  if (canResolve(merchant.currency)) account = await paystack.resolveAccount(lookupTarget(merchant.currency), body.accountNumber, body.bankCode);
  else if (body.accountName) account = { account_name: body.accountName };
  else throw badRequest('invalid_input', 'Enter the account name exactly as your bank shows it.', { accountName: 'Enter the account name' });
  let updated = await db.merchant.update({
    where: { id: merchant.id },
    data: {
      settlementBankCode: body.bankCode,
      settlementBankName: body.bankName ?? null,
      settlementAccountNo: body.accountNumber,
      settlementAccountName: account.account_name,
    },
  });

  await upsertSubaccount(updated, 'TEST');
  if (updated.liveEnabled) await upsertSubaccount(updated, 'LIVE');
  updated = await db.merchant.findUniqueOrThrow({ where: { id: merchant.id } });

  await audit({
    actorType: 'MERCHANT_USER',
    actorId: user.id,
    merchantId: merchant.id,
    action: 'merchant.bank.update',
    before: { accountLast4: merchant.settlementAccountNo?.slice(-4) ?? null, bankCode: merchant.settlementBankCode },
    after: { accountLast4: body.accountNumber.slice(-4), bankCode: body.bankCode },
    ip: req.ip,
  });
  res.json(publicMerchant(updated));
});

// ================================================================ PAYSTACK FOR AFFILIATE PAYOUTS

/*
 * The store's OWN Paystack secret key, only for paying its affiliates from its own balance
 * (services/affiliate-payouts.ts). Checked with Paystack, stored encrypted, never shown again.
 *   GET    /v1/merchant/payout-paystack           { TEST: {last4, checkedAt} | null, LIVE: ... }
 *   PUT    /v1/merchant/payout-paystack  {mode, secretKey}
 *   DELETE /v1/merchant/payout-paystack?mode=test|live
 */
const modeParam = z.enum(['test', 'live', 'TEST', 'LIVE']).transform((v) => v.toUpperCase() as Mode);

r.get('/payout-paystack', can('read'), async (req, res) => {
  res.json(await paystackLinks(merchantCtx(req).merchant.id));
});

r.put('/payout-paystack', can('bank'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const body = z.object({ mode: modeParam, secretKey: z.string().trim().min(10).max(200) }).parse(req.body);
  await rateLimit(`payout-paystack:${merchant.id}`, 10, 3600);
  res.json(await connectPaystack(merchant, body.mode, body.secretKey, user.id, req.ip));
});

r.delete('/payout-paystack', can('bank'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const { mode } = z.object({ mode: modeParam }).parse(req.query);
  await disconnectPaystack(merchant, mode, user.id, req.ip);
  res.json(await paystackLinks(merchant.id));
});

// ================================================================ BILLING (PennyVault's subscription for Affiliates)

/*
 *   GET    /v1/merchant/billing             price, trial / paid-up / past-due state, card, receipts
 *   POST   /v1/merchant/billing/checkout    { what: "pay" | "card" } → { url } (Paystack's page)
 *   POST   /v1/merchant/billing/confirm     { reference }  back from Paystack's page
 *   DELETE /v1/merchant/billing/card        forget the saved card
 * Nothing is billed while staff keep Affiliates free (services/billing.ts).
 */
r.get('/billing', can('read'), async (req, res) => {
  res.json(await billingView(merchantCtx(req).merchant));
});

r.post('/billing/checkout', can('finance'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const { what } = z.object({ what: z.enum(['pay', 'card']) }).parse(req.body);
  await rateLimit(`billing-checkout:${merchant.id}`, 20, 3600);
  res.json(await startCheckout(merchant, what, user.id, req.ip));
});

r.post('/billing/confirm', can('read'), async (req, res) => {
  const { merchant } = merchantCtx(req);
  const { reference } = z.object({ reference: z.string().trim().regex(/^pvsub_[a-z0-9_]{6,60}$/, 'Not a billing reference') }).parse(req.body);
  await rateLimit(`billing-confirm:${merchant.id}`, 60, 3600);
  const result = await confirmCheckout(merchant, reference);
  res.json({ ...result, billing: await billingView(merchant) });
});

r.delete('/billing/card', can('finance'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  await removeCard(merchant, user.id, req.ip);
  res.json(await billingView(merchant));
});

// ================================================================ API KEYS

r.get('/keys', can('read'), async (req, res) => {
  const { merchant } = merchantCtx(req);
  const keys = await db.apiKey.findMany({ where: { merchantId: merchant.id, revokedAt: null } });
  res.json(
    keys.map((k) => ({
      mode: k.mode.toLowerCase(),
      publicKey: k.publicKey,
      secretKeyHint: `sk_${k.mode.toLowerCase()}_••••${k.secretLast4}`,
      createdAt: k.createdAt,
    })),
  );
});

/**
 * Roll the key pair for a mode. The new secret key is shown ONCE; the old pair stops working
 * straight away, so the merchant must update their website (public key) and server (secret key).
 */
r.post('/keys/roll', can('developer'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const { mode } = z.object({ mode: z.enum(['test', 'live']) }).parse(req.body);
  const m: Mode = mode === 'live' ? 'LIVE' : 'TEST';
  if (m === 'LIVE' && !merchant.liveEnabled) throw forbidden('Live mode is not enabled for this business yet.');
  const keys = await issueApiKeys(merchant.id, m);
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.keys.roll', after: { mode: m, publicKey: keys.publicKey }, ip: req.ip });
  res.json({ mode, publicKey: keys.publicKey, secretKey: keys.secretKey });
});

// ================================================================ ALLOWED DOMAINS

const MAX_DOMAINS = 10;

/** Websites allowed to show the installments button (checked against the browser's Origin header). */
r.get('/domains', can('read'), (req, res) => {
  res.json({ domains: merchantCtx(req).merchant.allowedDomains });
});

r.put('/domains', can('developer'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const { domains } = z.object({ domains: z.array(z.string().max(300)).max(MAX_DOMAINS, `Add at most ${MAX_DOMAINS} websites`) }).parse(req.body);

  const normalized: string[] = [];
  const invalid: Record<string, string> = {};
  domains.forEach((d, i) => {
    const origin = normalizeOrigin(d);
    if (!origin) invalid[String(i)] = /^http:\/\//i.test(d.trim()) ? 'Use https:// (plain http only works for localhost)' : 'Enter a website like shop.com';
    else if (!normalized.includes(origin)) normalized.push(origin);
  });
  if (Object.keys(invalid).length) throw badRequest('invalid_domains', 'Some websites are not valid.', invalid);

  const updated = await db.merchant.update({ where: { id: merchant.id }, data: { allowedDomains: normalized } });
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id, action: 'merchant.domains.update', before: merchant.allowedDomains, after: normalized, ip: req.ip });
  res.json({ domains: normalized, localOnly: normalized.filter(isLocalOrigin), merchant: publicMerchant(updated) });
});

// ================================================================ GOING LIVE

/** Ask PennyVault to review the business for live mode (the Get started list must be finished). */
r.post('/review/submit', can('settings'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const updated = await submitForReview(merchant, user, req.ip);
  res.json({ merchant: publicMerchant(updated), checklist: await merchantChecklist(updated) });
});
```
