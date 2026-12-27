# backend/prisma/migrations/20261216080500_affiliate_structure_coupons/migration.sql

Copy this file to `project/backend/prisma/migrations/20261216080500_affiliate_structure_coupons/migration.sql`. 35 lines. Generated from the real code: do not edit here.

```sql
-- CreateEnum
CREATE TYPE "AffiliateStructure" AS ENUM ('DIRECT', 'NESTED');

-- AlterTable
ALTER TABLE "AffiliateProgram" DROP COLUMN "recruiting",
ADD COLUMN     "landingUrl" TEXT,
ADD COLUMN     "structure" "AffiliateStructure" NOT NULL DEFAULT 'DIRECT';

-- AlterTable
ALTER TABLE "Referral" ADD COLUMN     "couponCode" TEXT;

-- CreateTable
CREATE TABLE "AffiliateCoupon" (
    "id" TEXT NOT NULL,
    "merchantId" TEXT NOT NULL,
    "affiliateId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "discount" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AffiliateCoupon_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AffiliateCoupon_affiliateId_idx" ON "AffiliateCoupon"("affiliateId");

-- CreateIndex
CREATE UNIQUE INDEX "AffiliateCoupon_merchantId_code_key" ON "AffiliateCoupon"("merchantId", "code");

-- AddForeignKey
ALTER TABLE "AffiliateCoupon" ADD CONSTRAINT "AffiliateCoupon_affiliateId_fkey" FOREIGN KEY ("affiliateId") REFERENCES "Affiliate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

```
