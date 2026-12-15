import { Router } from 'express';
import { z } from 'zod';
import type { Mode } from '@prisma/client';
import { db } from '../../db';
import { redis } from '../../redis';
import { config } from '../../config';
import { can, merchantCtx } from '../../middleware/auth';
import { paystack, type PaystackBank } from '../../lib/paystack';
import { rateLimit } from '../../lib/ratelimit';
import { audit } from '../../lib/audit';
import { emailSchema, isLocalOrigin, normalizeOrigin } from '../../lib/validate';
import { badRequest, forbidden } from '../../lib/errors';
import { issueApiKeys } from '../../services/keys';
import { upsertSubaccount } from '../../services/subaccounts';
import { merchantChecklist, publicMerchant } from '../../services/views';
import { submitForReview } from '../../services/review';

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

// ================================================================ BANK ACCOUNT

r.get('/banks', can('read'), async (_req, res) => {
  const cached = await redis.get('paystack:banks');
  if (cached) {
    res.json(JSON.parse(cached));
    return;
  }
  const banks = (await paystack.listBanks('TEST'))
    .filter((b: PaystackBank) => b.active)
    .map((b) => ({ name: b.name, code: b.code }))
    .sort((a, b) => a.name.localeCompare(b.name));
  await redis.set('paystack:banks', JSON.stringify(banks), 'EX', 24 * 3600);
  res.json(banks);
});

const bankSchema = z.object({
  bankCode: z.string().min(2).max(10),
  accountNumber: z.string().regex(/^\d{10}$/, 'Account numbers are 10 digits'),
});

// Paystack's test mode only resolves a few accounts per day, so use the live key for lookups once you have it.
const lookupMode = (): Mode => (config.PAYSTACK_SECRET_KEY_LIVE ? 'LIVE' : 'TEST');

/** Show the account name before saving, so the merchant can see it's the right account. */
r.post('/bank/resolve', can('bank'), async (req, res) => {
  const { merchant } = merchantCtx(req);
  const body = bankSchema.parse(req.body);
  await rateLimit(`bank-resolve:${merchant.id}`, 20, 3600);
  const account = await paystack.resolveAccount(lookupMode(), body.accountNumber, body.bankCode);
  res.json({ accountName: account.account_name, accountNumber: account.account_number });
});

/** Save the payout account and create the Paystack subaccount (step 3 of onboarding). */
r.post('/bank', can('bank'), async (req, res) => {
  const { merchant, user } = merchantCtx(req);
  const body = bankSchema.extend({ bankName: z.string().max(100).optional() }).parse(req.body);
  await rateLimit(`bank-save:${merchant.id}`, 10, 3600);

  const account = await paystack.resolveAccount(lookupMode(), body.accountNumber, body.bankCode);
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
