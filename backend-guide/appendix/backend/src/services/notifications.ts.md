# backend/src/services/notifications.ts

Copy this file to `project/backend/src/services/notifications.ts`. 60 lines. Generated from the real code: do not edit here.

```ts
import type { Channel, Mode } from '@prisma/client';
import { db, isUniqueError } from '../db';
import { sendEmail } from '../lib/email';
import { sendSms } from '../lib/sms';
import { logger } from '../logger';
import { enqueue } from '../jobs/queue';
import { render, renderSms, type Template, type TemplateData } from './templates';

export interface NotifyInput {
  mode: Mode;
  channel: Channel;
  to: string;
  template: Template;
  data: TemplateData;
  dedupeKey: string; // the same key is never sent twice
  planId?: string | null;
}

/**
 * Record a message and queue it for sending. Safe to call many times with the same dedupeKey:
 * only the first call does anything. The request never waits on the email provider; the
 * `notify.send` job sends it and retries if the provider is down.
 */
export async function notify(n: NotifyInput): Promise<void> {
  let id: string;
  try {
    const row = await db.notification.create({
      data: { mode: n.mode, channel: n.channel, to: n.to, template: n.template, data: n.data, dedupeKey: n.dedupeKey, planId: n.planId ?? null },
    });
    id = row.id;
  } catch (e) {
    if (isUniqueError(e)) return; // already queued or sent before
    throw e;
  }
  await enqueue('notify.send', { notificationId: id }, `notify-${id}`);
}

/** The `notify.send` job. Throws on failure so the queue retries; a sent message is never sent again. */
export async function sendNotification(notificationId: string): Promise<void> {
  const n = await db.notification.findUnique({ where: { id: notificationId } });
  if (!n || n.status === 'sent') return;
  try {
    let providerId: string | null;
    if (n.channel === 'SMS') {
      const text = renderSms(n.template as Template, n.data as TemplateData);
      if (!text) throw new Error(`${n.template} has no SMS text`);
      providerId = await sendSms(n.to, text);
    } else {
      const message = render(n.template as Template, n.data as TemplateData);
      providerId = await sendEmail(n.to, message.subject, message.html, message.text);
    }
    await db.notification.update({ where: { id: n.id }, data: { status: 'sent', providerId, sentAt: new Date(), error: null } });
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await db.notification.update({ where: { id: n.id }, data: { status: 'failed', error } });
    logger.warn({ notificationId: n.id, error }, 'Notification failed');
    throw err;
  }
}
```
