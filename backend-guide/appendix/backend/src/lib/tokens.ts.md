# backend/src/lib/tokens.ts

Copy this file to `project/backend/src/lib/tokens.ts`. 30 lines. Generated from the real code: do not edit here.

```ts
import { redis } from '../redis';
import { randomString } from './crypto';

// Customer magic links are added with the customer portal.
type Purpose = 'verify_email' | 'reset_password' | 'invite' | 'admin_setup' | 'affiliate_invite';

const key = (purpose: Purpose, code: string) => `tok:${purpose}:${code}`;

/** A random one-time code saved in Redis with an expiry (email verification, password reset, invites). */
export async function createLinkToken(purpose: Purpose, data: object, ttlSeconds: number, length = 32): Promise<string> {
  const code = randomString(length);
  await redis.set(key(purpose, code), JSON.stringify(data), 'EX', ttlSeconds);
  return code;
}

/** Read a token. If consume = true it can't be used again. */
export async function readLinkToken<T>(purpose: Purpose, code: string, consume = false): Promise<T | null> {
  if (!/^[A-Za-z0-9]{8,64}$/.test(code)) return null;
  const k = key(purpose, code);
  let raw: string | null;
  if (consume) {
    // GET + DEL in one transaction (same effect as GETDEL, works on every Redis version)
    const result = await redis.multi().get(k).del(k).exec();
    raw = (result?.[0]?.[1] as string | null) ?? null;
  } else {
    raw = await redis.get(k);
  }
  return raw ? (JSON.parse(raw) as T) : null;
}
```
