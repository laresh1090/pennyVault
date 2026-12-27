# backend/test/integration/test-db-url.ts

Copy this file to `project/backend/test/integration/test-db-url.ts`. 16 lines. Generated from the real code: do not edit here.

```ts
import { config as loadEnv } from 'dotenv';

/**
 * Integration tests use their own database, never the development one: TEST_DATABASE_URL, or
 * DATABASE_URL with the database name changed to <name>_test.
 */
export function testDatabaseUrl(): string {
  loadEnv();
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  const dev = process.env.DATABASE_URL;
  if (!dev) return '';
  const url = new URL(dev);
  url.pathname = `${url.pathname.replace(/^\//, '').replace(/_test$/, '')}_test`;
  return url.toString();
}
```
