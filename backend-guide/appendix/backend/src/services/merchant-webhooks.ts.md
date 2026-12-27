# backend/src/services/merchant-webhooks.ts

Copy this file to `project/backend/src/services/merchant-webhooks.ts`. 263 lines. Generated from the real code: do not edit here.

```ts
/*
 * Webhooks to merchants: when something happens to a plan, we POST a signed JSON event to every
 * address ("endpoint") the store added for that mode and that event.
 *
 *   emitEvent()       an event happened: one WebhookDelivery row per endpoint, then a
 *                     webhook.deliver job each. Safe to call twice: the event id is made from what
 *                     happened, and (endpoint, event id) is unique, so nothing is sent twice.
 *   deliverWebhook()  the job: claim the row, POST, record the answer. A failure is tried again
 *                     after 1m, 5m, 30m, 2h, 6h and 24h (webhook-rules.ts), then marked failed.
 *   runWebhookRetries() every minute: queue the deliveries whose next try has come. The retry
 *                     time lives in the database, so retries survive a restart or a lost queue.
 *
 * Any 2xx answer counts as delivered. The merchant should answer quickly and do slow work later.
 */

import type { Mode, Prisma, Transaction, WebhookDelivery, WebhookEndpoint } from '@prisma/client';
import { db, toJson } from '../db';
import { config } from '../config';
import { logger } from '../logger';
import { decrypt, randomString } from '../lib/crypto';
import { FetchBlocked, postJson } from '../lib/safe-fetch';
import { enqueue } from '../jobs/queue';
import { apiPayment, apiPlan, apiPlanInclude } from './api-views';
import { eventIdFor, nextAttemptAt, signatureHeader, TEST_EVENT, type WebhookEvent } from './webhook-rules';

export const newWebhookSecret = () => `whsec_${randomString(32)}`;

/** While a delivery is being sent: if the sender dies, the retry run picks it up after this. */
const LEASE_MS = 15 * 60_000;

// ---------------------------------------------------------------- creating events

interface EventInput {
  merchantId: string;
  mode: Mode;
  type: WebhookEvent;
  /** what the event is about, unique per event: "payment.succeeded:<txn id>" */
  key: string;
  /** built only if some endpoint wants the event */
  data: () => Promise<Record<string, unknown>>;
}

/** Record and queue an event for every endpoint that wants it. Never throws. */
export async function emitEvent(e: EventInput): Promise<void> {
  try {
    const endpoints = await db.webhookEndpoint.findMany({ where: { merchantId: e.merchantId, mode: e.mode, active: true } });
    const targets = endpoints.filter((ep) => !ep.events.length || ep.events.includes(e.type));
    if (!targets.length) return;
    const id = eventIdFor(`${e.mode}:${e.key}`);
    const payload = toJson({ id, object: 'event', type: e.type, created: new Date().toISOString(), mode: e.mode === 'LIVE' ? 'live' : 'test', data: await e.data() });
    for (const ep of targets) {
      const made = await db.webhookDelivery
        .create({ data: { endpointId: ep.id, eventId: id, event: e.type, payload, nextAttemptAt: new Date() } })
        .catch((err: { code?: string }) => {
          if (err.code === 'P2002') return null; // this event was already recorded for this endpoint
          throw err;
        });
      if (made) await enqueue('webhook.deliver', { deliveryId: made.id }, `wh-${made.id}-1`);
    }
  } catch (err) {
    logger.error({ err, type: e.type, key: e.key }, 'merchant webhook event could not be recorded');
  }
}

const loadApiPlan = async (planId: string) => apiPlan(await db.plan.findUniqueOrThrow({ where: { id: planId }, include: apiPlanInclude }));

/** A plan event (plan.created, plan.completed...): the plan as GET /v1/plans/:id shows it. */
export function emitPlanEvent(type: WebhookEvent, plan: { id: string; merchantId: string; mode: Mode }, opts: { key?: string; extra?: Record<string, unknown> } = {}) {
  return emitEvent({
    merchantId: plan.merchantId,
    mode: plan.mode,
    type,
    key: `${type}:${opts.key ?? plan.id}`,
    data: async () => ({ plan: await loadApiPlan(plan.id), ...opts.extra }),
  });
}

/**
 * A payment event (payment.succeeded, payment.failed, payment.refunded...): the payment and its
 * plan. A first payment that never went through has no plan yet: then `plan` is null and
 * `checkout` says which checkout (and your merchantRef) it was for. `opts.key` tells apart several
 * events of one type about the same payment (one per refund); `opts.extra` is added to data.
 */
export function emitPaymentEvent(
  type: WebhookEvent,
  txn: Pick<Transaction, 'id' | 'merchantId' | 'mode' | 'planId'> & { checkoutId?: string | null },
  opts: { key?: string; extra?: Record<string, unknown> } = {},
) {
  if (!txn.planId && !txn.checkoutId) return Promise.resolve();
  const planId = txn.planId;
  return emitEvent({
    merchantId: txn.merchantId,
    mode: txn.mode,
    type,
    key: `${type}:${opts.key ?? txn.id}`,
    data: async () => {
      const x = await db.transaction.findUniqueOrThrow({ where: { id: txn.id }, include: { installment: { select: { sequence: true } } } });
      const payment = apiPayment(x, x.installment?.sequence ?? null, x.currency);
      if (planId) {
        const plan = await db.plan.findUniqueOrThrow({ where: { id: planId }, include: apiPlanInclude });
        return { payment, plan: apiPlan(plan), ...opts.extra };
      }
      const c = x.checkoutId ? await db.checkoutSession.findUnique({ where: { id: x.checkoutId }, select: { id: true, merchantRef: true, itemName: true, status: true } }) : null;
      return { payment, plan: null, checkout: c ? { id: c.id, merchantRef: c.merchantRef, item: c.itemName, status: c.status } : null, ...opts.extra };
    },
  });
}

// ---------------------------------------------------------------- sending

const BLOCKED_TEXT: Record<FetchBlocked['reason'], string> = {
  bad_url: 'The address is not valid.',
  not_allowed_domain: 'The address is not allowed.',
  insecure: 'The address must use https.',
  private_address: 'The address points to a private network.',
  dns_failed: 'The address could not be found (DNS).',
  too_many_redirects: 'Too many redirects.',
  timeout: 'No answer within 10 seconds.',
  too_large: 'The answer was too large.',
  not_html: 'Unexpected answer.',
  http_error: 'The server answered with an error.',
  network: 'Could not connect.',
};

export interface Attempt {
  ok: boolean;
  status: number | null;
  error: string | null;
  durationMs: number;
}

/** POST one event to one endpoint, signed. */
async function send(ep: WebhookEndpoint, d: Pick<WebhookDelivery, 'id' | 'eventId' | 'event' | 'payload'>, now = new Date()): Promise<Attempt> {
  const body = JSON.stringify(d.payload);
  const headers = {
    'User-Agent': 'PennyVault-Webhooks/1.0',
    'X-PennyVault-Event': d.event,
    'X-PennyVault-Event-Id': d.eventId,
    'X-PennyVault-Delivery': d.id,
    'X-PennyVault-Signature': signatureHeader(decrypt(ep.secretEnc), body, Math.floor(now.getTime() / 1000)),
  };
  const started = Date.now();
  try {
    const r = await postJson(ep.url, body, headers, { allowPrivate: config.WEBHOOKS_ALLOW_PRIVATE && ep.mode === 'TEST' });
    const ok = r.status >= 200 && r.status < 300;
    const said = r.body.trim().replace(/\s+/g, ' ').slice(0, 200);
    return { ok, status: r.status, error: ok ? null : `Answered ${r.status}${said ? `: ${said}` : ''}`, durationMs: Date.now() - started };
  } catch (err) {
    const error = err instanceof FetchBlocked ? BLOCKED_TEXT[err.reason] : 'Could not connect.';
    return { ok: false, status: null, error, durationMs: Date.now() - started };
  }
}

/**
 * The webhook.deliver job. `retry: false` (the "send test" button): one try, no retries.
 * Safe to run twice: the row is claimed by its try count, so one try is sent once.
 */
export async function deliverWebhook(deliveryId: string, opts: { retry?: boolean } = {}): Promise<Attempt | null> {
  const d = await db.webhookDelivery.findUnique({ where: { id: deliveryId }, include: { endpoint: true } });
  if (!d || d.status !== 'pending') return null;
  const now = new Date();
  const claimed = await db.webhookDelivery.updateMany({
    where: { id: d.id, status: 'pending', attempt: d.attempt },
    data: { attempt: d.attempt + 1, nextAttemptAt: new Date(now.getTime() + LEASE_MS) },
  });
  if (!claimed.count) return null; // another worker has this try
  const tries = d.attempt + 1;

  if (!d.endpoint.active) {
    await db.webhookDelivery.update({ where: { id: d.id }, data: { status: 'failed', nextAttemptAt: null, lastError: 'The endpoint is turned off.' } });
    return null;
  }

  const a = await send(d.endpoint, d, now);
  const next = a.ok || opts.retry === false ? null : nextAttemptAt(tries, new Date());
  await db.webhookDelivery.update({
    where: { id: d.id },
    data: {
      status: a.ok ? 'delivered' : next ? 'pending' : 'failed',
      responseCode: a.status,
      lastError: a.error,
      durationMs: a.durationMs,
      nextAttemptAt: next,
      deliveredAt: a.ok ? new Date() : null,
    },
  });
  if (!a.ok) logger.warn({ deliveryId: d.id, event: d.event, tries, error: a.error, next }, 'merchant webhook not delivered');
  return a;
}

/** Every minute: queue the deliveries whose next try has come. */
export async function runWebhookRetries(now: Date = new Date()): Promise<{ queued: number }> {
  const due = await db.webhookDelivery.findMany({
    where: { status: 'pending', nextAttemptAt: { lte: now } },
    orderBy: { nextAttemptAt: 'asc' },
    take: 200,
    select: { id: true, attempt: true },
  });
  for (const d of due) await enqueue('webhook.deliver', { deliveryId: d.id }, `wh-${d.id}-${d.attempt + 1}`);
  return { queued: due.length };
}

// ---------------------------------------------------------------- dashboard actions

/** "Send test": a webhook.test event, sent now, once. */
export async function sendTestEvent(ep: WebhookEndpoint) {
  const id = `evt_test_${randomString(20)}`;
  const d = await db.webhookDelivery.create({
    data: {
      endpointId: ep.id,
      eventId: id,
      event: TEST_EVENT,
      payload: toJson({
        id,
        object: 'event',
        type: TEST_EVENT,
        created: new Date().toISOString(),
        mode: ep.mode === 'LIVE' ? 'live' : 'test',
        data: { message: 'This is a test event from PennyVault. If you can read this, your endpoint works.' },
      }),
    },
  });
  await deliverWebhook(d.id, { retry: false });
  return db.webhookDelivery.findUniqueOrThrow({ where: { id: d.id } });
}

/** Send a delivery again now (from the delivery log). Its retries start over from where they were. */
export async function redeliver(d: WebhookDelivery) {
  await db.webhookDelivery.update({ where: { id: d.id }, data: { status: 'pending', nextAttemptAt: new Date() } });
  await deliverWebhook(d.id, { retry: d.event !== TEST_EVENT });
  return db.webhookDelivery.findUniqueOrThrow({ where: { id: d.id } });
}

export function endpointView(ep: WebhookEndpoint, stats?: { lastStatus: string | null; lastAt: Date | null; failing: number }) {
  return {
    id: ep.id,
    url: ep.url,
    description: ep.description,
    events: ep.events,
    active: ep.active,
    createdAt: ep.createdAt,
    updatedAt: ep.updatedAt,
    ...(stats ? { last: stats.lastAt ? { status: stats.lastStatus, at: stats.lastAt } : null, failing: stats.failing } : {}),
  };
}

export function deliveryView(d: WebhookDelivery, withPayload = false) {
  return {
    id: d.id,
    eventId: d.eventId,
    event: d.event,
    status: d.status,
    attempts: d.attempt,
    responseCode: d.responseCode,
    error: d.lastError,
    durationMs: d.durationMs,
    nextAttemptAt: d.status === 'pending' ? d.nextAttemptAt : null,
    deliveredAt: d.deliveredAt,
    createdAt: d.createdAt,
    ...(withPayload ? { payload: d.payload as Prisma.JsonValue } : {}),
  };
}
```
