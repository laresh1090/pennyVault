# backend/prisma/migrations/20261216005921_checkout_prefill/migration.sql

Copy this file to `project/backend/prisma/migrations/20261216005921_checkout_prefill/migration.sql`. 3 lines. Generated from the real code: do not edit here.

```sql
-- AlterTable
ALTER TABLE "CheckoutSession" ADD COLUMN     "prefill" JSONB;
```
