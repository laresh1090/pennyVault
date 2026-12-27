# backend/prisma/migrations/20261215015332_admin_users_offline_payments/migration.sql

Copy this file to `project/backend/prisma/migrations/20261215015332_admin_users_offline_payments/migration.sql`. 13 lines. Generated from the real code: do not edit here.

```sql
-- AlterTable
ALTER TABLE "AdminUser" ADD COLUMN     "invitedById" TEXT,
ALTER COLUMN "passwordHash" DROP NOT NULL,
ALTER COLUMN "totpSecretEnc" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "feeCollectedAt" TIMESTAMP(3),
ADD COLUMN     "manual" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "recordedById" TEXT;

-- CreateIndex
CREATE INDEX "Transaction_manual_feeCollectedAt_idx" ON "Transaction"("manual", "feeCollectedAt");
```
