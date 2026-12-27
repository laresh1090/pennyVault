# backend/src/routes/public/portal.ts

Copy this file to `project/backend/src/routes/public/portal.ts`. 221 lines. Generated from the real code: do not edit here.

```ts
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { db } from '../../db';
import { isProd } from '../../config';
import { AppError, badRequest, unauthorized } from '../../lib/errors';
import { sha256 } from '../../lib/crypto';
import { rateLimit } from '../../lib/ratelimit';
import { PORTAL_LINK_DAYS, readPortalToken } from '../../lib/paylink';
import { redis } from '../../redis';
import { createSession, destroySession, getSession } from '../../lib/sessions';
import { emailSchema, nameSchema, normalizeNgPhone } from '../../lib/validate';
import { checkOtp, issueOtp, maskEmail, OTP_RESEND_SECONDS } from '../../services/otp';
import { notify } from '../../services/notifications';
import {
  getProfile,
  listPortalPlans,
  portalPaymentStatus,
  portalPlanDetail,
  setAutopay,
  startCardCheck,
  startPayoff,
  startPortalInstallment,
  updateProfile,
  type PortalScope,
} from '../../services/portal';
import { receiptPdf, statementPdf } from '../../services/portal-pdf';

/**
 * The customer portal (/account on the checkout site): a buyer manages their own plans.
 *
 *   POST /v1/portal/auth/code      {email}          email a 6-digit sign-in code
 *   POST /v1/portal/auth/verify    {email, code}    → {token}
 *   POST /v1/portal/auth/link      {token}          the sign-in link from an email → {token}
 *   POST /v1/portal/auth/logout
 *   GET  /v1/portal/plans?store=<slug>              all plans (or one store's: the embedded portal)
 *   GET  /v1/portal/plans/:id
 *   POST /v1/portal/plans/:id/pay  {what: "next" | "payoff", saveCard?}   → Paystack page
 *   POST /v1/portal/plans/:id/card                  change card (small refunded check payment)
 *   POST /v1/portal/plans/:id/autopay {on}
 *   GET  /v1/portal/plans/:id/statement             PDF
 *   GET  /v1/portal/payments/:reference             after Paystack: confirm and say how it went
 *   GET  /v1/portal/receipts/:transactionId         PDF
 *   GET  /v1/portal/profile    PUT /v1/portal/profile
 *
 * Signed in = header "Authorization: Bearer <token>" (a customer session, 1 day). Not a cookie:
 * the portal can also open inside a store's website (an iframe), where browsers block cookies.
 */
export const portalRouter = Router();

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      customerScope?: PortalScope;
    }
  }
}

const requireCustomer: RequestHandler = async (req, _res, next) => {
  const s = await getSession(req, 'customer');
  if (!s) throw unauthorized('Sign in to see your payment plans.');
  req.customerScope = { customerIds: s.customerIds };
  req.sessionToken = s.token;
  next();
};

const scopeOf = (req: Parameters<RequestHandler>[0]): PortalScope => req.customerScope!;

// ---------------------------------------------------------------- signing in

/** One code "box" per email for the portal (otp.ts keys codes by an id). */
const codeId = (email: string) => `portal-${sha256(email).slice(0, 32)}`;

portalRouter.post('/auth/code', async (req, res) => {
  await rateLimit(`portal-code:${req.ip}`, 10, 15 * 60);
  const { email } = z.object({ email: emailSchema }).parse(req.body);
  const customers = await db.customer.findMany({ where: { email }, select: { firstName: true, mode: true } });
  // Same answer whether or not we know the email, so nobody can test which emails are buyers.
  const answer = { sentTo: maskEmail(email), resendAfter: OTP_RESEND_SECONDS };
  if (!customers.length) {
    res.json(answer);
    return;
  }
  const code = await issueOtp(codeId(email), email, req.ip ?? 'unknown');
  const live = customers.some((c) => c.mode === 'LIVE');
  await notify({
    mode: live ? 'LIVE' : 'TEST',
    channel: 'EMAIL',
    to: email,
    template: 'customer_portal_code',
    data: { name: customers[0].firstName, code },
    dedupeKey: `portal-code:${codeId(email)}:${sha256(code).slice(0, 16)}`,
  });
  // Test buyers only (no live plans), never in production: the code is shown on the page.
  res.json({ ...answer, ...(!live && !isProd ? { testCode: code } : {}) });
});

portalRouter.post('/auth/verify', async (req, res) => {
  await rateLimit(`portal-verify:${req.ip}`, 30, 15 * 60);
  const { email, code } = z.object({ email: emailSchema, code: z.string().trim().max(12) }).parse(req.body);
  const r = await checkOtp(codeId(email), code.replace(/\s/g, ''));
  if (!r.ok) {
    if (r.reason === 'locked') throw new AppError(423, 'code_locked', 'Too many wrong codes. Ask for a new code.');
    if (r.reason === 'expired') throw badRequest('code_expired', 'This code has expired. Ask for a new one.');
    throw badRequest('code_wrong', `That code isn't right. ${r.attemptsLeft} ${r.attemptsLeft === 1 ? 'try' : 'tries'} left.`, { attemptsLeft: r.attemptsLeft });
  }
  const customers = await db.customer.findMany({ where: { email: r.email }, select: { id: true } });
  if (!customers.length) throw badRequest('code_expired', 'This code has expired. Ask for a new one.');
  const token = await createSession({ kind: 'customer', customerIds: customers.map((c) => c.id), via: 'code' });
  res.json({ token });
});

