# backend/prisma/migrations/20261218090000_billing_invoice_kind/migration.sql

Copy this file to `project/backend/prisma/migrations/20261218090000_billing_invoice_kind/migration.sql`. 8 lines. Generated from the real code: do not edit here.

```sql
-- Affiliates A6: subscription invoices are either a month (PERIOD) or a refunded card check (CARD).
CREATE TYPE "InvoiceKind" AS ENUM ('PERIOD', 'CARD');

ALTER TABLE "SubscriptionInvoice"
  ADD COLUMN "kind" "InvoiceKind" NOT NULL DEFAULT 'PERIOD',
  ADD COLUMN "auto" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "refundedAt" TIMESTAMP(3);
```
