# backend/vitest.config.ts

Copy this file to `project/backend/vitest.config.ts`. 47 lines. Generated from the real code: do not edit here.

```ts
import { defineConfig } from 'vitest/config';
import { testDatabaseUrl } from './test/integration/test-db-url';

const integrationEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: testDatabaseUrl(),
  REDIS_URL: '', // in-memory Redis (ioredis-mock)
  PAYSTACK_MOCK: 'true',
  RESEND_API_KEY: '', // emails are only logged
  DISCOVERY_ALLOW_PRIVATE: 'true', // the demo shop runs on localhost
  WEBHOOKS_ALLOW_PRIVATE: 'true', // test webhook receivers run on localhost
};

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/lib/money.ts', 'src/lib/dates.ts', 'src/services/quote.ts', 'src/services/plan-state.ts', 'src/services/collections-rules.ts', 'src/lib/paylink.ts', 'src/services/portal-rules.ts', 'src/lib/pdf.ts', 'src/services/webhook-rules.ts', 'src/services/affiliate-math.ts', 'src/services/billing-rules.ts', 'src/services/affiliate-import-rules.ts'],
      thresholds: { lines: 100, functions: 100, branches: 100, statements: 100 },
      reporter: ['text', 'html'],
    },
    projects: [
      {
        test: {
          name: 'unit',
          include: ['test/unit/**/*.test.ts'],
          environment: 'node',
          env: { NODE_ENV: 'test' },
        },
      },
      {
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          environment: 'node',
          env: integrationEnv,
          globalSetup: ['test/integration/global-setup.ts'],
          // One shared database: run files one after another.
          fileParallelism: false,
          testTimeout: 20_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
});
```
