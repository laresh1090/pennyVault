# backend/src/lib/email.ts

Copy this file to `project/backend/src/lib/email.ts`. 17 lines. Generated from the real code: do not edit here.

```ts
import { Resend } from 'resend';
import { config } from '../config';
import { logger } from '../logger';

const client = config.RESEND_API_KEY ? new Resend(config.RESEND_API_KEY) : null;

/** Send an email. Returns the provider's message id (or null in development). Throws on failure. */
export async function sendEmail(to: string, subject: string, html: string, text: string): Promise<string | null> {
  if (!client) {
    logger.info({ to, subject, text }, '📧 [DEV] Email not really sent (RESEND_API_KEY is empty)');
    return null;
  }
  const { data, error } = await client.emails.send({ from: config.EMAIL_FROM, to, subject, html, text });
  if (error) throw new Error(`Email to ${to} failed: ${error.message}`);
  return data?.id ?? null;
}
```
