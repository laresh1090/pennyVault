/*
 * Background jobs.
 *
 * With real Redis (REDIS_URL set), jobs go into BullMQ queues and the worker process
 * (src/worker.ts, `npm run worker`) runs them, retrying failures with a growing wait.
 * Without Redis (tests, quick development) there is no queue: a job runs straight away in the
 * same process, so everything still works end to end.
 *
 * Every job must be safe to run twice (idempotent): BullMQ may retry a job that half finished.
 *
 * Handlers are registered by src/jobs/handlers.ts (imported by the app and by the worker), so this
 * file never imports business code and nothing imports in a circle.
 */

import { Queue, Worker, type JobsOptions } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from '../config';
import { logger } from '../logger';
import { reportError } from '../lib/monitoring';

export type JobName =
  | 'paystack.event'
  | 'notify.send'
  | 'charge.installment'
  | 'collections.daily'
  | 'charges.retry'
  | 'overdue.daily'
  | 'reminders.daily'
  | 'sessions.expire'
  | 'cards.expiring'
  | 'webhook.deliver'
  | 'webhooks.retry'
  | 'reconcile.daily'
  | 'cleanup.daily';

type Scheduled = Record<string, never>;

export interface JobData {
  'paystack.event': { eventId: string };
  'notify.send': { notificationId: string };
  'charge.installment': { installmentId: string };
  'collections.daily': Scheduled;
  'charges.retry': Scheduled;
  'overdue.daily': Scheduled;
  'reminders.daily': Scheduled;
  'sessions.expire': Scheduled;
  'cards.expiring': Scheduled;
  'webhook.deliver': { deliveryId: string };
  'webhooks.retry': Scheduled;
  'reconcile.daily': Scheduled;
  'cleanup.daily': Scheduled;
}

type Handler<N extends JobName> = (data: JobData[N]) => Promise<void>;

const daily: JobsOptions = { attempts: 3, backoff: { type: 'exponential', delay: 60_000 } };

/** Which queue each job goes to, and how hard to retry it. */
const ROUTES: Record<JobName, { queue: string; opts: JobsOptions }> = {
  'paystack.event': { queue: 'events', opts: { attempts: 8, backoff: { type: 'exponential', delay: 10_000 } } },
  'notify.send': { queue: 'notify', opts: { attempts: 5, backoff: { type: 'exponential', delay: 30_000 } } },
  // A retried charge job first asks Paystack about the attempt it already made, so it never
  // charges twice; it still gets few tries, the daily retry run picks up anything left.
  'charge.installment': { queue: 'charges', opts: { attempts: 3, backoff: { type: 'exponential', delay: 60_000 } } },
  'collections.daily': { queue: 'scheduled', opts: daily },
  'charges.retry': { queue: 'scheduled', opts: daily },
  'overdue.daily': { queue: 'scheduled', opts: daily },
  'reminders.daily': { queue: 'scheduled', opts: daily },
  'sessions.expire': { queue: 'scheduled', opts: daily },
  'cards.expiring': { queue: 'scheduled', opts: daily },
  // Merchant webhooks keep their own retry times in the database (merchant-webhooks.ts): one try per job.
  'webhook.deliver': { queue: 'webhooks', opts: { attempts: 1 } },
  'webhooks.retry': { queue: 'scheduled', opts: { attempts: 1 } },
  'reconcile.daily': { queue: 'scheduled', opts: daily },
  'cleanup.daily': { queue: 'scheduled', opts: daily },
};

/**
 * When the repeating jobs run, Africa/Lagos time (cron: minute hour day month weekday). Order
 * matters: overdue first (00:30), then charges (07:00), retries (07:30), reminders (09:00).
 */
export const SCHEDULES: { name: JobName; cron: string }[] = [
  { name: 'overdue.daily', cron: '30 0 * * *' },
  { name: 'collections.daily', cron: '0 7 * * *' },
  { name: 'charges.retry', cron: '30 7 * * *' },
  { name: 'reminders.daily', cron: '0 9 * * *' },
  { name: 'sessions.expire', cron: '5 * * * *' },
  { name: 'cards.expiring', cron: '0 10 1 * *' },
  { name: 'webhooks.retry', cron: '* * * * *' },
  // after midnight's overdue run, before the morning charges
  { name: 'reconcile.daily', cron: '0 2 * * *' },
  { name: 'cleanup.daily', cron: '0 3 * * *' },
];

