# backend/src/lib/sms.ts

Copy this file to `project/backend/src/lib/sms.ts`. 37 lines. Generated from the real code: do not edit here.

```ts
import { config } from '../config';
import { logger } from '../logger';

/*
 * Text messages to buyers through Termii (termii.com), which delivers across Nigeria, Ghana, Kenya
 * and more. Phone numbers are stored in international form without "+" (2348012345678), which is
 * what Termii expects.
 *
 * TERMII_API_KEY empty: the text is logged instead (development, tests).
 * TERMII_CHANNEL: "generic" works at once; "dnd" also reaches numbers on Do-Not-Disturb, after
 * Termii approves the sender ID for it (ask Termii support).
 */

/** Send one SMS. Returns the provider's message id (null in development). Throws on failure. */
export async function sendSms(to: string, text: string): Promise<string | null> {
  const phone = to.replace(/\D/g, '');
  if (phone.length < 8) throw new Error(`Not a phone number: ${to}`);
  if (!config.TERMII_API_KEY) {
    logger.info({ to: phone, text }, '📱 [DEV] SMS not really sent (TERMII_API_KEY is empty)');
    return null;
  }
  let res: Response;
  try {
    res = await fetch(`${config.TERMII_BASE_URL}/api/sms/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: config.TERMII_API_KEY, to: phone, from: config.TERMII_SENDER_ID, sms: text, type: 'plain', channel: config.TERMII_CHANNEL }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    throw new Error(`SMS provider could not be reached: ${String(err)}`);
  }
  const body = (await res.json().catch(() => null)) as { message_id?: string; message?: string; code?: string } | null;
  if (!res.ok || !body?.message_id) throw new Error(`SMS to ${phone} failed: ${body?.message ?? `HTTP ${res.status}`}`);
  return body.message_id;
}
```
