# backend/src/lib/totp.ts

Copy this file to `project/backend/src/lib/totp.ts`. 16 lines. Generated from the real code: do not edit here.

```ts
import { authenticator } from 'otplib';
import { decrypt } from './crypto';

// Accept the code before and after the current one too (each lasts 30 seconds), so a code typed
// in its last second, or a phone clock a little off, still works.
const checker = authenticator.clone({ window: 1 });

/** Is this 6-digit code right for the stored (encrypted) authenticator secret? */
export function totpValid(code: string, secretEnc: string): boolean {
  try {
    return checker.check(code, decrypt(secretEnc));
  } catch {
    return false;
  }
}
```