portalRouter.post('/auth/link', async (req, res) => {
  await rateLimit(`portal-link:${req.ip}`, 30, 15 * 60);
  const { token: link } = z.object({ token: z.string().max(200) }).parse(req.body);
  const check = readPortalToken(link);
  if (!check.ok) {
    if (check.reason === 'expired') throw new AppError(410, 'link_expired', 'This sign-in link has expired. Ask for a code with your email instead.');
    throw badRequest('link_invalid', "This sign-in link isn't valid. Ask for a code with your email instead.");
  }
  const customer = await db.customer.findUnique({ where: { id: check.customerId }, select: { id: true } });
  if (!customer) throw badRequest('link_invalid', "This sign-in link isn't valid. Ask for a code with your email instead.");
  // A link signs in once: a forwarded or leaked email can't be used again. Remembered for as long
  // as the link could still work.
  const first = await redis.set(`portal-link-used:${sha256(link)}`, '1', 'EX', PORTAL_LINK_DAYS * 86_400, 'NX');
  if (first !== 'OK') throw new AppError(410, 'link_used', 'This sign-in link was already used. Ask for a code with your email instead.');
  // A link proves this one customer (one mode). Signing in with a code shows test and live together.
  const token = await createSession({ kind: 'customer', customerIds: [customer.id], via: 'link' });
  res.json({ token });
});

portalRouter.post('/auth/logout', async (req, res) => {
  const s = await getSession(req, 'customer');
  if (s) await destroySession(s.token, 'customer');
  res.json({ ok: true });
});

// ---------------------------------------------------------------- plans

portalRouter.use(requireCustomer);

portalRouter.get('/plans', async (req, res) => {
  const { store } = z.object({ store: z.string().regex(/^[a-z0-9-]{1,80}$/).optional() }).parse(req.query);
  res.json(await listPortalPlans(scopeOf(req), { store }));
});

portalRouter.get('/plans/:id', async (req, res) => {
  res.json(await portalPlanDetail(scopeOf(req), req.params.id));
});

const payBody = z.object({ what: z.enum(['next', 'payoff']), saveCard: z.boolean().optional(), embed: z.boolean().optional() });

portalRouter.post('/plans/:id/pay', async (req, res) => {
  await rateLimit(`portal-pay:${req.ip}`, 10, 60);
  const body = payBody.parse(req.body);
  const c = scopeOf(req);
  res.json(body.what === 'payoff' ? await startPayoff(c, req.params.id, { embed: body.embed }) : await startPortalInstallment(c, req.params.id, { saveCard: body.saveCard, embed: body.embed }));
});

portalRouter.post('/plans/:id/card', async (req, res) => {
  await rateLimit(`portal-card:${req.ip}`, 5, 60);
  const { embed } = z.object({ embed: z.boolean().optional() }).parse(req.body);
  res.json(await startCardCheck(scopeOf(req), req.params.id, { embed }));
});

portalRouter.post('/plans/:id/autopay', async (req, res) => {
  const { on } = z.object({ on: z.boolean() }).parse(req.body);
  res.json(await setAutopay(scopeOf(req), req.params.id, on, req.ip));
});

const pdf = (res: Parameters<RequestHandler>[1], doc: { file: Buffer; name: string }) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${doc.name}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(doc.file);
};

portalRouter.get('/plans/:id/statement', async (req, res) => {
  await rateLimit(`portal-pdf:${req.ip}`, 30, 60);
  pdf(res, await statementPdf(scopeOf(req), req.params.id));
});

portalRouter.get('/receipts/:id', async (req, res) => {
  await rateLimit(`portal-pdf:${req.ip}`, 30, 60);
  pdf(res, await receiptPdf(scopeOf(req), req.params.id));
});

portalRouter.get('/payments/:reference', async (req, res) => {
  await rateLimit(`portal-status:${req.ip}`, 120, 60);
  const reference = z.string().regex(/^pv_[a-z]{2}_[A-Za-z0-9]{6,40}$/).parse(req.params.reference);
  res.json(await portalPaymentStatus(scopeOf(req), reference));
});

// ---------------------------------------------------------------- profile

portalRouter.get('/profile', async (req, res) => {
  res.json(await getProfile(scopeOf(req)));
});

const profileBody = z
  .object({
    firstName: nameSchema,
    lastName: nameSchema,
    phone: z
      .string()
      .trim()
      .transform((v, ctx) => {
        const n = normalizeNgPhone(v);
        if (!n) ctx.addIssue({ code: 'custom', message: 'Enter a valid phone number' });
        return n ?? '';
      }),
    remindEmail: z.boolean(),
    remindSms: z.boolean(),
  })
  .partial();

portalRouter.put('/profile', async (req, res) => {
  await rateLimit(`portal-profile:${req.ip}`, 20, 60);
  res.json(await updateProfile(scopeOf(req), profileBody.parse(req.body)));
});
```
