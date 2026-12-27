# backend/src/services/otp.ts

Copy this file to `project/backend/src/services/otp.ts`. 71 lines. Generated from the real code: do not edit here.

```ts
import { config } from '../config';
import { redis } from '../redis';
import { hmacSha256, randomDigits, safeEqual } from '../lib/crypto';
import { AppError } from '../lib/errors';
import { rateLimit } from '../lib/ratelimit';

/*
 * One-time codes that prove a buyer owns the email they typed at checkout.
 *
 * - 6 digits, kept only as an HMAC (never the code itself), valid 10 minutes
 * - 5 wrong tries on one code and the checkout is locked (the caller closes the session)
 * - a new code at most every 30 seconds; 3 codes per email, 5 per checkout and 10 per IP in 15 minutes
 */

export const OTP_TTL_SECONDS = 10 * 60;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_SECONDS = 30;

interface Stored {
  hash: string;
  email: string;
  attempts: number;
}

const codeKey = (sessionId: string) => `otp:co:${sessionId}`;
const coolKey = (sessionId: string) => `otp:co:cool:${sessionId}`;
const hashOf = (sessionId: string, code: string) => hmacSha256(config.TOKEN_SECRET, `checkout:${sessionId}:${code}`);

/** Make a new code for this checkout (replacing any earlier one). Returns the code to send. */
export async function issueOtp(sessionId: string, email: string, ip: string): Promise<string> {
  const cooling = await redis.ttl(coolKey(sessionId));
  if (cooling > 0) {
    throw new AppError(429, 'otp_wait', `Please wait ${cooling} seconds before asking for another code.`, { retryAfter: cooling });
  }
  await rateLimit(`otp-send:email:${email}`, 3, 15 * 60);
  await rateLimit(`otp-send:session:${sessionId}`, 5, 15 * 60);
  await rateLimit(`otp-send:ip:${ip}`, 10, 15 * 60);

  const code = randomDigits(6);
  const stored: Stored = { hash: hashOf(sessionId, code), email, attempts: 0 };
  await redis.multi().set(codeKey(sessionId), JSON.stringify(stored), 'EX', OTP_TTL_SECONDS).set(coolKey(sessionId), '1', 'EX', OTP_RESEND_SECONDS).exec();
  return code;
}

export type OtpResult = { ok: true; email: string } | { ok: false; reason: 'expired' | 'wrong' | 'locked'; attemptsLeft?: number };

/** Check a code. A right code can be used once. */
export async function checkOtp(sessionId: string, code: string): Promise<OtpResult> {
  const raw = await redis.get(codeKey(sessionId));
  if (!raw) return { ok: false, reason: 'expired' };
  const stored = JSON.parse(raw) as Stored;
  if (/^\d{6}$/.test(code) && safeEqual(stored.hash, hashOf(sessionId, code))) {
    await redis.del(codeKey(sessionId));
    return { ok: true, email: stored.email };
  }
  stored.attempts += 1;
  if (stored.attempts >= OTP_MAX_ATTEMPTS) {
    await redis.del(codeKey(sessionId));
    return { ok: false, reason: 'locked' };
  }
  const ttl = await redis.ttl(codeKey(sessionId));
  await redis.set(codeKey(sessionId), JSON.stringify(stored), 'EX', Math.max(ttl, 1));
  return { ok: false, reason: 'wrong', attemptsLeft: OTP_MAX_ATTEMPTS - stored.attempts };
}

/** "adeola@gmail.com" -> "ad•••@gmail.com" */
export function maskEmail(email: string): string {
  const [user, domain] = email.split('@');
  return `${user.slice(0, Math.min(2, user.length))}•••@${domain}`;
}
```
