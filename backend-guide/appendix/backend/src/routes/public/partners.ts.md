# backend/src/routes/public/partners.ts

Copy this file to `project/backend/src/routes/public/partners.ts`. 184 lines. Generated from the real code: do not edit here.

```ts
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { db } from '../../db';
import { isProd } from '../../config';
import { AppError, badRequest, unauthorized } from '../../lib/errors';
import { sha256 } from '../../lib/crypto';
import { rateLimit } from '../../lib/ratelimit';
import { bankList, bankSchema, canResolve, resolveAccountName } from '../../lib/banks';
import { createSession, destroySession, getSession } from '../../lib/sessions';
import { emailSchema } from '../../lib/validate';
import { checkOtp, issueOtp, maskEmail, OTP_RESEND_SECONDS, type OtpResult } from '../../services/otp';
import { notify } from '../../services/notifications';
import { partnerHome, partnerSales, partnerStore, partnerTaxStatement, savePartnerBank } from '../../services/partner-portal';

/**
 * The partner portal (/partners on the checkout site): affiliates see every store they promote.
 *
 *   POST /v1/partners/auth/code      {email}          email a 6-digit sign-in code
 *   POST /v1/partners/auth/verify    {email, code}    → {token}
 *   POST /v1/partners/auth/logout
 *   GET  /v1/partners/me?store=<slug>                 who they are, every store (or one store's) with money at a glance
 *   GET  /v1/partners/stores/:id                      one store: terms, links, coupons, numbers, team, payouts, bank
 *   GET  /v1/partners/stores/:id/sales?page=          their sales and their team's
 *   GET  /v1/partners/stores/:id/statement?year=      their year: earned, tax kept back, paid (E2)
 *   GET  /v1/partners/stores/:id/banks                banks for that store's currency
 *   POST /v1/partners/stores/:id/bank/resolve {bankCode, accountNumber}   → account name
 *   POST /v1/partners/bank/code                       email a code to confirm a bank change
 *   PUT  /v1/partners/stores/:id/bank {bankCode, bankName?, accountNumber, accountName?, everyStore?, code}
 *
 * Signed in = "Authorization: Bearer <token>" (a partner session, 1 day), like the customer
 * portal: the portal can also open inside a store's website, where browsers block cookies.
 * `:id` is the person's Affiliate id with that store; every lookup also checks the session's email.
 */
export const partnersRouter = Router();

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      partnerEmail?: string;
    }
  }
}

const requirePartner: RequestHandler = async (req, _res, next) => {
  const s = await getSession(req, 'partner');
  if (!s) throw unauthorized('Sign in to see your partner account.');
  req.partnerEmail = s.email;
  req.sessionToken = s.token;
  next();
};

const emailOf = (req: Parameters<RequestHandler>[0]): string => req.partnerEmail!;

/** One code "box" per email for signing in, and another for bank changes (otp.ts keys codes by an id). */
const signInId = (email: string) => `partner-${sha256(email).slice(0, 32)}`;
const bankId = (email: string) => `partner-bank-${sha256(email).slice(0, 32)}`;

function codeError(r: Exclude<OtpResult, { ok: true }>): never {
  if (r.reason === 'locked') throw new AppError(423, 'code_locked', 'Too many wrong codes. Ask for a new code.');
  if (r.reason === 'expired') throw badRequest('code_expired', 'This code has expired. Ask for a new one.');
  throw badRequest('code_wrong', `That code isn't right. ${r.attemptsLeft} ${r.attemptsLeft === 1 ? 'try' : 'tries'} left.`, { attemptsLeft: r.attemptsLeft });
}

/** Their stores, for sign-in emails: the first name and whether any store is live. */
async function partnerOf(email: string) {
  const rows = await db.affiliate.findMany({ where: { email, status: { not: 'REJECTED' } }, select: { name: true, merchant: { select: { liveEnabled: true } } } });
  return rows.length ? { name: rows[0].name.split(/\s+/)[0], live: rows.some((r) => r.merchant.liveEnabled) } : null;
}

// ---------------------------------------------------------------- signing in

partnersRouter.post('/auth/code', async (req, res) => {
  await rateLimit(`partner-code:${req.ip}`, 10, 15 * 60);
  const { email } = z.object({ email: emailSchema }).parse(req.body);
  const who = await partnerOf(email);
  // Same answer whether or not we know the email, so nobody can test who is a partner.
  const answer = { sentTo: maskEmail(email), resendAfter: OTP_RESEND_SECONDS };
  if (!who) {
    res.json(answer);
    return;
  }
  const code = await issueOtp(signInId(email), email, req.ip ?? 'unknown');
  await notify({
    mode: who.live ? 'LIVE' : 'TEST',
    channel: 'EMAIL',
    to: email,
    template: 'partner_portal_code',
    data: { name: who.name, code },
    dedupeKey: `partner-code:${signInId(email)}:${sha256(code).slice(0, 16)}`,
  });
  // Partners of test stores only, never in production: the code is shown on the page.
  res.json({ ...answer, ...(!who.live && !isProd ? { testCode: code } : {}) });
});

