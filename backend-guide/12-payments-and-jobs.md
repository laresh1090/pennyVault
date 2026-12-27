# 12. Payments, webhooks and background jobs

At the end of this chapter:

- When a buyer pays the first installment, PennyVault **confirms the payment with Paystack**.
- It then creates the **plan** and its installments, **saves the card** (encrypted) for the
  monthly payments, writes the **ledger**, and emails the buyer and the store.
- Work that may fail or be slow (Paystack events, emails) runs in **background jobs** with
  retries, in a separate **worker** process.
- On your laptop the whole flow runs without real money, through the mock pay page.

This is milestone **M5**.

Full files: [jobs/queue.ts](appendix/backend/src/jobs/queue.ts.md),
[jobs/handlers.ts](appendix/backend/src/jobs/handlers.ts.md), [worker.ts](appendix/backend/src/worker.ts.md),
[routes/webhooks/paystack.ts](appendix/backend/src/routes/webhooks/paystack.ts.md),
[services/paystack-events.ts](appendix/backend/src/services/paystack-events.ts.md),
[services/payments.ts](appendix/backend/src/services/payments.ts.md),
[routes/public/sandbox.ts](appendix/backend/src/routes/public/sandbox.ts.md),
[lib/paystack.ts](appendix/backend/src/lib/paystack.ts.md),
[services/notifications.ts](appendix/backend/src/services/notifications.ts.md).

---

## 1. The big idea: never trust a message that says "paid"

Three things can tell us a payment happened:

1. **Paystack's webhook**: Paystack's servers send `POST /webhooks/paystack/test` with
   `charge.success`.
2. **The buyer coming back** from the payment page to `/checkout/<id>?reference=pv_…`.
3. **Nothing at all**: the webhook is lost, or the buyer closes the tab.

None of these is proof. A webhook could be forged, and a URL can be typed by anyone. So the
rule in this codebase is:

> A payment counts **only** when Paystack's **verify API**
> (`GET https://api.paystack.co/transaction/verify/<reference>`) says `status: "success"`,
> **and** the amount, currency and receiving subaccount are exactly what we asked for.

The webhook and the returning buyer only tell us **when to ask**. Both lead to the same
function, `confirmPayment(mode, reference)`. It is safe to call any number of times, at the
same moment, from different processes.

```
 Buyer pays on Paystack
        │
        ├──► Paystack ──POST /webhooks/paystack/test──► check signature ──► store event once
        │                                                                   ──► queue job ──► 200
        │                                                                          │
        │                                                     worker: processPaystackEvent
        │                                                                          │
        └──► browser back to /checkout/<id>?reference=pv_…                         │
               polls GET /v1/checkout/sessions/<id>/status?reference=pv_…          │
                                       │                                           │
                                       ▼                                           ▼
                                   confirmPayment(mode, reference)  ◄──────────────┘
                                       │
                          Paystack verify ──► checks ──► ONE database transaction:
                                       Transaction SUCCESS + ledger + card + Plan +
                                       Installments + checkout COMPLETED
                                       │
                                       ▼ after commit
                           audit log + 3 emails (queued)
```

## 2. Background jobs with BullMQ

### 2.1 Why a queue?

A webhook must answer **fast**. Paystack waits a few seconds, then treats the call as failed
and sends it again. Emails depend on an outside provider (Resend) that can be down for a minute.
If that work happened inside the request, one slow call would break things for the buyer.

A **job queue** fixes this:

- The request saves a small "job" in Redis and answers at once.
- A **worker** process picks jobs up and runs them.
- If a job throws, the queue tries again later, waiting longer each time.

We use **BullMQ**, the most used Redis job queue for Node. It needs nothing new: it stores jobs
in the Redis you already run (chapter 02).

```bash
cd backend
npm install bullmq@^5
```

BullMQ uses `ioredis` itself. Check `npm ls ioredis` shows **one** version (5.x). Two copies
work, but waste memory.

### 2.2 The queues

