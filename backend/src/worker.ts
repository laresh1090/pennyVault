/*
 * The background worker: runs queued jobs (Paystack events, emails). Its own process:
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
import { closeQueues, QUEUES, startWorkers } from './jobs/queue';

if (!config.REDIS_URL) {
  logger.error('REDIS_URL is empty: without Redis, jobs run inside the API and no worker is needed.');
  process.exit(1);
}

const workers = startWorkers();
logger.info(`PennyVault worker running (queues: ${QUEUES.join(', ')})`);

async function shutdown(signal: string) {
  logger.info(`${signal} received, finishing current jobs`);
  setTimeout(() => process.exit(1), 30_000).unref();
  await Promise.all(workers.map((w) => w.close()));
  await closeQueues();
  await db.$disconnect();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