partnersRouter.post('/auth/verify', async (req, res) => {
  await rateLimit(`partner-verify:${req.ip}`, 30, 15 * 60);
  const { email, code } = z.object({ email: emailSchema, code: z.string().trim().max(12) }).parse(req.body);
  const r = await checkOtp(signInId(email), code.replace(/\s/g, ''));
  if (!r.ok) codeError(r);
  if (!(await partnerOf(r.email))) throw badRequest('code_expired', 'This code has expired. Ask for a new one.');
  res.json({ token: await createSession({ kind: 'partner', email: r.email }) });
});

partnersRouter.post('/auth/logout', async (req, res) => {
  const s = await getSession(req, 'partner');
  if (s) await destroySession(s.token, 'partner');
  res.json({ ok: true });
});

// ---------------------------------------------------------------- their stores

partnersRouter.use(requirePartner);

partnersRouter.get('/me', async (req, res) => {
  const { store } = z.object({ store: z.string().regex(/^[a-z0-9-]{1,80}$/).optional() }).parse(req.query);
  res.json(await partnerHome(emailOf(req), store));
});

partnersRouter.get('/stores/:id', async (req, res) => {
  res.json(await partnerStore(emailOf(req), req.params.id));
});

partnersRouter.get('/stores/:id/sales', async (req, res) => {
  const { page } = z.object({ page: z.coerce.number().int().min(1).max(10_000).default(1) }).parse(req.query);
  res.json(await partnerSales(emailOf(req), req.params.id, page));
});

partnersRouter.get('/stores/:id/statement', async (req, res) => {
  const { year } = z.object({ year: z.coerce.number().int().min(2020).max(2100).default(() => new Date().getUTCFullYear()) }).parse(req.query);
  res.json(await partnerTaxStatement(emailOf(req), req.params.id, year));
});

// ---------------------------------------------------------------- bank details

/** The store's currency decides the bank list and the account number rules. */
async function currencyOf(req: Parameters<RequestHandler>[0]): Promise<string> {
  const a = await db.affiliate.findFirst({ where: { id: String(req.params.id), email: emailOf(req), status: { not: 'REJECTED' } }, select: { merchant: { select: { currency: true } } } });
  if (!a) throw new AppError(404, 'not_found', 'Store not found.');
  return a.merchant.currency;
}

partnersRouter.get('/stores/:id/banks', async (req, res) => {
  const currency = await currencyOf(req);
  res.json({ banks: await bankList(currency), lookup: canResolve(currency), currency });
});

partnersRouter.post('/stores/:id/bank/resolve', async (req, res) => {
  const currency = await currencyOf(req);
  const body = bankSchema(currency).parse(req.body);
  await rateLimit(`partner-resolve:${emailOf(req)}`, 20, 3600);
  const accountName = await resolveAccountName(currency, body.accountNumber, body.bankCode);
  res.json({ accountName, accountNumber: body.accountNumber, typeName: accountName === null });
});

partnersRouter.post('/bank/code', async (req, res) => {
  const email = emailOf(req);
  const who = await partnerOf(email);
  if (!who) throw unauthorized('Sign in to see your partner account.');
  const code = await issueOtp(bankId(email), email, req.ip ?? 'unknown');
  await notify({
    mode: who.live ? 'LIVE' : 'TEST',
    channel: 'EMAIL',
    to: email,
    template: 'partner_bank_code',
    data: { name: who.name, code },
    dedupeKey: `partner-bank-code:${bankId(email)}:${sha256(code).slice(0, 16)}`,
  });
  res.json({ sentTo: maskEmail(email), resendAfter: OTP_RESEND_SECONDS, ...(!who.live && !isProd ? { testCode: code } : {}) });
});

partnersRouter.put('/stores/:id/bank', async (req, res) => {
  const email = emailOf(req);
  const currency = await currencyOf(req);
  const body = bankSchema(currency)
    .extend({ bankName: z.string().trim().max(100).optional(), everyStore: z.boolean().default(false), code: z.string().trim().max(12) })
    .parse(req.body);
  await rateLimit(`partner-bank:${email}`, 10, 3600);
  // A fresh code from their inbox, even though they are signed in: a stolen session can't move their money.
  const r = await checkOtp(bankId(email), body.code.replace(/\s/g, ''));
  if (!r.ok) codeError(r);
  res.json(await savePartnerBank(email, req.params.id, body, req.ip));
});
```
