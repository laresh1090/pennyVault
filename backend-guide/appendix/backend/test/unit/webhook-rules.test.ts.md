# backend/test/unit/webhook-rules.test.ts

Copy this file to `project/backend/test/unit/webhook-rules.test.ts`. 121 lines. Generated from the real code: do not edit here.

```ts
import { describe, expect, it } from 'vitest';
import { hmacSha256 } from '../../src/lib/crypto';
import { FetchBlocked, postJson } from '../../src/lib/safe-fetch';
import {
  eventIdFor,
  isWebhookEvent,
  nextAttemptAt,
  RETRY_DELAYS_MS,
  signatureHeader,
  verifySignature,
  WEBHOOK_EVENTS,
  webhookUrlProblem,
} from '../../src/services/webhook-rules';

const NOW = new Date('2026-12-15T10:00:00Z');
const T = Math.floor(NOW.getTime() / 1000);
const SECRET = 'whsec_test_secret_123';
const BODY = '{"id":"evt_1","type":"plan.created"}';

describe('events', () => {
  it('knows every event (plans, affiliates, payouts), nothing else', () => {
    expect(WEBHOOK_EVENTS).toHaveLength(20);
    expect(isWebhookEvent('payout.paid')).toBe(true);
    expect(isWebhookEvent('payout.failed')).toBe(true);
    expect(isWebhookEvent('payment.refunded')).toBe(true);
    expect(isWebhookEvent('plan.written_off')).toBe(true);
    expect(isWebhookEvent('plan.paid_off')).toBe(true);
    expect(isWebhookEvent('webhook.test')).toBe(false);
    expect(isWebhookEvent('plan.deleted')).toBe(false);
  });

  it('gives one event one id, whoever asks and however often', () => {
    const id = eventIdFor('TEST:payment.succeeded:txn_1');
    expect(id).toMatch(/^evt_[a-f0-9]{24}$/);
    expect(eventIdFor('TEST:payment.succeeded:txn_1')).toBe(id);
    expect(eventIdFor('LIVE:payment.succeeded:txn_1')).not.toBe(id);
  });
});

describe('retries', () => {
  it('waits 1m, 5m, 30m, 2h, 6h, 24h, then gives up', () => {
    const waits = [1, 2, 3, 4, 5, 6].map((tries) => (nextAttemptAt(tries, NOW)!.getTime() - NOW.getTime()) / 60_000);
    expect(waits).toEqual([1, 5, 30, 120, 360, 1440]);
    expect(nextAttemptAt(7, NOW)).toBeNull();
    expect(RETRY_DELAYS_MS).toHaveLength(6);
  });
});

describe('signatures', () => {
  it('signs "<t>.<body>" with the secret, and the merchant can check it', () => {
    const header = signatureHeader(SECRET, BODY, T);
    expect(header).toBe(`t=${T},v1=${hmacSha256(SECRET, `${T}.${BODY}`)}`);
    expect(verifySignature(SECRET, BODY, header, NOW)).toBe(true);
    // spaces after commas are fine
    expect(verifySignature(SECRET, BODY, header.replace(',', ', '), NOW)).toBe(true);
  });

  it('refuses a changed body, another secret, an old or future time, or a broken header', () => {
    const header = signatureHeader(SECRET, BODY, T);
    expect(verifySignature(SECRET, BODY.replace('created', 'cancelled'), header, NOW)).toBe(false);
    expect(verifySignature('whsec_other', BODY, header, NOW)).toBe(false);
    expect(verifySignature(SECRET, BODY, header, new Date(NOW.getTime() + 301_000))).toBe(false);
    expect(verifySignature(SECRET, BODY, header, new Date(NOW.getTime() - 301_000))).toBe(false);
    expect(verifySignature(SECRET, BODY, header, new Date(NOW.getTime() + 299_000))).toBe(true);
    expect(verifySignature(SECRET, BODY, `v1=${hmacSha256(SECRET, `${T}.${BODY}`)}`, NOW)).toBe(false);
    expect(verifySignature(SECRET, BODY, `t=${T}`, NOW)).toBe(false);
    expect(verifySignature(SECRET, BODY, 'garbage', NOW)).toBe(false);
    expect(verifySignature(SECRET, BODY, `t=abc,v1=00`, NOW)).toBe(false);
  });
});

describe('endpoint addresses', () => {
  const test = { live: false, allowLocal: false };
  it('takes public https addresses', () => {
    expect(webhookUrlProblem('https://shop.com/pennyvault/hooks', test)).toBeNull();
    expect(webhookUrlProblem('https://shop.com/hooks', { live: true, allowLocal: true })).toBeNull();
  });

  it('refuses anything else', () => {
    expect(webhookUrlProblem('shop.com/hooks', test)).toMatch(/full address/);
    expect(webhookUrlProblem('http://shop.com/hooks', test)).toMatch(/https/);
    expect(webhookUrlProblem('ftp://shop.com/hooks', test)).toMatch(/https/);
    expect(webhookUrlProblem('https://user:pw@shop.com/hooks', test)).toMatch(/password/);
    expect(webhookUrlProblem('http://localhost:4242/hooks', test)).toMatch(/https/);
  });

  it('takes http://localhost only while developing, and never for live events', () => {
    const dev = { live: false, allowLocal: true };
    expect(webhookUrlProblem('http://localhost:4242/hooks', dev)).toBeNull();
    expect(webhookUrlProblem('http://127.0.0.1:4242/hooks', dev)).toBeNull();
    expect(webhookUrlProblem('http://shop.com/hooks', dev)).toMatch(/https/);
    expect(webhookUrlProblem('http://localhost:4242/hooks', { live: true, allowLocal: true })).toMatch(/https/);
    expect(webhookUrlProblem('https://localhost/hooks', { live: true, allowLocal: true })).toMatch(/public/);
  });
});

describe('postJson (sending to a merchant)', () => {
  const blocked = async (p: Promise<unknown>) => {
    const e = await p.then(
      () => null,
      (err: unknown) => err,
    );
    expect(e).toBeInstanceOf(FetchBlocked);
    return (e as FetchBlocked).reason;
  };

  it('never sends to a private address, whatever the name', async () => {
    const resolve = async () => ['10.0.0.5'];
    expect(await blocked(postJson('https://hooks.shop.com/x', '{}', {}, { resolve }))).toBe('private_address');
    expect(await blocked(postJson('https://169.254.169.254/latest', '{}', {}))).toBe('private_address');
  });

  it('refuses http (except localhost while developing), odd schemes and passwords', async () => {
    expect(await blocked(postJson('http://shop.com/x', '{}', {}))).toBe('insecure');
    expect(await blocked(postJson('http://localhost:1/x', '{}', {}))).toBe('insecure');
    expect(await blocked(postJson('ftp://shop.com/x', '{}', {}))).toBe('bad_url');
    expect(await blocked(postJson('https://a:b@shop.com/x', '{}', {}))).toBe('bad_url');
    expect(await blocked(postJson('not a url', '{}', {}))).toBe('bad_url');
  });
});
```
