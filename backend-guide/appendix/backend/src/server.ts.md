# backend/src/server.ts

Copy this file to `project/backend/src/server.ts`. 50 lines. Generated from the real code: do not edit here.

```ts
import { config } from './config';
import { buildApp } from './app';
import { logger } from './logger';
import { db } from './db';
import { redis } from './redis';
import { closeQueues, scheduleRepeatingJobs, startWorkers } from './jobs/queue';
import { flushMonitoring, initMonitoring } from './lib/monitoring';
import { startHeartbeat } from './lib/heartbeat';

void initMonitoring('api');

const app = buildApp();

const server = app.listen(config.PORT, () => {
  logger.info(`PennyVault API running at ${config.API_URL} (${config.NODE_ENV})`);
  if (!config.REDIS_URL) logger.warn('REDIS_URL is empty: sessions are kept in memory and reset when the server restarts');
  if (config.PAYSTACK_MOCK) logger.warn('PAYSTACK_MOCK=true: bank lookups, subaccounts and payments are fake');
  if (!config.REDIS_URL) logger.warn('No Redis: background jobs run inside the API, without retries');
});

// The API sits behind a proxy (Next.js in dev, a load balancer in production) that reuses idle
// connections. Node closes them after 5s by default, so the proxy sometimes sends a request down a
// socket we just closed and gets ECONNRESET. Keep idle sockets longer than the proxy does.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

// Development convenience: run the job worker in this process (production runs `npm run worker`).
const workers = config.WORKER_IN_API && config.REDIS_URL ? startWorkers() : [];
if (workers.length) {
  logger.info('Job worker running inside the API (WORKER_IN_API=true)');
  startHeartbeat();
  scheduleRepeatingJobs().catch((err) => logger.error({ err }, '[jobs] could not schedule the repeating jobs'));
}

// Finish current requests, then close connections cleanly (hosting platforms send SIGTERM on deploy).
async function shutdown(signal: string) {
  logger.info(`${signal} received, shutting down`);
  server.close(async () => {
    await Promise.all(workers.map((w) => w.close()));
    await closeQueues();
    await flushMonitoring();
    await db.$disconnect();
    redis.disconnect();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
```
