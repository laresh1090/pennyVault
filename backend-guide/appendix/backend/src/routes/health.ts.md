# backend/src/routes/health.ts

Copy this file to `project/backend/src/routes/health.ts`. 50 lines. Generated from the real code: do not edit here.

```ts
import { Router } from 'express';
import { db } from '../db';
import { redis } from '../redis';
import { lastHeartbeat, WORKER_STALE_MS } from '../lib/heartbeat';
import { queueCounts, queueEnabled } from '../jobs/queue';

export const healthRouter = Router();

// Used by your hosting provider and uptime monitor to know the API is alive.
healthRouter.get('/', async (_req, res) => {
  const checks = { database: false, redis: false };
  try {
    await db.$queryRaw`SELECT 1`;
    checks.database = true;
  } catch {
    /* stays false */
  }
  try {
    checks.redis = (await redis.ping()) === 'PONG';
  } catch {
    /* stays false */
  }
  const ok = checks.database && checks.redis;
  res.status(ok ? 200 : 503).json({ ok, ...checks, time: new Date().toISOString() });
});

/**
 * Is a background worker running? 503 when none has written its heartbeat for 2 minutes (point an
 * uptime monitor here as well as at /health). Also shows how many jobs wait and failed per queue.
 * Without Redis there is no worker: jobs run inside the API, so this is always ok.
 */
healthRouter.get('/worker', async (_req, res) => {
  if (!queueEnabled()) {
    res.json({ ok: true, worker: 'inline', time: new Date().toISOString() });
    return;
  }
  let beat = null;
  let queues: Awaited<ReturnType<typeof queueCounts>> = null;
  try {
    [beat, queues] = await Promise.all([lastHeartbeat(), queueCounts()]);
  } catch {
    /* Redis down: reported as not ok below */
  }
  const ageMs = beat ? Date.now() - new Date(beat.at).getTime() : null;
  const ok = ageMs !== null && ageMs < WORKER_STALE_MS;
  const waiting = queues ? Object.values(queues).reduce((n, q) => n + (q.waiting ?? 0), 0) : null;
  const failed = queues ? Object.values(queues).reduce((n, q) => n + (q.failed ?? 0), 0) : null;
  res.status(ok ? 200 : 503).json({ ok, lastSeen: beat?.at ?? null, secondsAgo: ageMs === null ? null : Math.round(ageMs / 1000), host: beat?.host ?? null, waiting, failed, time: new Date().toISOString() });
});
```
