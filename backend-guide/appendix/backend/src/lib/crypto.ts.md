# backend/src/lib/crypto.ts

Copy this file to `project/backend/src/lib/crypto.ts`. 59 lines. Generated from the real code: do not edit here.

```ts
import crypto from 'node:crypto';
import { config } from '../config';

const KEY = Buffer.from(config.ENCRYPTION_KEY, 'base64'); // 32 bytes = AES-256

/** Encrypt text with AES-256-GCM. Output: "iv.tag.ciphertext" (base64 parts). */
export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, encrypted].map((b) => b.toString('base64')).join('.');
}

export function decrypt(payload: string): string {
  const [iv, tag, encrypted] = payload.split('.').map((p) => Buffer.from(p, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

export const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');

export const hmacSha256 = (secret: string, value: string) =>
  crypto.createHmac('sha256', secret).update(value).digest('hex');

/** Compare two strings without leaking timing information. */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

/** Long random token for sessions and secrets. */
export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Random letters+numbers (used for API keys, short links, references). */
export function randomString(length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += ALPHABET[crypto.randomInt(0, ALPHABET.length)];
  return out;
}

/** Random digits, e.g. OTP codes. */
export function randomDigits(length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += crypto.randomInt(0, 10).toString();
  return out;
}

/** Our payment references. Always start with "pv_" so reconciliation can find ours. */
export function newReference(kind: 'fi' | 'in' | 'po' | 'cc' | 'sb'): string {
  return `pv_${kind}_${Date.now().toString(36)}${randomString(10)}`;
}
```
