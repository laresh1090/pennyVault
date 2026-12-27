# backend/src/lib/monitoring.ts

Copy this file to `project/backend/src/lib/monitoring.ts`. 45 lines. Generated from the real code: do not edit here.

```ts
/*
 * Error reporting to Sentry, only when SENTRY_DSN is set (the SDK isn't even loaded otherwise).
 * We send the error and a few labels (path, job name), never request bodies, cookies or
 * personal data: sendDefaultPii is off.
 */

import { config } from '../config';
import { logger } from '../logger';

interface Reporter {
  captureException: (err: unknown, hint?: { extra?: Record<string, unknown>; tags?: Record<string, string> }) => unknown;
  flush: (timeoutMs?: number) => Promise<boolean>;
}

let reporter: Reporter | null = null;

export async function initMonitoring(service: 'api' | 'worker'): Promise<void> {
  if (!config.SENTRY_DSN) return;
  const Sentry = await import('@sentry/node');
  Sentry.init({
    dsn: config.SENTRY_DSN,
    environment: config.NODE_ENV,
    sendDefaultPii: false,
    tracesSampleRate: 0,
    initialScope: { tags: { service } },
  });
  reporter = Sentry;
  logger.info(`Error reporting on (Sentry, ${service})`);
}

/** Report an unexpected error. Never throws. */
export function reportError(err: unknown, extra?: Record<string, unknown>): void {
  if (!reporter) return;
  try {
    reporter.captureException(err, { extra });
  } catch {
    /* reporting must never break the app */
  }
}

/** Send what's queued before the process exits. */
export async function flushMonitoring(): Promise<void> {
  if (reporter) await reporter.flush(2000).catch(() => false);
}
```
