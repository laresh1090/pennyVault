# backend/src/routes/public/checkout-flow.ts

Copy this file to `project/backend/src/routes/public/checkout-flow.ts`. 302 lines. Generated from the real code: do not edit here.

```ts
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { CheckoutSession, Merchant, PlanRules, Product } from '@prisma/client';
import { db, toJson } from '../../db';
import { config } from '../../config';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors';
import { callingCodeFor, emailSchema, nameSchema, normalizePhone } from '../../lib/validate';
import { newReference, randomToken, safeEqual, sha256 } from '../../lib/crypto';
import { rateLimit } from '../../lib/ratelimit';
import { paystack } from '../../lib/paystack';
import { quoteAll, quoteFromJson, quoteToJson, type Quote } from '../../services/quote';
import { rulesForItem } from '../../services/plan-options';
import { buildAgreement, type Agreement } from '../../services/agreement';
import { notify } from '../../services/notifications';
import { checkOtp, issueOtp, maskEmail, OTP_RESEND_SECONDS } from '../../services/otp';
import { confirmPayment } from '../../services/payments';
import { redis } from '../../redis';

/**
 * The buyer's side of a checkout, after the page has loaded (GET /sessions/:id in widget.ts):
 *
 *   POST /v1/checkout/sessions/:id/start    plan + details + agreement hash → emails a code
 *   POST /v1/checkout/sessions/:id/resend   another code
 *   POST /v1/checkout/sessions/:id/verify   { code } → checkout token (proves who is paying)
 *   POST /v1/checkout/sessions/:id/pay      X-Checkout-Token + consent → Paystack payment page
 *   GET  /v1/checkout/sessions/:id/status   where the checkout is (polled after paying; ?reference= confirms)
 *
 * The session id comes from the store's page; the token is what lets someone pay, and it is
 * only handed out after the emailed code is entered.
 */
export const checkoutFlowRouter = Router();

/** Time the buyer gets from entering their details to paying. */
const ACTIVE_MINUTES = 30;

type FullSession = CheckoutSession & { merchant: Merchant & { rules: PlanRules | null }; product: Product | null };

interface Draft {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
}

async function load(id: string): Promise<FullSession & { merchant: { rules: PlanRules } }> {
  const s = await db.checkoutSession.findUnique({ where: { id }, include: { merchant: { include: { rules: true } }, product: true } });
  if (!s || !s.merchant.rules) throw notFound('Checkout');
  return s as FullSession & { merchant: { rules: PlanRules } };
}

function isExpired(s: Pick<CheckoutSession, 'status' | 'expiresAt'>): boolean {
  return s.status === 'EXPIRED' || ((s.status === 'OPEN' || s.status === 'VERIFIED') && s.expiresAt < new Date());
}

function assertOpen(s: CheckoutSession): void {
  if (s.status === 'COMPLETED') throw conflict('checkout_completed', 'This checkout is already paid.');
  if (isExpired(s)) throw new AppError(410, 'checkout_expired', 'This checkout has expired. Go back to the store and start again.');
}

function quotesFor(s: FullSession & { merchant: { rules: PlanRules } }): Quote[] {
  const rules = rulesForItem(s.merchant.rules, s.product?.planOptions ?? null);
  return quoteAll({ rules, fees: { pvFeeBps: s.merchant.pvFeeBps, pvFeeCapKobo: s.merchant.pvFeeCapKobo }, currency: s.currency }, s.priceKobo);
}

function agreementFor(s: FullSession & { merchant: { rules: PlanRules } }, q: Quote): Agreement {
  return buildAgreement({
    store: { businessName: s.merchant.businessName, supportEmail: s.merchant.supportEmail, email: s.merchant.email },
    rules: s.merchant.rules,
    itemName: s.itemName,
    quote: q,
  });
}

/** The token from /verify, checked against the session. */
function assertToken(req: Request, s: CheckoutSession): void {
  const token = req.get('x-checkout-token') ?? '';
  if (!token || !s.checkoutTokenHash || !safeEqual(sha256(token), s.checkoutTokenHash)) {
    throw new AppError(401, 'not_verified', 'Please confirm your email again.');
  }
}

async function sendCode(s: FullSession, draft: Draft, ip: string) {
  const code = await issueOtp(s.id, draft.email, ip);
  await notify({
    mode: s.mode,
    channel: 'EMAIL',
    to: draft.email,
    template: 'customer_otp',
    data: { name: draft.firstName, store: s.merchant.businessName, code },
    dedupeKey: `otp:${s.id}:${sha256(code).slice(0, 16)}`,
  });
  return {
    sentTo: maskEmail(draft.email),
    resendAfter: OTP_RESEND_SECONDS,
    // Test mode only: the code is shown on the page so stores can try their checkout quickly.
    ...(s.mode === 'TEST' ? { testCode: code } : {}),
  };
}

// Checked again after the session is loaded: a local number takes the store country's calling code.
const phoneSchema = z.string().trim().min(6, 'Enter a valid phone number').max(25, 'Enter a valid phone number');

const startBody = z.object({
  tenure: z.number().int().min(1).max(60),
  firstName: nameSchema,
  lastName: nameSchema,
  email: emailSchema,
  phone: phoneSchema,
  agreementHash: z.string().regex(/^[a-f0-9]{64}$/),
});

checkoutFlowRouter.post('/sessions/:id/start', async (req, res) => {
  await rateLimit(`checkout-start:${req.ip}`, 20, 15 * 60);
  const body = startBody.parse(req.body);
  const s = await load(req.params.id);
  assertOpen(s);
  // PAYMENT_PENDING may start again (payment page closed, or another device): the first payment is
  // matched by its own reference, whatever the session says.

  const q = quotesFor(s).find((x) => x.tenure === body.tenure);
  if (!q) throw badRequest('plan_unavailable', 'That plan is no longer available. Please pick another.');
  // The buyer must have been shown exactly this agreement (same plan, same store terms).
  const agreement = agreementFor(s, q);
  if (agreement.hash !== body.agreementHash) {
    throw conflict('agreement_changed', 'The plan terms have just changed. Please review them again.');
  }

  const phone = normalizePhone(body.phone, callingCodeFor(s.currency));
  if (!phone) throw badRequest('invalid_input', 'Some fields are missing or invalid.', { phone: ['Enter a valid phone number'] });
  const draft: Draft = { firstName: body.firstName, lastName: body.lastName, email: body.email, phone };
  await db.checkoutSession.update({
    where: { id: s.id },
    data: {
      status: 'OPEN',
      tenure: q.tenure,
      quote: toJson(quoteToJson(q)),
      customerDraft: toJson({ ...draft, agreementHash: agreement.hash }),
      customerId: null,
      checkoutTokenHash: null,
      expiresAt: new Date(Math.max(s.expiresAt.getTime(), Date.now() + ACTIVE_MINUTES * 60_000)),
    },
  });
  res.json(await sendCode(s, draft, req.ip ?? ''));
});

checkoutFlowRouter.post('/sessions/:id/resend', async (req, res) => {
  const s = await load(req.params.id);
  assertOpen(s);
  const draft = s.customerDraft as unknown as Draft | null;
  if (s.status !== 'OPEN' || !draft?.email) throw conflict('not_started', 'Enter your details first.');
  res.json(await sendCode(s, draft, req.ip ?? ''));
});

const verifyBody = z.object({ code: z.string().trim().max(12) });

checkoutFlowRouter.post('/sessions/:id/verify', async (req, res) => {
  await rateLimit(`checkout-verify:${req.ip}`, 30, 15 * 60);
  const { code } = verifyBody.parse(req.body);
  const s = await load(req.params.id);
  assertOpen(s);
  const draft = s.customerDraft as unknown as Draft | null;
  if (s.status !== 'OPEN' || !draft?.email) throw conflict('not_started', 'Enter your details first.');

  const r = await checkOtp(s.id, code.replace(/\s/g, ''));
  if (!r.ok) {
    if (r.reason === 'locked') {
      // Five wrong codes: close this checkout so the code can't be guessed.
      await db.checkoutSession.update({ where: { id: s.id }, data: { status: 'EXPIRED' } });
      throw new AppError(423, 'checkout_locked', 'Too many wrong codes. For your safety this checkout is closed. Go back to the store to start again.');
    }
    if (r.reason === 'expired') throw badRequest('code_expired', 'This code has expired. Ask for a new one.');
    throw badRequest('code_wrong', `That code isn't right. ${r.attemptsLeft} ${r.attemptsLeft === 1 ? 'try' : 'tries'} left.`, { attemptsLeft: r.attemptsLeft });
  }
  if (r.email !== draft.email) throw conflict('details_changed', 'Your details changed. Please ask for a new code.');

  // The email is proven: this is now a customer of the store (per test/live mode).
  const customer = await db.customer.upsert({
    where: { mode_email: { mode: s.mode, email: draft.email } },
    create: { mode: s.mode, email: draft.email, phone: draft.phone, firstName: draft.firstName, lastName: draft.lastName, emailVerifiedAt: new Date() },
    update: { phone: draft.phone, firstName: draft.firstName, lastName: draft.lastName, emailVerifiedAt: new Date() },
  });
  const token = randomToken(32);
  await db.checkoutSession.update({
    where: { id: s.id },
    data: { status: 'VERIFIED', customerId: customer.id, checkoutTokenHash: sha256(token) },
  });
  res.json({ token });
});

