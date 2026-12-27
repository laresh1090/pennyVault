# backend/src/worker.ts

Copy this file to `project/backend/src/worker.ts`. 42 lines. Generated from the real code: do not edit here.

```ts
/*
 * The background worker: runs queued jobs (Paystack events, emails, card charges) and the
 * repeating collections jobs (overdue, charges, retries, reminders...). Its own process:
 *
 *   npm run worker        (production: node dist/worker.js)
 *   npm run worker:dev    (development, restarts on save)
 *
 * Needs REDIS_URL. Start as many copies as you like: BullMQ hands each job to one of them.
 */

import { config } from './config';
import { logger } from './logger';
import { db } from './db';
import './jobs/handlers';
import { closeQueues, QUEUES, scheduleRepeatingJobs, startWorkers } from './jobs/queue';
import { flushMonitoring, initMonitoring } from './lib/monitoring';
import { startHeartbeat } from './lib/heartbeat';

if (!config.REDIS_URL) {
  logger.error('REDIS_URL is empty: without Redis, jobs run inside the API and no worker is needed.');
  process.exit(1);
}

void initMonitoring('worker');
const workers = startWorkers();
const stopHeartbeat = startHeartbeat();
logger.info(`PennyVault worker running (queues: ${QUEUES.join(', ')})`);
scheduleRepeatingJobs().catch((err) => logger.error({ err }, '[jobs] could not schedule the repeating jobs'));

async function shutdown(signal: string) {
  logger.info(`${signal} received, finishing current jobs`);
  setTimeout(() => process.exit(1), 30_000).unref();
  stopHeartbeat();
  await Promise.all(workers.map((w) => w.close()));
  await closeQueues();
  await flushMonitoring();
  await db.$disconnect();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
```
