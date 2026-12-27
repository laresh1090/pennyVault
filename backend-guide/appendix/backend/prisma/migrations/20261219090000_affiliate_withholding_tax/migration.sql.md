# backend/prisma/migrations/20261219090000_affiliate_withholding_tax/migration.sql

Copy this file to `project/backend/prisma/migrations/20261219090000_affiliate_withholding_tax/migration.sql`. 13 lines. Generated from the real code: do not edit here.

```sql
-- Affiliates E2: a store may keep back withholding tax from partner payouts (off by default).
ALTER TABLE "AffiliateProgram" ADD COLUMN "taxBps" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "AffiliatePayout" ADD COLUMN "taxKobo" BIGINT NOT NULL DEFAULT 0;

ALTER TABLE "AffiliatePayoutItem"
  ADD COLUMN "grossKobo" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "taxBps" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "taxKobo" BIGINT NOT NULL DEFAULT 0;

-- Lines made before E2 had no tax: what they earned is what was sent.
UPDATE "AffiliatePayoutItem" SET "grossKobo" = "amountKobo";
```
