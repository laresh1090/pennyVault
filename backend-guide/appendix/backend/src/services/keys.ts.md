# backend/src/services/keys.ts

Copy this file to `project/backend/src/services/keys.ts`. 16 lines. Generated from the real code: do not edit here.

```ts
import type { Mode } from '@prisma/client';
import { db, type Tx } from '../db';
import { randomString, sha256 } from '../lib/crypto';

/** Create a new public + secret key pair (old keys for that mode stop working). The secret is returned ONCE. */
export async function issueApiKeys(merchantId: string, mode: Mode, tx: Tx = db) {
  const m = mode.toLowerCase();
  const publicKey = `pk_${m}_${randomString(24)}`;
  const secretKey = `sk_${m}_${randomString(40)}`;
  await tx.apiKey.updateMany({ where: { merchantId, mode, revokedAt: null }, data: { revokedAt: new Date() } });
  await tx.apiKey.create({
    data: { merchantId, mode, publicKey, secretKeyHash: sha256(secretKey), secretLast4: secretKey.slice(-4) },
  });
  return { publicKey, secretKey };
}
```
