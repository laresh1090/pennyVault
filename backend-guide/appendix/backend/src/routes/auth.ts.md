# backend/src/routes/auth.ts

Copy this file to `project/backend/src/routes/auth.ts`. 297 lines. Generated from the real code: do not edit here.

```ts
import { Router } from 'express';
import argon2 from 'argon2';
import { authenticator } from 'otplib';
import { z } from 'zod';
import type { Merchant, MerchantUser } from '@prisma/client';
import { db, isUniqueError } from '../db';
import { redis } from '../redis';
import { config } from '../config';
import { requireMerchant, merchantCtx } from '../middleware/auth';
import { createSession, destroySession, destroyAllSessionsFor, getSession } from '../lib/sessions';
import { rateLimit, resetRateLimit } from '../lib/ratelimit';
import { createLinkToken, readLinkToken } from '../lib/tokens';
import { encrypt, randomString } from '../lib/crypto';
import { AppError, badRequest, conflict, forbidden, unauthorized } from '../lib/errors';
import { COUNTRY_CURRENCY, CURRENCIES, PRODUCTS, emailSchema, nameSchema, passwordSchema } from '../lib/validate';
import { audit } from '../lib/audit';
import { totpValid } from '../lib/totp';
import { flag } from '../lib/flags';
import { isPaystackCurrency, PAYSTACK_CURRENCIES } from '../lib/paystack';
import { issueApiKeys } from '../services/keys';
import { notify } from '../services/notifications';
import { merchantChecklist, publicMerchant, publicUser } from '../services/views';
import { defaultFeeBps } from '../services/platform-settings';

export const authRouter = Router();

// Verifying against a throwaway hash when the email doesn't exist keeps login timing
// the same either way, so response time doesn't reveal which emails have accounts.
const dummyHash = argon2.hash(randomString(32));

// ---------------------------------------------------------------- helpers

async function uniqueSlug(name: string): Promise<string> {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'merchant';
  for (let i = 0; i < 5; i++) {
    const slug = i === 0 ? base : `${base}-${randomString(4).toLowerCase()}`;
    if (!(await db.merchant.findUnique({ where: { slug } }))) return slug;
  }
  return `${base}-${randomString(10).toLowerCase()}`;
}

async function sendVerificationEmail(user: MerchantUser & { merchant: Merchant }) {
  const token = await createLinkToken('verify_email', { userId: user.id }, 3 * 24 * 3600);
  await notify({
    mode: 'LIVE',
    channel: 'EMAIL',
    to: user.email,
    template: 'merchant_verify_email',
    data: {
      name: user.name,
      email: user.email,
      businessName: user.merchant.businessName,
      link: `${config.MERCHANT_APP_URL}/verify-email?token=${token}`,
    },
    dedupeKey: `verify-email:${user.id}:${token.slice(0, 12)}`,
  });
}

// ---------------------------------------------------------------- signup
// Called by step 2 of the onboarding wizard ("Tell us about your business").

const signupSchema = z
  .object({
    businessName: z.string().trim().min(2, 'Enter your business name').max(120),
    name: nameSchema,
    email: emailSchema,
    password: passwordSchema,
    phone: z.string().trim().max(30).optional().nullable(),
    industry: z.string().trim().min(1, 'Choose an industry').max(60),
    country: z
      .string()
      .trim()
      .toUpperCase()
      .refine((c) => c in COUNTRY_CURRENCY, 'Choose your country')
      .default('NG'),
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .refine((c) => (CURRENCIES as readonly string[]).includes(c), 'Choose your currency')
      .optional(),
    products: z.array(z.enum(PRODUCTS)).min(1, 'Choose at least one product').max(PRODUCTS.length),
  })
  .transform((b) => ({
    ...b,
    phone: b.phone || null,
    // The merchant may pick any currency; without one we use the country's own.
    currency: b.currency ?? COUNTRY_CURRENCY[b.country],
    products: [...new Set(b.products)],
  }))
  // Money moves through Paystack for installments and affiliate payouts: only its currencies work.
  .superRefine((b, ctx) => {
    if (b.products.some((p) => p !== 'harjota') && !isPaystackCurrency(b.currency)) {
      ctx.addIssue({ code: 'custom', path: ['currency'], message: `Installments and affiliates work in ${PAYSTACK_CURRENCIES.join(', ')}. Choose one of these.` });
    }
  });

authRouter.post('/signup', async (req, res) => {
  const body = signupSchema.parse(req.body);

  await rateLimit(`signup:${req.ip}`, 5, 3600);
  if (!(await flag('signups_enabled', true))) throw forbidden('New sign-ups are paused. Please try again later.');
  if (await db.merchantUser.findUnique({ where: { email: body.email } })) {
    throw conflict('email_taken', 'An account with this email already exists. Try signing in.');
  }

  const passwordHash = await argon2.hash(body.password);
  const slug = await uniqueSlug(body.businessName);
  const pvFeeBps = await defaultFeeBps();

  const user = await db.$transaction(async (tx) => {
    // the email is checked above, but two sign-ups can arrive at the same moment
    const merchant = await tx.merchant.create({
      data: {
        businessName: body.businessName,
        slug,
        email: body.email,
        phone: body.phone,
        industry: body.industry,
        country: body.country,
        currency: body.currency,
        enabledProducts: body.products,
        pvFeeBps,
        rules: { create: {} }, // default plan rules (3-6 months, 0% markup)
      },
    });
    await issueApiKeys(merchant.id, 'TEST', tx);
    return tx.merchantUser.create({
      data: { merchantId: merchant.id, email: body.email, name: body.name, role: 'OWNER', passwordHash },
      include: { merchant: true },
    });
  }).catch((e: unknown) => {
    if (isUniqueError(e)) throw conflict('email_taken', 'An account with this email already exists. Try signing in.');
    throw e;
  });

  await sendVerificationEmail(user);
  await createSession({ kind: 'merchant', userId: user.id }, res);
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: user.merchantId, action: 'merchant.signup', ip: req.ip });

  res.status(201).json({ user: publicUser(user), merchant: publicMerchant(user.merchant) });
});

// ---------------------------------------------------------------- email verification

authRouter.post('/verify-email', async (req, res) => {
  const { token } = z.object({ token: z.string() }).parse(req.body);
  const data = await readLinkToken<{ userId: string }>('verify_email', token, true);
  if (!data) throw badRequest('invalid_token', 'This link has expired or was already used. Request a new one.');
  await db.merchantUser.update({ where: { id: data.userId }, data: { emailVerified: true } });
  res.json({ ok: true });
});

authRouter.post('/resend-verification', requireMerchant, async (req, res) => {
  const { user, merchant } = merchantCtx(req);
  if (user.emailVerified) {
    res.json({ ok: true, alreadyVerified: true });
    return;
  }
  await rateLimit(`resend-verify:${user.id}`, 3, 3600);
  await sendVerificationEmail({ ...user, merchant });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- login / logout / me

authRouter.post('/login', async (req, res) => {
  const body = z
    .object({ email: emailSchema, password: z.string().min(1, 'Enter your password').max(200), totp: z.string().regex(/^\d{6}$/).optional() })
    .parse(req.body);

  await rateLimit(`login-ip:${req.ip}`, 30, 15 * 60);
  await rateLimit(`login:${body.email}`, 10, 15 * 60);

  const user = await db.merchantUser.findUnique({ where: { email: body.email }, include: { merchant: true } });
  const passwordOk = await argon2.verify(user?.passwordHash ?? (await dummyHash), body.password);
  if (!user || !user.passwordHash || !passwordOk || !user.active) throw unauthorized('Email or password is incorrect.');

  if (user.totpSecretEnc) {
    if (!body.totp) throw new AppError(401, 'totp_required', 'Enter the 6-digit code from your authenticator app.');
    if (!totpValid(body.totp, user.totpSecretEnc)) throw unauthorized('That authenticator code is not correct.');
  }

  await resetRateLimit(`login:${body.email}`);
  await createSession({ kind: 'merchant', userId: user.id }, res);
  await db.merchantUser.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: user.merchantId, action: 'merchant.login', ip: req.ip });

  res.json({ user: publicUser(user), merchant: publicMerchant(user.merchant) });
});

authRouter.post('/logout', async (req, res) => {
  const session = await getSession(req, 'merchant');
  if (session) await destroySession(session.token, 'merchant', res);
  res.json({ ok: true });
});

authRouter.get('/me', requireMerchant, async (req, res) => {
  const { user, merchant, mode } = merchantCtx(req);
  res.json({
    user: publicUser(user),
    merchant: publicMerchant(merchant),
    mode: mode.toLowerCase(),
    checklist: await merchantChecklist(merchant),
  });
});

// ---------------------------------------------------------------- password reset

authRouter.post('/forgot-password', async (req, res) => {
  const { email } = z.object({ email: emailSchema }).parse(req.body);
  await rateLimit(`forgot:${req.ip}`, 5, 3600);

  const user = await db.merchantUser.findUnique({ where: { email } });
  if (user?.active && user.passwordHash) {
    const token = await createLinkToken('reset_password', { userId: user.id }, 3600);
    await notify({
      mode: 'LIVE',
      channel: 'EMAIL',
      to: user.email,
      template: 'merchant_reset_password',
      data: { name: user.name, link: `${config.MERCHANT_APP_URL}/reset-password?token=${token}` },
      dedupeKey: `reset:${user.id}:${token.slice(0, 12)}`,
    });
  }
  // Always the same answer, so nobody can find out which emails have accounts
  res.json({ ok: true, message: 'If that email has an account, we sent a reset link.' });
});

authRouter.post('/reset-password', async (req, res) => {
  const body = z.object({ token: z.string(), password: passwordSchema }).parse(req.body);
  const data = await readLinkToken<{ userId: string }>('reset_password', body.token, true);
  if (!data) throw badRequest('invalid_token', 'This reset link has expired or was already used.');

  const user = await db.merchantUser.update({
    where: { id: data.userId },
    data: { passwordHash: await argon2.hash(body.password), emailVerified: true },
  });
  await destroyAllSessionsFor('merchant', user.id); // log out everywhere
  await resetRateLimit(`login:${user.email}`);
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: user.merchantId, action: 'merchant.password_reset', ip: req.ip });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- two-factor authentication (TOTP)

authRouter.post('/2fa/setup', requireMerchant, async (req, res) => {
  const { user } = merchantCtx(req);
  const secret = authenticator.generateSecret();
  await redis.set(`totp-setup:${user.id}`, encrypt(secret), 'EX', 600);
  res.json({ otpauthUrl: authenticator.keyuri(user.email, 'PennyVault', secret), secret });
});

authRouter.post('/2fa/enable', requireMerchant, async (req, res) => {
  const { user } = merchantCtx(req);
  const { code } = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(req.body);
  const pending = await redis.get(`totp-setup:${user.id}`);
  if (!pending) throw badRequest('setup_expired', 'Start 2FA setup again.');
  if (!totpValid(code, pending)) throw badRequest('invalid_code', 'That code is not correct.');
  await db.merchantUser.update({ where: { id: user.id }, data: { totpSecretEnc: pending } });
  await redis.del(`totp-setup:${user.id}`);
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: user.merchantId, action: 'merchant.2fa_enabled', ip: req.ip });
  res.json({ ok: true });
});

authRouter.post('/2fa/disable', requireMerchant, async (req, res) => {
  const { user } = merchantCtx(req);
  const body = z.object({ password: z.string(), code: z.string().regex(/^\d{6}$/) }).parse(req.body);
  if (!user.totpSecretEnc || !user.passwordHash) throw badRequest('not_enabled', '2FA is not turned on.');
  const ok =
    (await argon2.verify(user.passwordHash, body.password)) && totpValid(body.code, user.totpSecretEnc);
  if (!ok) throw unauthorized('Password or code is incorrect.');
  await db.merchantUser.update({ where: { id: user.id }, data: { totpSecretEnc: null } });
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: user.merchantId, action: 'merchant.2fa_disabled', ip: req.ip });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- team invites

authRouter.post('/invite/accept', async (req, res) => {
  const body = z.object({ token: z.string(), name: nameSchema, password: passwordSchema }).parse(req.body);
  const data = await readLinkToken<{ userId: string }>('invite', body.token, true);
  if (!data) throw badRequest('invalid_token', 'This invite has expired. Ask your team owner to invite you again.');

  const existing = await db.merchantUser.findUnique({ where: { id: data.userId }, include: { merchant: true } });
  if (!existing || !existing.active || existing.passwordHash) throw badRequest('invalid_token', 'This invite is no longer valid.');

  const user = await db.merchantUser.update({
    where: { id: existing.id },
    data: { name: body.name, passwordHash: await argon2.hash(body.password), emailVerified: true },
    include: { merchant: true },
  });
  await createSession({ kind: 'merchant', userId: user.id }, res);
  await audit({ actorType: 'MERCHANT_USER', actorId: user.id, merchantId: user.merchantId, action: 'team.invite_accepted', ip: req.ip });
  res.json({ user: publicUser(user), merchant: publicMerchant(user.merchant) });
});
```
