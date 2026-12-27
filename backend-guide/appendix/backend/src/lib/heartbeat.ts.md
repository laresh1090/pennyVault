# backend/src/lib/heartbeat.ts

Copy this file to `project/backend/src/lib/heartbeat.ts`. 38 lines. Generated from the real code: do not edit here.

```ts
import os from 'node:os';
import { redis } from '../redis';
import { logger } from '../logger';

/*
 * The background worker says it is alive: every 30 seconds it writes the time to Redis. GET
 * /health/worker (routes/health.ts) reads it, so an outside uptime monitor can alert when no worker
 * has been heard from for 2 minutes (crashed, stuck, or never started).
 */

const KEY = 'worker:heartbeat';
const EVERY_MS = 30_000;
/** No heartbeat for this long = the worker is down. */
export const WORKER_STALE_MS = 2 * 60_000;

export interface Heartbeat {
  at: string;
  host: string;
  pid: number;
}

/** Start beating (the worker process, or the API when it runs the jobs itself). */
export function startHeartbeat(): () => void {
  const beat = () => {
    const h: Heartbeat = { at: new Date().toISOString(), host: os.hostname(), pid: process.pid };
    redis.set(KEY, JSON.stringify(h), 'EX', 600).catch((err: unknown) => logger.warn({ err }, '[worker] heartbeat not written'));
  };
  beat();
  const timer = setInterval(beat, EVERY_MS);
  timer.unref();
  return () => clearInterval(timer);
}

export async function lastHeartbeat(): Promise<Heartbeat | null> {
  const raw = await redis.get(KEY);
  return raw ? (JSON.parse(raw) as Heartbeat) : null;
}
```
