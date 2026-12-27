# backend/src/services/subaccounts.ts

Copy this file to `project/backend/src/services/subaccounts.ts`. 37 lines. Generated from the real code: do not edit here.

```ts
import type { Merchant, Mode } from '@prisma/client';
import { db } from '../db';
import { paystack } from '../lib/paystack';
import { badRequest } from '../lib/errors';

export function subaccountFor(merchant: Pick<Merchant, 'paystackSubaccountTest' | 'paystackSubaccountLive'>, mode: Mode): string | null {
  return mode === 'LIVE' ? merchant.paystackSubaccountLive : merchant.paystackSubaccountTest;
}

/** Create or update the merchant's Paystack subaccount for a mode. Returns the code (ACCT_xxx). */
export async function upsertSubaccount(merchant: Merchant, mode: Mode): Promise<string> {
  if (!merchant.settlementBankCode || !merchant.settlementAccountNo) {
    throw badRequest('bank_missing', 'Add a payout bank account first.');
  }
  const input = {
    business_name: merchant.businessName,
    settlement_bank: merchant.settlementBankCode,
    account_number: merchant.settlementAccountNo,
    // Backup default share for PennyVault. The exact fee is sent per payment as transaction_charge.
    percentage_charge: merchant.pvFeeBps / 100,
    description: `PennyVault merchant ${merchant.id}`,
    primary_contact_email: merchant.email,
  };
  const existing = subaccountFor(merchant, mode);
  const result = existing
    ? await paystack.updateSubaccount({ mode, currency: merchant.currency }, existing, input)
    : await paystack.createSubaccount({ mode, currency: merchant.currency }, input);
  const code = result.subaccount_code ?? existing;
  if (!code) throw badRequest('subaccount_failed', 'Paystack did not return a subaccount code.');

  await db.merchant.update({
    where: { id: merchant.id },
    data: mode === 'LIVE' ? { paystackSubaccountLive: code } : { paystackSubaccountTest: code },
  });
  return code;
}
```