| Job name | Queue | Tries | Wait between tries | Runs |
|---|---|---|---|---|
| `paystack.event` | `events` | 8 | 10 s, 20 s, 40 s… (exponential) | `processPaystackEvent(eventId)` |
| `notify.send` | `notify` | 5 | 30 s, 60 s, 120 s… | `sendNotification(notificationId)` |
| `charge.installment` | `charges` | 3 | 1 min, 2 min… | `chargeInstallment(installmentId)` (chapter 15) |
| `webhook.deliver` | `webhooks` | 1 | kept in the database: 1m, 5m, 30m, 2h, 6h, 24h | `deliverWebhook(deliveryId)`, an event to a store (chapter 17) |
| nine scheduled jobs | `scheduled` | 1 (3 for the daily ones) | the next run | daily collections, retries, overdue, reminders, sessions, cards, webhook retries, reconciliation, cleanup (chapters 15, 17, 18) |

All BullMQ keys in Redis start with `pvq:` (the `prefix` option), so they are easy to find:
```bash
redis-cli -n 2 --scan --pattern 'pvq:*' | head
```

### 2.3 `src/jobs/queue.ts`

The file has five exports:

| Export | What it does |
|---|---|
| `registerHandler(name, fn)` | Says which function runs a job name |
| `enqueue(name, data, id?)` | Adds a job (or runs it straight away when there is no Redis) |
| `startWorkers()` | Starts one BullMQ `Worker` per queue, 5 jobs at a time each |
| `closeQueues()` | Closes the queue connections (on shutdown) |
| `queueEnabled()` | `true` when `REDIS_URL` is set |

The important parts:

```ts
const ROUTES: Record<JobName, { queue: string; opts: JobsOptions }> = {
  'paystack.event': { queue: 'events', opts: { attempts: 8, backoff: { type: 'exponential', delay: 10_000 } } },
  'notify.send':    { queue: 'notify', opts: { attempts: 5, backoff: { type: 'exponential', delay: 30_000 } } },
};
```
One place decides where each job goes and how hard to retry it.

```ts
function connection(): Redis {
  return new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
}
```
BullMQ **requires** `maxRetriesPerRequest: null` on its connections, and each Queue and Worker
gets its own connection. A worker blocks its connection while waiting for jobs, so never share
it with the app's normal `redis` client.

```ts
export async function enqueue(name, data, id?) {
  if (!queueEnabled()) { await runInline(name, data); return; }
  await queueFor(ROUTES[name].queue).add(name, data, {
    ...ROUTES[name].opts,
    jobId: id,
    removeOnComplete: { age: 24 * 3600, count: 5_000 },
    removeOnFail: { age: 14 * 24 * 3600 },
  });
}
```

- **`jobId`**: adding a job whose id already exists does nothing. We pass `evt-<eventId>` and
  `notify-<notificationId>`, so one event or message can never be queued twice.
  ⚠️ BullMQ ids **cannot contain `:`**. Use `-`.
- **`removeOnComplete` / `removeOnFail`**: finished jobs are cleaned up after a day, and failed
  ones after 14 days. That leaves time to look at failures.
- **No Redis** (`REDIS_URL` empty, as in tests): there is no queue, so `runInline` calls the
  handler immediately. If it throws, the error is logged, not re-thrown, because a failed email
  must not break the request that asked for it. There are no retries in this mode.

**Every job must be safe to run twice.** A worker can crash halfway, and BullMQ will run the
job again. Our handlers check first: "is this event already processed?", "is this message
already sent?".

### 2.4 `src/jobs/handlers.ts`

```ts
registerHandler('paystack.event', ({ eventId }) => processPaystackEvent(eventId));
registerHandler('notify.send', ({ notificationId }) => sendNotification(notificationId));
```
`queue.ts` never imports business code. This file connects the two. It is imported by
`app.ts` (so inline jobs work) and by `worker.ts`. That way no file imports in a circle.

### 2.5 `src/worker.ts`: the worker process

```ts
if (!config.REDIS_URL) { logger.error('REDIS_URL is empty: ...'); process.exit(1); }
const workers = startWorkers();
// on SIGTERM / SIGINT: finish current jobs (max 30 s), close, exit
```

`package.json` scripts:
```json
"worker": "node dist/worker.js",
"worker:dev": "tsx watch src/worker.ts"
```