export const QUEUES = [...new Set(Object.values(ROUTES).map((r) => r.queue))];

const handlers = new Map<JobName, Handler<JobName>>();

export function registerHandler<N extends JobName>(name: N, fn: Handler<N>): void {
  handlers.set(name, fn as Handler<JobName>);
}

export const queueEnabled = (): boolean => Boolean(config.REDIS_URL);

/** A Redis connection for BullMQ (it needs its own, with maxRetriesPerRequest: null). */
function connection(): Redis {
  const c = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  c.on('error', (err) => logger.error({ err: err.message }, '[jobs] redis'));
  return c;
}

const queues = new Map<string, Queue>();
function queueFor(name: string): Queue {
  let q = queues.get(name);
  if (!q) {
    q = new Queue(name, { connection: connection(), prefix: 'pvq' });
    queues.set(name, q);
  }
  return q;
}

async function runInline<N extends JobName>(name: N, data: JobData[N]): Promise<void> {
  const fn = handlers.get(name);
  if (!fn) throw new Error(`No handler registered for job ${name}`);
  try {
    await fn(data);
  } catch (err) {
    // No queue means no retry: the failure is recorded by the handler (WebhookEventIn.error,
    // Notification.error) and logged; it must not break the request that queued it.
    logger.error({ err, job: name }, '[jobs] inline job failed');
  }
}

/**
 * Queue a job. `id` makes it unique: adding the same id twice queues it once
 * (BullMQ ids can't contain ":", so use "-").
 */
export async function enqueue<N extends JobName>(name: N, data: JobData[N], id?: string): Promise<void> {
  if (!queueEnabled()) {
    await runInline(name, data);
    return;
  }
  const route = ROUTES[name];
  await queueFor(route.queue).add(name, data, {
    ...route.opts,
    jobId: id,
    removeOnComplete: { age: 24 * 3600, count: 5_000 },
    removeOnFail: { age: 14 * 24 * 3600 },
  });
}

/** Start workers for every queue (the worker process, or the API with WORKER_IN_API=true). */
export function startWorkers(): Worker[] {
  if (!queueEnabled()) throw new Error('REDIS_URL is empty: jobs run inline, there is no queue to work on');
  return QUEUES.map((queue) => {
    const w = new Worker(
      queue,
      async (job) => {
        const fn = handlers.get(job.name as JobName);
        if (!fn) throw new Error(`No handler registered for job ${job.name}`);
        await fn(job.data);
      },
      { connection: connection(), prefix: 'pvq', concurrency: 5 },
    );
    w.on('failed', (job, err) => {
      logger.warn({ job: job?.name, id: job?.id, attempt: job?.attemptsMade, err: err.message }, '[jobs] failed');
      // the last try failed: someone should look
      if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) reportError(err, { job: job.name, id: job.id });
    });
    w.on('error', (err) => logger.error({ err: err.message, queue }, '[jobs] worker error'));
    return w;
  });
}

/**
 * Register the repeating jobs with BullMQ. Safe to call from every worker on every start:
 * a scheduler with the same id is updated, never added twice, so each job runs once per slot
 * however many workers there are.
 */
export async function scheduleRepeatingJobs(): Promise<void> {
  if (!queueEnabled()) throw new Error('REDIS_URL is empty: there is no queue to schedule on');
  for (const s of SCHEDULES) {
    const route = ROUTES[s.name];
    await queueFor(route.queue).upsertJobScheduler(
      s.name,
      { pattern: s.cron, tz: 'Africa/Lagos' },
      { name: s.name, data: {}, opts: { ...route.opts, removeOnComplete: { age: 7 * 24 * 3600 }, removeOnFail: { age: 30 * 24 * 3600 } } },
    );
  }
  logger.info(`[jobs] ${SCHEDULES.length} repeating jobs scheduled (Africa/Lagos)`);
}

export async function closeQueues(): Promise<void> {
  await Promise.all([...queues.values()].map((q) => q.close()));
  queues.clear();
}
