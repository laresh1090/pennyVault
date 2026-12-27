# backend/src/lib/ratelimit.ts

Copy this file to `project/backend/src/lib/ratelimit.ts`. 24 lines. Generated from the real code: do not edit here.

```ts
import type { RequestHandler } from 'express';
import { redis } from '../redis';
import { tooMany } from './errors';

/** Throws 429 if `key` has been used more than `limit` times in `windowSeconds`. */
export async function rateLimit(key: string, limit: number, windowSeconds: number): Promise<void> {
  const k = `rl:${key}`;
  const count = await redis.incr(k);
  if (count === 1) await redis.expire(k, windowSeconds);
  if (count > limit) throw tooMany();
}

export async function resetRateLimit(key: string): Promise<void> {
  await redis.del(`rl:${key}`);
}

/** Middleware version: limit by visitor IP. */
export function limitByIp(name: string, limit: number, windowSeconds: number): RequestHandler {
  return async (req, _res, next) => {
    await rateLimit(`${name}:${req.ip}`, limit, windowSeconds);
    next();
  };
}
```
