import type { Channel, Mode } from '@prisma/client';
import { db, isUniqueError } from '../db';
import { sendEmail } from '../lib/email';
import { logger } from '../logger';
import { render, type Template, type TemplateData } from './templates';

export interface NotifyInput {
  mode: Mode;
  channel: Channel;
  to: string;
  template: Template;
  data: TemplateData;
  dedupeKey: string; // the same key is never sent twice
}

/**
 * Record and send a message. Safe to call many times with the same dedupeKey.
 *
 * For now this sends straight away. When the job queue arrives,
 * replace the send below with `queues.notify.add(...)` so a slow email provider never
 * slows down a request, and failed sends are retried by the worker.
 */
export async function notify(n: NotifyInput): Promise<void> {
  let id: string;
  try {
    const row = await db.notification.create({
      data: { mode: n.mode, channel: n.channel, to: n.to, template: n.template, data: n.data, dedupeKey: n.dedupeKey },
    });
    id = row.id;
  } catch (e) {
    if (isUniqueError(e)) return; // already sent before
    throw e;
  }

  const message = render(n.template, n.data);
  try {
    if (n.channel !== 'EMAIL') throw new Error('Only email is wired up so far');
    const providerId = await sendEmail(n.to, message.subject, message.html, message.text);
    await db.notification.update({ where: { id }, data: { status: 'sent', providerId, sentAt: new Date() } });
  } catch (err) {
    // A failed email must not fail the signup/reset request itself.
    const error = err instanceof Error ? err.message : String(err);
    await db.notification.update({ where: { id }, data: { status: 'failed', error } });
    logger.warn({ notificationId: id, error }, 'Notification failed');
  }
}
