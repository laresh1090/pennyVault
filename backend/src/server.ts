import { config } from './config';
import { buildApp } from './app';
import { logger } from './logger';
import { db } from './db';
import { redis } from './redis';

const app = buildApp();

const server = app.listen(config.PORT, () => {
  logger.info(`PennyVault API running at ${config.API_URL} (${config.NODE_ENV})`);
  if (!config.REDIS_URL) logger.warn('REDIS_URL is empty: sessions are kept in memory and reset when the server restarts');
  if (config.PAYSTACK_MOCK) logger.warn('PAYSTACK_MOCK=true: bank lookups and subaccounts are fake');
});

// Finish current requests, then close connections cleanly (hosting platforms send SIGTERM on deploy).
async function shutdown(signal: string) {
  logger.info(`${signal} received, shutting down`);
  server.close(async () => {
    await db.$disconnect();
    redis.disconnect();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
