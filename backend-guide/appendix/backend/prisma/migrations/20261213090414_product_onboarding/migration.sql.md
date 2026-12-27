# backend/prisma/migrations/20261213090414_product_onboarding/migration.sql

Copy this file to `project/backend/prisma/migrations/20261213090414_product_onboarding/migration.sql`. 76 lines. Generated from the real code: do not edit here.

```sql
-- CreateEnum
CREATE TYPE "CommissionType" AS ENUM ('PERCENT', 'FIXED', 'PER_INSTALLMENT');

-- CreateEnum
CREATE TYPE "AffiliateApproval" AS ENUM ('MANUAL', 'AUTO');

-- CreateEnum
CREATE TYPE "PayoutSchedule" AS ENUM ('WEEKLY', 'MONTHLY');

-- CreateEnum
CREATE TYPE "OutletKind" AS ENUM ('SHOP', 'WEBSITE', 'SOCIAL', 'MARKETPLACE', 'PENNYVAULT', 'OTHER');

-- AlterTable
ALTER TABLE "Merchant" ADD COLUMN     "setupDone" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "AffiliateProgram" (
    "id" TEXT NOT NULL,
    "merchantId" TEXT NOT NULL,
    "programName" TEXT NOT NULL,
    "commissionType" "CommissionType" NOT NULL DEFAULT 'PERCENT',
    "commissionBps" INTEGER NOT NULL DEFAULT 500,
    "commissionKobo" BIGINT NOT NULL DEFAULT 0,
    "approval" "AffiliateApproval" NOT NULL DEFAULT 'MANUAL',
    "payoutSchedule" "PayoutSchedule" NOT NULL DEFAULT 'WEEKLY',
    "holdDays" INTEGER NOT NULL DEFAULT 14,
    "cookieDays" INTEGER NOT NULL DEFAULT 30,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AffiliateProgram_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HarjotaWorkspace" (
    "id" TEXT NOT NULL,
    "merchantId" TEXT NOT NULL,
    "weekStartsOn" INTEGER NOT NULL DEFAULT 1,
    "reportEmail" TEXT NOT NULL,
    "costCategories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HarjotaWorkspace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HarjotaOutlet" (
    "id" TEXT NOT NULL,
    "merchantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "OutletKind" NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HarjotaOutlet_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AffiliateProgram_merchantId_key" ON "AffiliateProgram"("merchantId");

-- CreateIndex
CREATE UNIQUE INDEX "HarjotaWorkspace_merchantId_key" ON "HarjotaWorkspace"("merchantId");

-- CreateIndex
CREATE INDEX "HarjotaOutlet_merchantId_idx" ON "HarjotaOutlet"("merchantId");

-- AddForeignKey
ALTER TABLE "AffiliateProgram" ADD CONSTRAINT "AffiliateProgram_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HarjotaWorkspace" ADD CONSTRAINT "HarjotaWorkspace_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HarjotaOutlet" ADD CONSTRAINT "HarjotaOutlet_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
```
