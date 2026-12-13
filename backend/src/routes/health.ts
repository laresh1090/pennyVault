import { Router } from 'express';
import { db } from '../db';
import { redis } from '../redis';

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
