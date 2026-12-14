/*
 * Pay links: the "Pay now" button in reminder and failed-payment emails.
 *
 *   https://<checkout>/pay/<planId>.<expires>.<signature>
 *
 * The signature is an HMAC of the plan id and the expiry with TOKEN_SECRET, so nobody can make a
 * link for another plan or stretch its life. A link only lets someone PAY this plan's next
 * installment and see what that payment is for: no personal details beyond the buyer's first
 * name, nothing to change. (The customer portal, with sign-in, comes in M8.)
 */

import { config } from '../config';
import { hmacSha256, safeEqual } from './crypto';

export const PAY_LINK_DAYS = 30;

const sign = (planId: string, exp: string) => hmacSha256(config.TOKEN_SECRET, `pay:${planId}:${exp}`).slice(0, 32);

export function payToken(planId: string, now: Date = new Date()): string {
  const exp = Math.floor(now.getTime() / 1000 + PAY_LINK_DAYS * 86_400).toString(36);
  return `${planId}.${exp}.${sign(planId, exp)}`;
}

export function payLink(planId: string, now?: Date): string {
  return `${config.CHECKOUT_URL}/pay/${payToken(planId, now)}`;
}

export type PayTokenCheck = { ok: true; planId: string } | { ok: false; reason: 'invalid' | 'expired' };

export function readPayToken(token: string, now: Date = new Date()): PayTokenCheck {
  const m = /^([a-z0-9]{10,40})\.([a-z0-9]{1,12})\.([a-f0-9]{32})$/.exec(token);
  if (!m) return { ok: false, reason: 'invalid' };
  const [, planId, exp, sig] = m;
  if (!safeEqual(sig, sign(planId, exp))) return { ok: false, reason: 'invalid' };
  if (parseInt(exp, 36) * 1000 < now.getTime()) return { ok: false, reason: 'expired' };
  return { ok: true, planId };
}
