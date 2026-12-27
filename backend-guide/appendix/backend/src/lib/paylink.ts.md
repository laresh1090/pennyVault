# backend/src/lib/paylink.ts

Copy this file to `project/backend/src/lib/paylink.ts`. 73 lines. Generated from the real code: do not edit here.

```ts
/*
 * Signed links in buyer emails. No database row: the signature proves we made the link, and the
 * expiry is inside it. Each kind has its own purpose in the signature, so one kind of link can
 * never be used as another.
 *
 *   Pay link      https://<checkout>/pay/<planId>.<expires>.<signature>         30 days
 *                 Lets someone PAY this plan's next installment and see what it is for: the
 *                 buyer's first name only, nothing to change. Kept working for links already sent.
 *
 *   Sign-in link  https://<checkout>/m/<customerId>.<expires>.<signature>       7 days
 *                 Signs the buyer in to the customer portal (/account) as this customer, so they
 *                 can pay, pay off, change card and see receipts. ?plan=<id> opens that plan.
 *
 * The signature is an HMAC of purpose, id and expiry with TOKEN_SECRET, so nobody can make a
 * link for another plan or customer, or stretch its life.
 */

import { config } from '../config';
import { hmacSha256, safeEqual } from './crypto';

export const PAY_LINK_DAYS = 30;
export const PORTAL_LINK_DAYS = 7;

type Purpose = 'pay' | 'portal';

const sign = (purpose: Purpose, id: string, exp: string) => hmacSha256(config.TOKEN_SECRET, `${purpose}:${id}:${exp}`).slice(0, 32);

function makeToken(purpose: Purpose, id: string, days: number, now: Date): string {
  const exp = Math.floor(now.getTime() / 1000 + days * 86_400).toString(36);
  return `${id}.${exp}.${sign(purpose, id, exp)}`;
}

export type TokenCheck = { ok: true; id: string } | { ok: false; reason: 'invalid' | 'expired' };

function readToken(purpose: Purpose, token: string, now: Date): TokenCheck {
  const m = /^([a-z0-9]{10,40})\.([a-z0-9]{1,12})\.([a-f0-9]{32})$/.exec(token);
  if (!m) return { ok: false, reason: 'invalid' };
  const [, id, exp, sig] = m;
  if (!safeEqual(sig, sign(purpose, id, exp))) return { ok: false, reason: 'invalid' };
  if (parseInt(exp, 36) * 1000 < now.getTime()) return { ok: false, reason: 'expired' };
  return { ok: true, id };
}

// ---------------------------------------------------------------- pay links

export const payToken = (planId: string, now: Date = new Date()): string => makeToken('pay', planId, PAY_LINK_DAYS, now);

export const payLink = (planId: string, now?: Date): string => `${config.CHECKOUT_URL}/pay/${payToken(planId, now)}`;

export type PayTokenCheck = { ok: true; planId: string } | { ok: false; reason: 'invalid' | 'expired' };

export function readPayToken(token: string, now: Date = new Date()): PayTokenCheck {
  const r = readToken('pay', token, now);
  return r.ok ? { ok: true, planId: r.id } : r;
}

// ---------------------------------------------------------------- sign-in links (customer portal)

export const portalToken = (customerId: string, now: Date = new Date()): string => makeToken('portal', customerId, PORTAL_LINK_DAYS, now);

/** The link in buyer emails. With a plan id, the portal opens on that plan. */
export function portalLink(customerId: string, planId?: string, now?: Date): string {
  const url = `${config.CHECKOUT_URL}/m/${portalToken(customerId, now)}`;
  return planId ? `${url}?plan=${encodeURIComponent(planId)}` : url;
}

export type PortalTokenCheck = { ok: true; customerId: string } | { ok: false; reason: 'invalid' | 'expired' };

export function readPortalToken(token: string, now: Date = new Date()): PortalTokenCheck {
  const r = readToken('portal', token, now);
  return r.ok ? { ok: true, customerId: r.id } : r;
}
```
