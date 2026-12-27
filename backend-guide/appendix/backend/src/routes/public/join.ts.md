# backend/src/routes/public/join.ts

Copy this file to `project/backend/src/routes/public/join.ts`. 124 lines. Generated from the real code: do not edit here.

```ts
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db';
import { isProd } from '../../config';
import { AppError, badRequest, conflict } from '../../lib/errors';
import { sha256 } from '../../lib/crypto';
import { rateLimit } from '../../lib/ratelimit';
import { readLinkToken } from '../../lib/tokens';
import { callingCodeFor, emailSchema, nameSchema, normalizePhone } from '../../lib/validate';
import { checkOtp, issueOtp, maskEmail, OTP_RESEND_SECONDS } from '../../services/otp';
import { notify } from '../../services/notifications';
import { applyToJoin, joiningStore, joinLink, joinPage, landingOf, referralLink } from '../../services/affiliates';

/**
 * The public page where people join a store's partner (affiliate) program: /join/<slug> on the
 * checkout site, called through its /api rewrite.
 *
 *   GET  /v1/join/:slug?by=<code>&invite=<token>   store, program terms, who recruited them
 *   POST /v1/join/:slug/code   {email}              email a 6-digit code to prove the email
 *   POST /v1/join/:slug        {name, email, phone?, promoteWhere?, code?, by?, invite?, otp, acceptTerms}
 *
 * `by` is a recruit link (nested programs). `invite` is the token from the store's invite email:
 * an invited email is approved at once.
 */
export const joinRouter = Router();

interface InviteData {
  merchantId: string;
  email: string;
}

async function inviteFor(merchantId: string, token: unknown): Promise<InviteData | null> {
  if (typeof token !== 'string' || !token) return null;
  const data = await readLinkToken<InviteData>('affiliate_invite', token);
  return data && data.merchantId === merchantId ? data : null;
}

/** One code "box" per store and email. */
const codeId = (merchantId: string, email: string) => `join-${merchantId}-${sha256(email).slice(0, 24)}`;

joinRouter.get('/:slug', async (req, res) => {
  await rateLimit(`join-page:${req.ip}`, 120, 15 * 60);
  const m = await joiningStore(req.params.slug);
  const invite = await inviteFor(m.id, req.query.invite);
  res.json(await joinPage(req.params.slug, typeof req.query.by === 'string' ? req.query.by : undefined, invite));
});

joinRouter.post('/:slug/code', async (req, res) => {
  await rateLimit(`join-code:${req.ip}`, 10, 15 * 60);
  const m = await joiningStore(req.params.slug);
  const { email } = z.object({ email: emailSchema }).parse(req.body);
  if (m.affiliateProgram.paused) throw new AppError(409, 'program_paused', `${m.businessName} isn't taking new partners right now.`);
  const existing = await db.affiliate.findUnique({ where: { merchantId_email: { merchantId: m.id, email } }, select: { status: true } });
  if (existing?.status === 'REMOVED') throw new AppError(403, 'removed', `You can't rejoin this program. Contact ${m.businessName} if you think this is a mistake.`);
  if (existing && existing.status !== 'REJECTED') {
    throw conflict('already_joined', existing.status === 'PENDING' ? 'You have already applied. The store will email you when they decide.' : "You're already a partner of this store.");
  }

  const code = await issueOtp(codeId(m.id, email), email, req.ip ?? 'unknown');
  await notify({
    mode: m.liveEnabled ? 'LIVE' : 'TEST',
    channel: 'EMAIL',
    to: email,
    template: 'affiliate_join_code',
    data: { code, store: m.businessName, program: m.affiliateProgram.programName },
    dedupeKey: `join-code:${codeId(m.id, email)}:${sha256(code).slice(0, 16)}`,
  });
  // Never in production: the code is shown on the page so a store can try its own join page.
  res.json({ sentTo: maskEmail(email), resendAfter: OTP_RESEND_SECONDS, ...(!isProd ? { testCode: code } : {}) });
});

joinRouter.post('/:slug', async (req, res) => {
  await rateLimit(`join-apply:${req.ip}`, 30, 15 * 60);
  const m = await joiningStore(req.params.slug);
  const body = z
    .object({
      name: nameSchema.refine((v) => v.length >= 2, 'Enter your full name'),
      email: emailSchema,
      phone: z.string().trim().max(30).nullish(),
      promoteWhere: z.string().trim().max(300).nullish(),
      code: z.string().trim().max(40).nullish(),
      by: z.string().trim().max(40).nullish(),
      invite: z.string().trim().max(80).nullish(),
      otp: z.string().trim().max(12),
      acceptTerms: z.literal(true, { message: 'Agree to the program terms to join' }),
    })
    .parse(req.body);

  let phone: string | null = null;
  if (body.phone) {
    phone = normalizePhone(body.phone, callingCodeFor(m.currency));
    if (!phone) throw badRequest('validation_error', 'Enter a valid phone number.', { phone: ['Enter a valid phone number'] });
  }

  const check = await checkOtp(codeId(m.id, body.email), body.otp.replace(/\s/g, ''));
  if (!check.ok) {
    if (check.reason === 'locked') throw new AppError(423, 'code_locked', 'Too many wrong codes. Ask for a new code.');
    if (check.reason === 'expired') throw badRequest('code_expired', 'This code has expired. Ask for a new one.');
    throw badRequest('code_wrong', `That code isn't right. ${check.attemptsLeft} ${check.attemptsLeft === 1 ? 'try' : 'tries'} left.`, { attemptsLeft: check.attemptsLeft });
  }

  const invite = await inviteFor(m.id, body.invite);
  const invited = Boolean(invite && invite.email === body.email);
  const a = await applyToJoin(m, {
    name: body.name,
    email: body.email,
    phone,
    promoteWhere: body.promoteWhere || null,
    code: body.code || null,
    by: body.by || null,
    invited,
  });
  if (invited) await readLinkToken('affiliate_invite', body.invite!, true); // used up

  const active = a.status === 'ACTIVE';
  res.status(201).json({
    status: a.status,
    name: a.name,
    code: a.code,
    link: active ? referralLink(landingOf(m, m.affiliateProgram), a.code) : null,
    recruit: active && m.affiliateProgram.structure === 'NESTED' ? joinLink(m.slug, a.code) : null,
  });
});
```
