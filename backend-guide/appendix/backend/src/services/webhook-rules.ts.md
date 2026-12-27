# backend/src/services/webhook-rules.ts

Copy this file to `project/backend/src/services/webhook-rules.ts`. 112 lines. Generated from the real code: do not edit here.

```ts
/*
 * Merchant webhook rules, as pure functions (no database, no network), tested on their own.
 *
 * Every event we send is signed so the merchant's server can tell it came from us and was not
 * changed or replayed:
 *
 *   X-PennyVault-Signature: t=1734250000,v1=5f2c...e9
 *
 *   t   = when we sent it (Unix seconds)
 *   v1  = HMAC-SHA256 of "<t>.<the exact request body>" with the endpoint's signing secret (hex)
 *
 * The merchant recomputes v1 with their secret and rejects the event if it differs, or if t is
 * more than 5 minutes old (a replayed request). verifySignature below is the reference code.
 */

import { hmacSha256, safeEqual, sha256 } from '../lib/crypto';

/** Every event a merchant can subscribe to. */
export const WEBHOOK_EVENTS = [
  'plan.created',
  'payment.succeeded',
  'payment.failed',
  'payment.voided',
  'payment.refunded',
  'payment.refund_failed',
  'plan.completed',
  'plan.paid_off',
  'plan.defaulted',
  'plan.cancelled',
  'plan.sent_to_collections',
  'plan.written_off',
  // Affiliates (services/referrals.ts)
  'affiliate.applied',
  'affiliate.approved',
  'referral.created',
  'referral.approved',
  'referral.rejected',
  'referral.refunded',
  // Affiliate payouts (services/affiliate-payouts.ts): one event per partner paid or failed
  'payout.paid',
  'payout.failed',
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** The "send test" button sends this one; it is never sent otherwise. */
export const TEST_EVENT = 'webhook.test';

export const isWebhookEvent = (v: string): v is WebhookEvent => (WEBHOOK_EVENTS as readonly string[]).includes(v);

/** Wait before the next try, after 1, 2, 3... failed tries: 1m, 5m, 30m, 2h, 6h, 24h, then give up. */
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 6 * 3_600_000, 24 * 3_600_000] as const;

/** When to try again after `tries` failed tries (null: no more tries, the delivery failed). */
export function nextAttemptAt(tries: number, now: Date): Date | null {
  const wait = RETRY_DELAYS_MS[tries - 1];
  return wait === undefined ? null : new Date(now.getTime() + wait);
}

/** At most this many endpoints per store and mode. */
export const MAX_ENDPOINTS = 5;

/** How old a signed request may be before the merchant should refuse it. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

/**
 * The event's id: the same for every endpoint and every retry, so a merchant can ignore an event
 * they already handled. Made from what the event is about (e.g. "TEST:payment.succeeded:<txn id>").
 */
export const eventIdFor = (key: string) => `evt_${sha256(key).slice(0, 24)}`;

export function signatureHeader(secret: string, body: string, t: number): string {
  return `t=${t},v1=${hmacSha256(secret, `${t}.${body}`)}`;
}

/** What a merchant's server should do with our header (also used by our tests and docs). */
export function verifySignature(secret: string, body: string, header: string, now: Date, toleranceSeconds = SIGNATURE_TOLERANCE_SECONDS): boolean {
  const parts = new Map<string, string>();
  for (const piece of header.split(',')) {
    const i = piece.indexOf('=');
    if (i > 0) parts.set(piece.slice(0, i).trim(), piece.slice(i + 1).trim());
  }
  const t = Number(parts.get('t'));
  const v1 = parts.get('v1');
  if (!Number.isInteger(t) || !v1) return false;
  if (Math.abs(now.getTime() / 1000 - t) > toleranceSeconds) return false;
  return safeEqual(v1, hmacSha256(secret, `${t}.${body}`));
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Is this a URL we can send events to? null = yes, else why not (shown to the merchant).
 * https only; http://localhost only while developing (allowLocal) and never for live events.
 * Private addresses are refused again when sending (safe-fetch), whatever the name says now.
 */
export function webhookUrlProblem(raw: string, opts: { live: boolean; allowLocal: boolean }): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return 'Enter a full address, starting with https://';
  }
  if (u.username || u.password) return "The address can't contain a user name or password.";
  if (u.protocol === 'https:') {
    if (opts.live && LOCAL_HOSTS.has(u.hostname)) return 'Live events must go to a public https address.';
    return null;
  }
  if (u.protocol === 'http:' && opts.allowLocal && !opts.live && LOCAL_HOSTS.has(u.hostname)) return null;
  return 'The address must start with https://';
}
```
