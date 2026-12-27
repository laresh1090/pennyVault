# backend/prisma/migrations/20261213120648_catalog_discovery_and_agreement/migration.sql

Copy this file to `project/backend/prisma/migrations/20261213120648_catalog_discovery_and_agreement/migration.sql`. 24 lines. Generated from the real code: do not edit here.

```sql
-- CreateEnum
CREATE TYPE "Discovery" AS ENUM ('OFF', 'REVIEW', 'AUTO');

-- AlterTable
ALTER TABLE "PlanRules" ADD COLUMN     "discovery" "Discovery" NOT NULL DEFAULT 'REVIEW';

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "currency" TEXT,
ADD COLUMN     "lastCheckedAt" TIMESTAMP(3),
ADD COLUMN     "lastSeenAt" TIMESTAMP(3),
ADD COLUMN     "needsReview" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "pageUrl" TEXT,
ADD COLUMN     "pendingPriceKobo" BIGINT,
ADD COLUMN     "planOptions" JSONB,
ADD COLUMN     "reviewReason" TEXT,
ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'manual';

-- CreateIndex
CREATE INDEX "Product_merchantId_needsReview_idx" ON "Product"("merchantId", "needsReview");

-- CreateIndex
CREATE UNIQUE INDEX "Product_merchantId_pageUrl_key" ON "Product"("merchantId", "pageUrl");

```
