# backend/src/routes/public/short-links.ts

Copy this file to `project/backend/src/routes/public/short-links.ts`. 63 lines. Generated from the real code: do not edit here.

```ts
import { Router } from 'express';
import { db } from '../../db';
import { randomString } from '../../lib/crypto';
import { rateLimit } from '../../lib/ratelimit';
import { landingOf, referralLink } from '../../services/affiliates';
import { recordClick, storeMode, trackingOn } from '../../services/referrals';

/**
 * Short links we host for affiliates: /r/<store-slug>/<code> on the checkout site (its proxy
 * forwards to GET /v1/r/:slug/:code). Good for Instagram bios, WhatsApp and flyers, and they work
 * before the store has installed the script.
 *
 * Counts the click, then sends the visitor to the program's landing page with
 * ?ref=<code>&pv_click=<click id>. The script on the store's site keeps that click instead of
 * counting a second one. Link previews (WhatsApp, Facebook, X...) are sent on without a click.
 *
 * The mode is the store's: live once it may take live payments, test before that.
 */
export const shortLinkRouter = Router();

const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegram|slack|discord|linkedin|embedly|quora|pinterest|vkshare|skype|headless/i;
const VISITOR_COOKIE = 'pv_vid';
const YEAR_MS = 365 * 86_400_000;

function notHere(res: import('express').Response) {
  res.status(404).type('text/plain').send('This link is not valid.');
}

shortLinkRouter.get('/:slug/:code', async (req, res) => {
  const m = await db.merchant.findUnique({ where: { slug: req.params.slug.toLowerCase() } });
  const program = m ? await db.affiliateProgram.findUnique({ where: { merchantId: m.id } }) : null;
  if (!m || !trackingOn(m, program, storeMode(m))) return notHere(res);
  const landing = landingOf(m, program);
  if (!landing) return notHere(res);

  let target = new URL(landing).toString();
  const isBot = BOT.test(req.get('user-agent') ?? '');
  let visitor = typeof req.cookies?.[VISITOR_COOKIE] === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(req.cookies[VISITOR_COOKIE]) ? (req.cookies[VISITOR_COOKIE] as string) : '';
  if (!visitor) {
    visitor = randomString(24);
    res.cookie(VISITOR_COOKIE, visitor, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: YEAR_MS, path: '/r' });
  }

  let counted: { clickId: string; code: string } | null = null;
  if (!isBot) {
    // too many clicks from one address: still send them on, just don't count it
    const limited = await rateLimit(`aff-short:${req.ip}`, 30, 60).then(
      () => false,
      () => true,
    );
    if (!limited) counted = await recordClick(m, storeMode(m), { code: req.params.code, visitorId: visitor, landingUrl: landing, ip: req.ip });
  }
  const a = counted ? null : await db.affiliate.findUnique({ where: { merchantId_code: { merchantId: m.id, code: req.params.code.toLowerCase() } }, select: { code: true, status: true } });
  const code = counted?.code ?? (a && (a.status === 'ACTIVE' || a.status === 'PAUSED') ? a.code : null);
  if (code) {
    const u = new URL(referralLink(landing, code)!);
    if (counted) u.searchParams.set('pv_click', counted.clickId);
    target = u.toString();
  }
  res.set('Cache-Control', 'no-store');
  res.redirect(302, target);
});
```
