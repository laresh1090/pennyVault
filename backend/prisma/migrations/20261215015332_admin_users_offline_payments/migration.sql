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
