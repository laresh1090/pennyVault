# backend/src/db.ts

Copy this file to `project/backend/src/db.ts`. 18 lines. Generated from the real code: do not edit here.

```ts
import { Prisma, PrismaClient } from '@prisma/client';

// One shared connection pool for the whole app.
export const db = new PrismaClient();

// The type of `tx` inside db.$transaction(async (tx) => ...)
export type Tx = Prisma.TransactionClient;

// True when a unique constraint stopped a duplicate insert (Prisma error P2002).
export function isUniqueError(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

// Prisma JSON columns can't hold BigInt, so convert BigInt -> string first.
export function toJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
}
```
