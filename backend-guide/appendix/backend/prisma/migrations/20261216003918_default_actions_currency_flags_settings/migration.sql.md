# backend/prisma/migrations/20261216003918_default_actions_currency_flags_settings/migration.sql

Copy this file to `project/backend/prisma/migrations/20261216003918_default_actions_currency_flags_settings/migration.sql`. 62 lines. Generated from the real code: do not edit here.

```sql
-- CreateEnum
CREATE TYPE "DefaultAction" AS ENUM ('KEEP_CHARGING', 'STOP_CHARGING', 'COLLECTIONS', 'WRITE_OFF');

-- AlterEnum
ALTER TYPE "PlanStatus" ADD VALUE 'WRITTEN_OFF';

-- AlterTable
ALTER TABLE "Merchant" ALTER COLUMN "pvFeeBps" SET DEFAULT 500;

-- AlterTable
ALTER TABLE "Plan" ADD COLUMN     "chargesStopped" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "collectionsAt" TIMESTAMP(3),
ADD COLUMN     "writtenOffAt" TIMESTAMP(3),
ADD COLUMN     "writtenOffKobo" BIGINT;

-- AlterTable
ALTER TABLE "PlanRules" ADD COLUMN     "collectionsEmail" TEXT,
ADD COLUMN     "defaultAction" "DefaultAction" NOT NULL DEFAULT 'KEEP_CHARGING';

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "currency" TEXT NOT NULL DEFAULT 'NGN';

-- CreateTable
CREATE TABLE "MerchantFlag" (
    "merchantId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MerchantFlag_pkey" PRIMARY KEY ("merchantId","key")
);

-- CreateTable
CREATE TABLE "PlatformSetting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformSetting_pkey" PRIMARY KEY ("key")
);

-- AddForeignKey
ALTER TABLE "MerchantFlag" ADD CONSTRAINT "MerchantFlag_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: each payment's currency is its plan's (frozen in the terms), else its checkout's,
-- else the store's.
UPDATE "Transaction" t
SET "currency" = COALESCE(
  (SELECT p."terms"->>'currency' FROM "Plan" p WHERE p."id" = t."planId"),
  (SELECT c."currency" FROM "CheckoutSession" c WHERE c."id" = t."checkoutId"),
  m."currency"
)
FROM "Merchant" m
WHERE m."id" = t."merchantId";

-- PennyVault's fee is 5% (staff change it in the console). Stores still on the old 1.5% default
-- move to 5%; plans already sold keep the fee frozen in their terms.
UPDATE "Merchant" SET "pvFeeBps" = 500 WHERE "pvFeeBps" = 150;
INSERT INTO "PlatformSetting" ("key", "value", "updatedAt") VALUES ('fee.default_bps', '500', CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;
```