const payBody = z.object({
  agreementHash: z.string().regex(/^[a-f0-9]{64}$/),
  autopay: z.literal(true, { errorMap: () => ({ message: 'Allow the automatic monthly payments to continue.' }) }),
});

checkoutFlowRouter.post('/sessions/:id/pay', async (req, res) => {
  await rateLimit(`checkout-pay:${req.ip}`, 20, 15 * 60);
  const body = payBody.parse(req.body);
  const s = await load(req.params.id);
  assertOpen(s);
  assertToken(req, s);
  if (s.status !== 'VERIFIED' && s.status !== 'PAYMENT_PENDING') throw conflict('not_verified', 'Please confirm your email first.');
  if (s.expiresAt < new Date()) throw new AppError(410, 'checkout_expired', 'This checkout has expired. Go back to the store and start again.');
  if (!s.customerId || !s.quote || !s.tenure) throw conflict('not_started', 'Enter your details first.');

  const q = quoteFromJson(s.quote);
  const agreement = agreementFor(s, q);
  if (agreement.hash !== body.agreementHash) {
    throw conflict('agreement_changed', 'The plan terms have just changed. Please review them again.');
  }
  const subaccount = s.mode === 'LIVE' ? s.merchant.paystackSubaccountLive : s.merchant.paystackSubaccountTest;
  if (!subaccount) throw new AppError(409, 'store_not_ready', "This store can't take installment payments yet.");
  const draft = s.customerDraft as unknown as Draft;

  const reference = newReference('fi');
  const first = q.schedule[0];
  const consent = {
    agreementVersion: agreement.version,
    agreementHash: agreement.hash,
    text: agreement.consent,
    autopay: true,
    tenure: q.tenure,
    acceptedAt: new Date().toISOString(),
    ip: req.ip ?? null,
    userAgent: (req.get('user-agent') ?? '').slice(0, 300),
  };
  // A retry (cancelled or abandoned payment page) gets a new reference; the old PENDING
  // transaction is left for reconciliation to close.
  await db.$transaction([
    db.transaction.create({
      data: {
        mode: s.mode,
        currency: s.currency,
        merchantId: s.merchantId,
        customerId: s.customerId,
        checkoutId: s.id,
        kind: 'FIRST_INSTALLMENT',
        paystackRef: reference,
        amountKobo: first.chargeKobo,
        // what we ask Paystack to give PennyVault; the real split comes back when it's paid
        pvFeeKobo: first.pvFeeKobo,
        meta: toJson({ tenure: q.tenure, sequence: 1 }),
      },
    }),
    db.checkoutSession.update({
      where: { id: s.id },
      data: { status: 'PAYMENT_PENDING', consent: toJson(consent), paystackRef: reference },
    }),
  ]);

  const back = `${config.CHECKOUT_URL}/checkout/${s.id}`;
  const started = await paystack.initialize({ mode: s.mode, currency: s.currency }, {
    email: draft.email,
    amount: first.chargeKobo,
    currency: s.currency,
    reference,
    callback_url: back,
    cancel_url: `${back}?payment=cancelled`,
    subaccount,
    transaction_charge: first.pvFeeKobo,
    metadata: { checkoutId: s.id, merchantId: s.merchantId, kind: 'FIRST_INSTALLMENT', tenure: q.tenure },
  });
  res.json({ reference, authorizationUrl: started.authorization_url, accessCode: started.access_code, mock: config.PAYSTACK_MOCK });
});

