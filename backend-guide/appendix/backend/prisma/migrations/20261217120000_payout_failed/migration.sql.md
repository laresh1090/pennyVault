# backend/prisma/migrations/20261217120000_payout_failed/migration.sql

Copy this file to `project/backend/prisma/migrations/20261217120000_payout_failed/migration.sql`. 2 lines. Generated from the real code: do not edit here.

```sql
ALTER TYPE "PayoutStatus" ADD VALUE IF NOT EXISTS 'FAILED';
```
