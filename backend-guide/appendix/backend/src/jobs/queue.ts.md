# backend/src/jobs/queue.ts

Copy this file to `project/backend/src/jobs/queue.ts`. 283 lines. Generated from the real code: do not edit here.

```ts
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
  | 'cleanup.daily'
  | 'commissions.release'
  | 'payouts.daily'
  | 'payouts.send'
  | 'payouts.check'
  | 'billing.daily';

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
  'commissions.release': Scheduled;
  'payouts.daily': Scheduled;
  'payouts.send': { payoutId: string };
  'payouts.check': Scheduled;
  'billing.daily': Scheduled;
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
  'commissions.release': { queue: 'scheduled', opts: daily },
  'payouts.daily': { queue: 'scheduled', opts: daily },
  // a retry only sends lines still PENDING; lines already sent are checked by payouts.check
  'payouts.send': { queue: 'payouts', opts: { attempts: 3, backoff: { type: 'exponential', delay: 60_000 } } },
  'payouts.check': { queue: 'scheduled', opts: { attempts: 1 } },
  // a re-run never charges twice in a day (billing-rules.ts triedToday)
  'billing.daily': { queue: 'scheduled', opts: daily },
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
  { name: 'commissions.release', cron: '15 * * * *' }, // affiliate commissions whose hold days are over
  { name: 'payouts.daily', cron: '0 6 * * *' }, // affiliate payout drafts on each store's payout day (after the 05:15 release)
  { name: 'payouts.check', cron: '*/10 * * * *' }, // how the affiliate transfers sent from stores' Paystack ended
  { name: 'billing.daily', cron: '0 8 * * *' }, // stores' Affiliates subscriptions: trials, monthly charges, past due (only when staff turned Subscription on)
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

// ---------------------------------------------------------------- failed jobs (staff console)

export interface FailedJob {
  queue: string;
  id: string;
  name: string;
  data: unknown;
  failedReason: string;
  attemptsMade: number;
  failedAt: Date | null;
  createdAt: Date;
}

/** Jobs that used up their tries, newest first, `limit` per queue. Empty without Redis (jobs run inline). */
export async function failedJobs(limit = 50): Promise<FailedJob[]> {
  if (!queueEnabled()) return [];
  const out: FailedJob[] = [];
  for (const name of QUEUES) {
    for (const j of await queueFor(name).getFailed(0, limit - 1)) {
      if (!j?.id) continue;
      out.push({
        queue: name,
        id: j.id,
        name: j.name,
        data: j.data,
        failedReason: j.failedReason ?? '',
        attemptsMade: j.attemptsMade,
        failedAt: j.finishedOn ? new Date(j.finishedOn) : null,
        createdAt: new Date(j.timestamp),
      });
    }
  }
  return out.sort((a, b) => (b.failedAt?.getTime() ?? 0) - (a.failedAt?.getTime() ?? 0));
}

/** Jobs waiting, running, failed... per queue (null without Redis). */
export async function queueCounts(): Promise<Record<string, Record<string, number>> | null> {
  if (!queueEnabled()) return null;
  const out: Record<string, Record<string, number>> = {};
  for (const name of QUEUES) out[name] = await queueFor(name).getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
  return out;
}

async function failedJob(queue: string, id: string) {
  if (!queueEnabled() || !QUEUES.includes(queue)) return null;
  const job = await queueFor(queue).getJob(id);
  return job && (await job.isFailed()) ? job : null;
}

/** Run a failed job again (its tries start over). false if there is no such failed job. */
export async function retryFailedJob(queue: string, id: string): Promise<boolean> {
  const job = await failedJob(queue, id);
  if (!job) return false;
  await job.retry('failed');
  return true;
}

/** Forget a failed job (it was handled another way). false if there is no such failed job. */
export async function removeFailedJob(queue: string, id: string): Promise<boolean> {
  const job = await failedJob(queue, id);
  if (!job) return false;
  await job.remove();
  return true;
}

export async function closeQueues(): Promise<void> {
  await Promise.all([...queues.values()].map((q) => q.close()));
  queues.clear();
}
```