const statusQuery = z.object({ reference: z.string().regex(/^pv_[a-z]{2}_[A-Za-z0-9]{6,40}$/).optional() });

/**
 * Where the checkout is. With ?reference= (the buyer just came back from paying), we also ask
 * Paystack ourselves, at most every 5 seconds: the webhook may be slow, or can't reach a
 * development machine at all. Confirming is safe to repeat, so racing the webhook is fine.
 */
checkoutFlowRouter.get('/sessions/:id/status', async (req, res) => {
  await rateLimit(`checkout-status:${req.ip}`, 120, 60);
  const { reference } = statusQuery.parse(req.query);
  const find = () =>
    db.checkoutSession.findUnique({ where: { id: req.params.id }, select: { id: true, mode: true, status: true, expiresAt: true, plan: { select: { id: true } } } });
  let s = await find();
  if (!s) throw notFound('Checkout');

  let payment: { reference: string; status: string; message: string | null } | null = null;
  if (reference) {
    const txn = await db.transaction.findUnique({ where: { paystackRef: reference }, select: { checkoutId: true, status: true } });
    if (txn && txn.checkoutId === s.id) {
      if (txn.status === 'PENDING' && s.status === 'PAYMENT_PENDING' && (await redis.set(`confirm:${reference}`, '1', 'EX', 5, 'NX')) === 'OK') {
        try {
          await confirmPayment(s.mode, reference);
        } catch (err) {
          req.log.warn({ err, reference }, 'checkout status: confirming the payment failed, will try again');
        }
        s = (await find())!;
      }
      const t = await db.transaction.findUniqueOrThrow({ where: { paystackRef: reference }, select: { status: true, failureReason: true, needsReview: true } });
      payment = {
        reference,
        status: t.needsReview ? 'REVIEW' : t.status,
        message: t.status === 'FAILED' ? `Your payment didn't go through (${t.failureReason ?? 'declined'}). No money was taken. You can try again.` : null,
      };
    }
  }
  res.json({ status: isExpired(s) ? 'EXPIRED' : s.status, planId: s.plan?.id ?? null, payment });
});
```
