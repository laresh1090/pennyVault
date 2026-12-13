import { Redis } from 'ioredis';
import { config } from './config';

/**
 * Sessions, rate limits and one-time link tokens live in Redis.
 * With REDIS_URL empty (development/test only, enforced in config.ts) we use an
 * in-memory imitation instead, so the API runs without Docker. Data is lost on restart,
 * so you'll need to sign in again after the dev server reloads.
 */
export function createRedis(): Redis {
  if (!config.REDIS_URL) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const RedisMock = require('ioredis-mock') as typeof Redis;
    return new RedisMock();
  }
  // BullMQ (added in a later chapter) requires maxRetriesPerRequest: null on its connections.
  const client = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  client.on('error', (err) => console.error('[redis]', err.message));
  return client;
}

// Shared connection for sessions, rate limits and small caches.
export const redis = createRedis();
