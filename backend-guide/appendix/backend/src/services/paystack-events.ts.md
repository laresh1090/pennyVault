# backend/src/services/paystack-events.ts

Copy this file to `project/backend/src/services/paystack-events.ts`. 95 lines. Generated from the real code: do not edit here.

```ts
/*
 * Paystack webhooks: receive (fast, in the request) and process (in the worker).
 *
 * Receiving: check the signature against the RAW body, store the event once (WebhookEventIn has a
 * unique dedupeKey, so Paystack's retries are ignored), queue it, answer 200. Paystack retries if
 * we are slow, so no real work happens here.
 *
 * Processing (the worker):
 *   charge.success / charge.failed → confirmPayment, which asks Paystack again (verify) before
 *     trusting anything: first payments make the plan, monthly ones mark the installment paid,
 *     a failed automatic charge schedules its retry.
 *     References starting "pvsub_" are PennyVault's own billing of stores (billing.ts).
 *   refund.processed / refund.failed → settleRefund (a failed refund is undone and the store told).
 * Other events are stored and marked processed.
 */

import type { Mode } from '@prisma/client';
import { db, isUniqueError, toJson } from '../db';
import { logger } from '../logger';
import { validWebhookSignature } from '../lib/paystack';
import { enqueue } from '../jobs/queue';
import { confirmPayment, withoutSecrets } from './payments';
import { settleRefund } from './plan-actions';
import { settleByReference } from './billing';

export type ReceiveResult = 'queued' | 'duplicate' | 'bad_signature' | 'bad_payload';

interface PaystackEvent {
  event: string;
  data: { id?: number | string; reference?: string; authorization?: unknown } & Record<string, unknown>;
}

export async function receivePaystackWebhook(mode: Mode, raw: Buffer, signature: string): Promise<ReceiveResult> {
  if (!signature || !validWebhookSignature(mode, raw, signature)) return 'bad_signature';

  let payload: PaystackEvent;
  try {
    payload = JSON.parse(raw.toString('utf8')) as PaystackEvent;
  } catch {
    return 'bad_payload';
  }
  if (!payload || typeof payload.event !== 'string' || !payload.data || typeof payload.data !== 'object') return 'bad_payload';

  const ref = payload.data.id ?? payload.data.reference ?? '';
  const dedupeKey = `${mode}:${payload.event}:${ref}`.slice(0, 300);
  let id: string;
  try {
    const row = await db.webhookEventIn.create({
      // The card's reusable code is a secret: never stored from a webhook.
      data: { mode, dedupeKey, event: payload.event, payload: toJson({ ...payload, data: withoutSecrets(payload.data) }) },
    });
    id = row.id;
  } catch (e) {
    if (isUniqueError(e)) return 'duplicate';
    throw e;
  }
  await enqueue('paystack.event', { eventId: id }, `evt-${id}`);
  return 'queued';
}

/** The `paystack.event` job. Throws to be retried; records the last error on the event. */
export async function processPaystackEvent(eventId: string): Promise<void> {
  const ev = await db.webhookEventIn.findUnique({ where: { id: eventId } });
  if (!ev || ev.processedAt) return;
  try {
    const payload = ev.payload as unknown as PaystackEvent;
    if (ev.event === 'charge.success' || ev.event === 'charge.failed') {
      const reference = String(payload.data?.reference ?? '');
      if (reference.startsWith('pvsub_')) {
        // PennyVault's own billing (a store's Affiliates subscription)
        const r = await settleByReference(ev.mode, reference);
        if (r === 'pending') throw new Error('Paystack does not show this subscription payment as finished yet');
        logger.info({ reference, outcome: r }, `paystack ${ev.event} handled (billing)`);
      } else if (reference.startsWith('pv_')) {
        const r = await confirmPayment(ev.mode, reference);
        // Paystack sent the event but verify doesn't agree yet: try again later.
        if (r.outcome === 'pending') throw new Error(`Paystack does not show this payment as ${ev.event === 'charge.success' ? 'successful' : 'failed'} yet`);
        logger.info({ reference, outcome: r.outcome }, `paystack ${ev.event} handled`);
      }
    } else if (ev.event === 'refund.processed' || ev.event === 'refund.failed') {
      const d = payload.data as { id?: unknown; transaction_reference?: unknown; transaction?: { reference?: unknown } };
      const reference = String(d.transaction_reference ?? d.transaction?.reference ?? '');
      if (reference.startsWith('pv_') && d.id != null) {
        const r = await settleRefund(ev.mode, { reference, refundId: String(d.id), outcome: ev.event === 'refund.processed' ? 'processed' : 'failed' });
        logger.info({ reference, outcome: r }, `paystack ${ev.event} handled`);
      }
    }
    await db.webhookEventIn.update({ where: { id: ev.id }, data: { processedAt: new Date(), error: null } });
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await db.webhookEventIn.update({ where: { id: ev.id }, data: { error: error.slice(0, 1000) } });
    throw err;
  }
}
```
