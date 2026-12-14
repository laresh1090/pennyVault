/*
 * Which function runs each background job. Imported once by the app (src/app.ts, so jobs can
 * run inline without Redis) and by the worker (src/worker.ts).
 */

import { registerHandler } from './queue';
import { processPaystackEvent } from '../services/paystack-events';
import { sendNotification } from '../services/notifications';

registerHandler('paystack.event', ({ eventId }) => processPaystackEvent(eventId));
registerHandler('notify.send', ({ notificationId }) => sendNotification(notificationId));
