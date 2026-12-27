# backend/src/routes/webhooks/paystack.ts

Copy this file to `project/backend/src/routes/webhooks/paystack.ts`. 30 lines. Generated from the real code: do not edit here.

```ts
import express, { Router } from 'express';
import { notFound } from '../../lib/errors';
import { receivePaystackWebhook } from '../../services/paystack-events';

/**
 *   POST /webhooks/paystack/test   events signed with the test secret key
 *   POST /webhooks/paystack/live   events signed with the live secret key
 *
 * Set these URLs in the Paystack dashboard (Settings → API Keys & Webhooks). Mounted in app.ts
 * BEFORE express.json(): the signature covers the exact bytes Paystack sent.
 */
export const paystackWebhookRouter = Router();

paystackWebhookRouter.post('/:mode', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  const mode = req.params.mode === 'test' ? 'TEST' : req.params.mode === 'live' ? 'LIVE' : null;
  if (!mode) throw notFound('Webhook');
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const result = await receivePaystackWebhook(mode, raw, req.get('x-paystack-signature') ?? '');
  if (result === 'bad_signature') {
    req.log.warn({ mode }, 'paystack webhook with a bad signature');
    res.status(401).json({ error: { code: 'bad_signature', message: 'Signature check failed.' } });
    return;
  }
  if (result === 'bad_payload') {
    res.status(400).json({ error: { code: 'bad_payload', message: 'Not a Paystack event.' } });
    return;
  }
  res.status(200).json({ ok: true });
});
```
