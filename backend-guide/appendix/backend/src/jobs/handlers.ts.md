# backend/src/jobs/handlers.ts

Copy this file to `project/backend/src/jobs/handlers.ts`. 64 lines. Generated from the real code: do not edit here.

```ts
/*
 * Which function runs each background job. Imported once by the app (src/app.ts, so jobs can
 * run inline without Redis) and by the worker (src/worker.ts).
 */

import { registerHandler } from './queue';
import { processPaystackEvent } from '../services/paystack-events';
import { sendNotification } from '../services/notifications';
import { deliverWebhook, runWebhookRetries } from '../services/merchant-webhooks';
import { runCleanup, runReconciliation } from '../services/reconciliation';
import { releaseHeldCommissions } from '../services/referrals';
import { runPayoutChecks, runPayoutDay, sendPayoutTransfers } from '../services/affiliate-payouts';
import { runBillingDay } from '../services/billing';
import { chargeInstallment, expireSessions, runCollections, runOverdue, runReminders, runRetries, warnExpiringCards } from '../services/collections';

registerHandler('paystack.event', ({ eventId }) => processPaystackEvent(eventId));
registerHandler('notify.send', ({ notificationId }) => sendNotification(notificationId));
registerHandler('charge.installment', async ({ installmentId }) => {
  await chargeInstallment(installmentId);
});
registerHandler('collections.daily', async () => {
  await runCollections();
});
registerHandler('charges.retry', async () => {
  await runRetries();
});
registerHandler('overdue.daily', async () => {
  await runOverdue();
});
registerHandler('reminders.daily', async () => {
  await runReminders();
});
registerHandler('sessions.expire', async () => {
  await expireSessions();
});
registerHandler('cards.expiring', async () => {
  await warnExpiringCards();
});
registerHandler('webhook.deliver', async ({ deliveryId }) => {
  await deliverWebhook(deliveryId);
});
registerHandler('webhooks.retry', async () => {
  await runWebhookRetries();
});
registerHandler('reconcile.daily', async () => {
  await runReconciliation();
});
registerHandler('cleanup.daily', async () => {
  await runCleanup();
});
registerHandler('commissions.release', async () => {
  await releaseHeldCommissions();
});
registerHandler('payouts.daily', async () => {
  await runPayoutDay();
});
registerHandler('payouts.send', ({ payoutId }) => sendPayoutTransfers(payoutId));
registerHandler('payouts.check', async () => {
  await runPayoutChecks();
});
registerHandler('billing.daily', async () => {
  await runBillingDay();
});
```
