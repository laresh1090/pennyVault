# backend/test/integration/global-setup.ts

Copy this file to `project/backend/test/integration/global-setup.ts`. 17 lines. Generated from the real code: do not edit here.

```ts
import { execSync } from 'node:child_process';
import { testDatabaseUrl } from './test-db-url';

/**
 * Bring the test database up to date before a run: creates it if needed and applies any new
 * migrations. Nothing is deleted; tests create their own uniquely named data, so rows left over
 * from earlier runs don't matter. (To start completely fresh, drop the *_test database yourself.)
 */
export default function setup(): void {
  const url = testDatabaseUrl();
  const name = url ? new URL(url).pathname.slice(1) : '';
  if (!name.endsWith('_test')) {
    throw new Error(`Refusing to use "${name || '(none)'}": integration tests only run against a database whose name ends in _test.`);
  }
  execSync('npx prisma migrate deploy', { env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' });
}
```