You can run **as many workers as you like**. BullMQ gives each job to only one of them.

### 2.6 Three ways to run it

| Setup | `REDIS_URL` | `WORKER_IN_API` | Who runs jobs |
|---|---|---|---|
| Tests | empty | – | The API, inline, no retries |
| Your laptop (simple) | set | `true` | The API process starts the workers too. One terminal is enough |
| Your laptop (like production) | set | `false` | `npm run worker:dev` in a second terminal |
| Production | set | `false` (**required**) | `npm run worker` as its own service |

`WORKER_IN_API` is in `config.ts`. In production the config check **refuses** it ("Run the
worker as its own process in production"). That way a busy API never slows the jobs down, and
a crashing job never takes the API with it.

In `server.ts`:
```ts
const workers = config.WORKER_IN_API && config.REDIS_URL ? startWorkers() : [];
if (workers.length) logger.info('Job worker running inside the API (WORKER_IN_API=true)');
```

## 3. The Paystack webhook

### 3.1 Setting it up in Paystack

In the Paystack dashboard, go to **Settings → API Keys & Webhooks**:

- **Test Webhook URL**: `https://<your-api-domain>/webhooks/paystack/test`
- **Live Webhook URL**: `https://<your-api-domain>/webhooks/paystack/live`

Paystack can't reach `localhost`. To receive real test webhooks on your laptop, open a tunnel
(for example `cloudflared tunnel --url http://localhost:4000`, or `ngrok http 4000`) and put
the tunnel's `https://…/webhooks/paystack/test` address in the Test Webhook URL. You rarely need
this, because the status poll (section 5) confirms payments without any webhook.

### 3.2 The signature

Paystack sends a header `x-paystack-signature`. It is the **HMAC-SHA512** of the **exact
request body bytes**, keyed with the **secret key** of that mode (`sk_test_…` or `sk_live_…`),
written in hex.

In `lib/paystack.ts`:
```ts
export function webhookSecret(mode: Mode): string {
  const key = mode === 'LIVE' ? config.PAYSTACK_SECRET_KEY_LIVE : config.PAYSTACK_SECRET_KEY_TEST;
  if (config.PAYSTACK_MOCK) return key || `pv_mock_webhook_${mode.toLowerCase()}`;
  return paystackSecret(mode);
}

export function signWebhook(mode: Mode, rawBody: Buffer | string): string {
  return crypto.createHmac('sha512', webhookSecret(mode)).update(rawBody).digest('hex');
}

export function validWebhookSignature(mode: Mode, rawBody: Buffer, signature: string): boolean {
  let expected: string;
  try { expected = signWebhook(mode, rawBody); } catch { return false; }  // no key for this mode
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
```

- **`timingSafeEqual`** takes the same time whether the first or the last character differs.
  A normal `===` stops at the first difference. An attacker can time many attempts and guess
  the signature one character at a time.
- The **mode is in the URL**. An event sent to `/test` is checked with the **test** key only.
  A live-signed body sent to `/test` fails, and so does the other way round.
- In mock mode, with no key in `.env`, a fixed local secret is used so the fake events can
  still be signed and checked.

### 3.3 Why the route comes before `express.json()`

If the JSON parser reads the body first, the original bytes are gone. `JSON.stringify` of the
parsed object is **not** byte-for-byte the same (spacing, key order, escaped characters), so the
signature would never match. In `app.ts`:

```ts
app.use('/webhooks/paystack', paystackWebhookRouter);   // ← before
app.use(express.json({ limit: '100kb' }));
```
and the route reads the body itself, as raw bytes:
```ts
paystackWebhookRouter.post('/:mode', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => { … });
```

### 3.4 `routes/webhooks/paystack.ts`

| Situation | Answer |
|---|---|
| `:mode` not `test` or `live` | 404 |
| Missing or wrong signature | **401** `bad_signature` (logged as a warning), nothing stored |
| Signature right, body not a Paystack event | 400 `bad_payload` |
| New event | stored, job queued, **200** `{ "ok": true }` |
| The same event again (Paystack retries) | **200**, nothing new happens |

Always answer **200** for an event you have stored, even one you don't act on. Anything else
makes Paystack retry for up to 72 hours.

### 3.5 `receivePaystackWebhook(mode, raw, signature)` in `services/paystack-events.ts`

1. Check the signature (above). If it fails, return `'bad_signature'`.
2. `JSON.parse` the body. It must have `event` (a string) and `data` (an object).
3. Build the **dedupe key**: `${mode}:${event}:${data.id ?? data.reference}`. Paystack's
   `data.id` is its own transaction id, so the same event always gives the same key.
4. Insert a `WebhookEventIn` row. `dedupeKey` is **unique** in the database. If the insert fails
   with a unique error (Prisma `P2002`, see `isUniqueError`), this is a repeat, so return
   `'duplicate'`. The database decides, so two copies arriving at the same moment are still
   stored once.
5. **The card's `authorization_code` is removed before saving** (`withoutSecrets`). That code
   can charge the card again, so it must never sit in a log table in plain text. It is stored
   only encrypted, in `PaymentAuthorization`.
6. `enqueue('paystack.event', { eventId }, 'evt-' + eventId)` and return `'queued'`.

### 3.6 `processPaystackEvent(eventId)`: the job

```ts
const ev = await db.webhookEventIn.findUnique({ where: { id: eventId } });
if (!ev || ev.processedAt) return;                 // already done: safe to run twice
if (ev.event === 'charge.success' && reference.startsWith('pv_')) {
  const r = await confirmPayment(ev.mode, reference);
  if (r.outcome === 'pending') throw new Error('Paystack does not show this payment as successful yet');
}
await db.webhookEventIn.update({ where: { id: ev.id }, data: { processedAt: new Date(), error: null } });
```

- Only references starting with **`pv_`** are ours. A merchant's other Paystack sales also send
  webhooks to the same account. They are stored and marked processed, nothing else.
- If verify doesn't agree yet (`pending`), the job **throws** so BullMQ retries it later.
- On any error the message is saved in `WebhookEventIn.error`, then re-thrown for the retry.
  To find stuck events: `processedAt IS NULL AND error IS NOT NULL`.
- Other events (`charge.failed`, `refund.processed`, `transfer.*`…) are stored and marked
  processed. They get handlers in later milestones.

## 4. `confirmPayment(mode, reference)`: the heart of M5

`services/payments.ts`. Read the comment at the top of the file: it is the whole algorithm in
six lines.

### 4.1 The outcomes

| `outcome` | Meaning |
|---|---|
| `unknown` | Not one of our references, or it belongs to the other mode |
| `already` | Already SUCCESS (a webhook and the poll both arrived) |
| `pending` | Paystack doesn't show it as paid (yet): `abandoned`, `ongoing`, `pending`… |
| `failed` | Paystack says `failed`. The transaction becomes FAILED with `failureReason` = Paystack's `gateway_response` |
| `review` | Money arrived but something is wrong. `needsReview = true`, `reviewNote` says why, **no plan is made** |
| `completed` | The plan was created. `planId` is returned |

### 4.2 Step by step

1. Find the `Transaction` by `paystackRef`. It must exist and have the same mode.
2. `SUCCESS` already → `already`. `needsReview` already → `review` (a person is on it).
3. `paystack.verify(mode, reference)`.
4. Not `success` → `failed` (only if Paystack says `failed`) or `pending`.
5. Kind is `INSTALLMENT` → `completeInstallment` (chapter 15). Any other kind (`PAYOFF`, until
   the customer portal) → `review`. We never drop money silently.
6. **Checks** (`paymentProblems`). Any problem → `review`:
   - `amount` is exactly `txn.amountKobo`
   - `currency` is exactly the checkout's currency
   - if Paystack names a subaccount, it is **this store's** subaccount for this mode
   - fees are not larger than the payment
7. **One database transaction** (section 4.4).
8. After it commits: an audit entry `plan.created` and three emails (section 4.7).

Why check amount and subaccount if Paystack already took the money? A buyer can change the
amount in the browser before the payment starts. A bug could send money to the wrong store. If
we accept a smaller payment, the plan would not add up. Flagging is safe: the money is there,
and a person decides what to do.

### 4.3 Who gets what: `splitOf` and the ledger

`/pay` creates the Paystack transaction with the store's **subaccount**, our cut as
`transaction_charge` (`pvFeeKobo` from the frozen quote), and `bearer: subaccount`, so the store
pays Paystack's fee. Paystack's verify answer then shows the real numbers:

```ts
export function splitOf(v, expectedPvFeeKobo): Split {
  const amountKobo = BigInt(v.amount);
  const paystackFeeKobo = BigInt(v.fees ?? v.fees_split?.paystack ?? 0);
  const pvFeeKobo = v.fees_split?.integration != null ? BigInt(v.fees_split.integration) : expectedPvFeeKobo;
  return { amountKobo, paystackFeeKobo, pvFeeKobo, merchantNetKobo: amountKobo - paystackFeeKobo - pvFeeKobo };
}
```

A worked example: ₦143,000 paid today, Paystack fee ₦2,000 (1.5% + ₦100, capped at ₦2,000),
our fee ₦2,145.

| Ledger `account` | `amountKobo` | Meaning |
|---|---|---|
| `CUSTOMER_PAYMENT` | +14,300,000 | Money in from the buyer |
| `PAYSTACK_FEE` | −200,000 | Kept by Paystack |
| `PV_REVENUE` | −214,500 | Our share |
| `MERCHANT_SETTLEMENT` | −13,885,500 | Paid out to the store |
| **Sum** | **0** | Must always be 0 |

This is **double-entry bookkeeping**: every kobo that comes in is matched by where it went.
`ledgerLines(split)` makes these rows. It always keeps the first line and drops zero lines (for
example a ₦0 fee). If the ledger for any transaction does not add up to 0, something is wrong.
The daily reconciliation (later) checks this.

### 4.4 Inside the database transaction

```ts
await db.$transaction(async (tx) => {
  await lock(tx, 'CheckoutSession', session.id);   // SELECT … FOR UPDATE
  await lock(tx, 'Transaction', txn.id);
  const fresh = await tx.transaction.findUniqueOrThrow(…);
  if (fresh.status === 'SUCCESS') return { outcome: 'already', planId: fresh.planId };
  …
});
```

**Why lock?** The webhook (in the worker) and the checkout page's poll (in the API) often arrive
in the same second. Both see `PENDING`. Without the lock both would create a plan.
`SELECT … FOR UPDATE` makes the second one **wait** until the first commits. It then reads the
row again, sees `SUCCESS`, and stops. Always lock in the **same order** (session, then
transaction) everywhere. Two pieces of code locking in opposite orders can wait for each other
forever (a deadlock).

Then, in order:

1. **Paid twice?** If the checkout already has a plan (the buyer paid in two tabs), this second
   payment is real money. It is marked SUCCESS and its ledger is written, but it is **flagged**
   with "This checkout was already paid by another payment. Refund this one." No second plan.
   `Plan.checkoutId` is unique, so the database would refuse a second plan anyway.
2. **Save the card**, but only when Paystack says `reusable: true` and the channel is `card`
   (a bank transfer can't be charged again):
   - `authorizationCodeEnc = encrypt(authorization_code)` (AES-256-GCM, chapter 05)
   - `last4`, `expMonth`, `expYear`, `cardType`, `bank`, `signature`
   - Paystack's `signature` is a fingerprint of the card. The same buyer paying with the same
     card again **updates** the existing row instead of adding a copy.
3. **Create the plan from the frozen quote** (`quoteFromJson(session.quote)`). Never
   recalculate: the buyer agreed to these exact numbers.
   - `terms` keeps everything the plan was sold under: currency, a copy of the store's rules,
     our fee settings, and the quote. Later rule changes never change an existing plan.
   - `consent` is copied from the checkout: agreement version and hash, the consent text,
     autopay, when, IP and browser.
   - `autopay` is true only if the buyer allowed it **and** a reusable card was saved.
   - Installment 1 is `PAID`, through `nextInstallmentStatus('UPCOMING', 'PAID')`. The plan's
     status comes from `settlePlanStatus` (chapter 10), never written by hand. For a
     one-payment plan that makes it `COMPLETED` straight away.
   - `nextDueDate` = installment 2's due date (null if there is none).
4. **Transaction** → `SUCCESS`, with `paidAt`, `channel`, the real fees, `planId`,
   `installmentId`, and `raw` (Paystack's answer without the secret code).
5. **Ledger** rows.
6. **Checkout** → `COMPLETED`.

If anything throws, **all** of it is undone. There is never a plan without its ledger, or a
paid transaction without its plan.

### 4.5 What `review` means in practice

A flagged transaction has `needsReview = true` and a `reviewNote`, and an audit entry
`payment.flagged` is written. The buyer's checkout shows a note that we are checking. Staff see them in the
console's Payments page and close them with a note (chapter 18). In SQL:
```sql
SELECT "paystackRef", "reviewNote", "amountKobo", "createdAt" FROM "Transaction" WHERE "needsReview" ORDER BY "createdAt" DESC;
```

### 4.6 Failed payments

A declined card gives verify `status: "failed"`. The transaction becomes `FAILED` with
`failureReason` (for example "Declined"). The checkout session stays `PAYMENT_PENDING`, so the
buyer can press "Agree and pay" again. That makes a **new reference** and a new transaction
(chapter 11, step D).

### 4.7 The emails after a new plan

Sent only **after** the database transaction commits. Never send an email about something that
might still be rolled back. Each one has a dedupe key, so a repeat call never sends twice.

| Template | To | Dedupe key | Says |
|---|---|---|---|
| `customer_plan_created` | buyer | `plan-created-<planId>` | Plan summary, the full schedule, the saved card, when they get the item, the store's contact |
| `customer_payment_receipt` | buyer | `receipt-<transactionId>` | Amount, installment 1 of N, date, card, reference, what's left, the next payment |
| `merchant_new_plan` | store | `merchant-new-plan-<planId>` | Buyer's name and email, item, plan, first payment, the store's release rule, a TEST flag, link to the dashboard |

"When they get the item" depends on the store's `releasePolicy` (`ON_FIRST_PAYMENT`,
`ON_FULL_PAYMENT`, `MERCHANT_DECIDES`). The texts are in `RELEASE_BUYER` and `RELEASE_STORE`
in `payments.ts`. The templates themselves are in `services/templates.ts` (chapter 13).

## 5. The status poll: confirming without a webhook

See chapter 11, step E. `GET /v1/checkout/sessions/:id/status?reference=pv_…` calls
`confirmPayment` itself, at most every 5 seconds per reference:

```ts
if (txn.status === 'PENDING' && s.status === 'PAYMENT_PENDING'
    && (await redis.set(`confirm:${reference}`, '1', 'EX', 5, 'NX')) === 'OK') {
  try { await confirmPayment(s.mode, reference); }
  catch (err) { req.log.warn(…); }   // the next poll tries again
}
```

`SET … NX` only succeeds if the key does not exist. So even if the page polls every second, we
call Paystack at most once every 5 seconds per payment.

Thanks to this, **real Paystack test payments work on localhost** without a tunnel. Set
`PAYSTACK_MOCK=false`, use your `sk_test_…` key and a real test subaccount, and pay with
Paystack's test card (`4084 0840 8408 4081`, any future expiry date, CVV `408`). Paystack's
docs list more test cards, for example ones that ask for a PIN or OTP, or that are declined.

## 6. Mock payments (`PAYSTACK_MOCK=true`)

`POST /v1/sandbox/mock-pay/:reference` with `{ "outcome": "success" | "failed" }`. This is
`routes/public/sandbox.ts`, mounted at `/v1/sandbox`.

- Answers **404** unless `PAYSTACK_MOCK=true`. In production the endpoint does not exist.
- 30 calls per minute per IP. **404** if the reference is unknown. **409** `not_pending` if the
  payment is already finished.
- It calls `mockPayment()` in `lib/paystack.ts`. That builds the same answer Paystack's verify
  would give and saves it in Redis as `mockpay:<reference>` for 24 hours:
  - fees estimated with `estimatePaystackFee`, and `fees_split` with our fee and the store's share
  - a fake reusable card `AUTH_mock…`, last4 `4081`, Visa
  - a card `signature` made from the email, so the same buyer gets the "same card"
  - `gateway_response` `Approved` or `Declined`
- The mock `paystack.verify` reads that key. If there is nothing yet, it answers `abandoned`,
  just like Paystack for an unpaid reference.
- For a success it then builds a `charge.success` body, **signs it** with `signWebhook`, and
  passes it to `receivePaystackWebhook`. The real code then runs: signature, dedupe, queue,
  worker, verify, plan.

So the only fake part is Paystack itself. Everything after it is the production code path.

## 7. Notifications now go through the queue

`notify()` (chapter 13) used to send the email inside the request. Now:

```ts
export async function notify(n: NotifyInput) {
  const row = await db.notification.create({ data: { …, dedupeKey: n.dedupeKey, planId: n.planId ?? null } });
  // a unique error on dedupeKey means "already queued or sent": return quietly
  await enqueue('notify.send', { notificationId: row.id }, `notify-${row.id}`);
}

export async function sendNotification(notificationId: string) {     // the job
  const n = await db.notification.findUnique({ where: { id: notificationId } });
  if (!n || n.status === 'sent') return;                              // never send twice
  // render → sendEmail → status 'sent' (or 'failed' + error, then throw so the queue retries)
}
```

`Notification.planId` links messages to a plan, so later screens can show "emails sent about
this plan".

## 8. Environment variables added

| Name | Example | Meaning |
|---|---|---|
| `WORKER_IN_API` | `true` | Development only: the API also runs the job workers. Refused in production |

Also see chapter 03. `REDIS_URL` now also decides whether jobs are queued (set) or run inline
(empty).

## 9. Tests

| File | What it proves |
|---|---|
| `test/unit/payments-pure.test.ts` | `splitOf`, `ledgerLines` (sums to 0, zero lines dropped), `withoutSecrets`, `paymentProblems`, webhook signatures (right, wrong, other mode) |
| `test/integration/payments.test.ts` | The whole flow through the real routes, with mock Paystack and inline jobs |

The integration tests, one by one:

1. Pay → plan with the right installments (#1 PAID), card saved **encrypted**, ledger sums to 0,
   3 emails, event stored **without** `authorization_code`.
2. The same webhook sent 5 times → one plan.
3. Bad, empty or live-signed signature → 401, nothing stored.
4. No webhook at all → the status poll confirms and creates the plan.
5. Declined card → FAILED, the checkout says so, retrying works.
6. Amount doesn't match → REVIEW, no plan.
7. Wrong subaccount → REVIEW, no plan.
8. Paid twice → one plan, the second payment flagged "Refund this one".
9. A `charge.success` for a reference that isn't ours → ignored, marked processed.
10. The mock pay endpoint only accepts pending payments (409), and unknown ones get 404.

```bash
npm run test:integration -- payments
npm run test:unit -- payments-pure
```

## Check

1. `.env` has `REDIS_URL=redis://127.0.0.1:6379/2`, `PAYSTACK_MOCK=true`, `WORKER_IN_API=true`.
2. `npm run dev`. The log shows `Job worker running inside the API (WORKER_IN_API=true)`.
3. Do the demo shop walkthrough (chapter 19, section 5) up to the mock pay page.
4. Press **Decline card**. You are back on step 2 with "Your payment didn't go through
   (Declined). No money was taken."
5. Tick the agreement, press **Agree and pay** again, then **Pay**. You see "You're all set".
6. In Prisma Studio (`npx prisma studio`):
   - `Plan`: one row, `ACTIVE`, `amountPaidKobo` = the first payment, `nextDueDate` one month on.
   - `Installment`: #1 `PAID`, the rest `UPCOMING`.
   - `Transaction`: the declined one `FAILED` "Declined", the paid one `SUCCESS` with fees.
   - `LedgerEntry`: four rows for the paid one, adding up to 0.
   - `PaymentAuthorization`: last4 `4081`. `authorizationCodeEnc` is unreadable (encrypted).
   - `Notification`: `customer_plan_created`, `customer_payment_receipt`, `merchant_new_plan`,
     all `sent`.
   - `WebhookEventIn`: one `charge.success`, `processedAt` set. Its payload has **no**
     `authorization_code`.
