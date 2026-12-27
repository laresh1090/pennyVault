# 17. Merchant server API and webhooks

At the end of this chapter:

- A store's **own server** can talk to PennyVault with its **secret key**
  (`Authorization: Bearer sk_test_...`):
  - create a checkout with a price it decides (`POST /v1/sessions`);
  - read a plan, or find plans by its own order number (`merchantRef`);
  - mark the item as handed over (`POST /v1/plans/:id/release`).
- The store adds up to five **webhook endpoints** per mode (Settings → Webhooks). When something
  happens to a plan, PennyVault **POSTs a signed JSON event** to each of them, and tries again
  after 1m, 5m, 30m, 2h, 6h and 24h if the store's server doesn't answer 2xx.
- The dashboard can **send a test event**, show the **delivery log** (what was sent, the answer,
  the next try), and **send a delivery again**.
- The widget can open a session the store's server made (`data-session="cs_..."`).

This is milestone **M9**.

Full files: [routes/api/server.ts](appendix/backend/src/routes/api/server.ts.md),
[routes/merchant/webhooks.ts](appendix/backend/src/routes/merchant/webhooks.ts.md),
[services/merchant-webhooks.ts](appendix/backend/src/services/merchant-webhooks.ts.md),
[services/webhook-rules.ts](appendix/backend/src/services/webhook-rules.ts.md),
[services/api-views.ts](appendix/backend/src/services/api-views.ts.md),
[lib/safe-fetch.ts](appendix/backend/src/lib/safe-fetch.ts.md) (`postJson`).

---

## 1. Two keys, two jobs

Every store has two keys per mode (chapter 08):

| Key | Where it lives | What it can do |
|---|---|---|
| `pk_test_...` / `pk_live_...` (public) | In the store's web pages, in the widget's `<script>` tag | Show the button, start a checkout from a page |
| `sk_test_...` / `sk_live_...` (secret) | Only on the store's server | Everything in this chapter |

We never store the secret key itself, only its SHA-256 (`ApiKey.secretKeyHash`). So the check is
"hash what was sent, look it up":

```ts
// routes/api/server.ts
const SECRET = /^Bearer (sk_(?:test|live)_[A-Za-z0-9]{20,64})$/;

const m = SECRET.exec(req.get('authorization') ?? '');
if (!m) throw new AppError(401, 'invalid_key', 'Send your secret key: "Authorization: Bearer sk_test_..."');
const key = await db.apiKey.findUnique({ where: { secretKeyHash: sha256(m[1]) }, include: { merchant: { include: { rules: true } } } });
```

Then `requireSecretKey`:
- refuses an unknown or old key (401 `invalid_key`; rolling a key in Settings → Integration
  stops the old one at once), a suspended or rejected store (403), and a live key
  while live mode is off (403);
- rate-limits per key: 300 requests a minute (`api:<keyId>`);
- sets `req.merchant`, `req.mode` (from the key: a test key only ever sees test data),
  `req.apiKey` and `req.apiRules`.

### 1.1 Why no cookies, CORS or `requireJson` here

These routes are for servers, not browsers. There are **no CORS headers**, so a browser page
can't read the answers, which is right: a secret key in a web page is a leaked key.

The dashboard's `requireJson` check (chapter 06) exists to stop cross-site form posts riding on
the dashboard **cookie**. A Bearer key isn't sent by the browser on its own, so that risk doesn't
exist here, and `POST /v1/plans/:id/release` has no body at all. The router is mounted without
it:

```ts
// app.ts (after the sandbox routes)
app.use('/v1', serverApiRouter);
```

## 2. Server sessions

Some stores don't want the price to come from the web page (a page can be edited in the
browser). They turn on **"server sessions only"** (chapter 08, `SERVER_SESSION`). Their server
then creates the checkout:

```bash
curl -X POST http://localhost:4000/v1/sessions \
  -H "Authorization: Bearer sk_test_..." -H "Content-Type: application/json" \
  -d '{"item":{"name":"Fridge","priceKobo":"45000000"},"merchantRef":"ORDER-1042","returnUrl":"https://shop.example/thanks"}'
```

The body is either:
- `product`: a catalog product's id **or** SKU, or
- `item`: `{ name, priceKobo, imageUrl? }`, any item at the price the server sets.

Plus `merchantRef` (the store's order number, max 100), `returnUrl` and `expiresInMinutes`
(5 to 1440, default 60).

`returnUrl` may be an `https://` page **or an app link** (`myapp://paid`): a phone app can open
the checkout and get the buyer back. The dangerous schemes are refused: `javascript:`, `data:`,
`vbscript:`, `file:`, `blob:`, `about:`.

The price goes through the **same checks as any checkout** (`resolveForDashboard`, chapter 11):
installments set up, the store's price limits, plan lengths that fit. A failure answers
**422** with the reason (`not_enabled`, `unknown_product`, `price_below_minimum`...). The
"server sessions only" rule is skipped, because this *is* a server session.

The answer (201):

```json
{
  "id": "cmx...",
  "object": "checkout_session",
  "status": "OPEN",
  "mode": "test",
  "checkoutUrl": "http://localhost:3000/checkout/cmx...",
  "expiresAt": "...",
  "merchantRef": "ORDER-1042",
  "returnUrl": "https://shop.example/thanks",
  "item": { "name": "Fridge", "productId": null, "priceKobo": "45000000", "currency": "NGN", "imageUrl": null },
  "plans": [ { "tenure": 3, "...": "..." } ]
}
```

The store sends the buyer to `checkoutUrl`, or hands the id to the widget (section 2.1).
`GET /v1/sessions/:id` shows the status (`EXPIRED` is worked out from `expiresAt`), the chosen
`tenure` and, once paid, the `planId`.

The session row gets `source: 'server'` and the new `returnUrl` column (chapter 04).

### 2.1 The widget with a server session

```html
<div data-pennyvault data-session="cmx..."></div>
<script src="https://pay.pennyvault.com/v1/pv.js" data-key="pk_test_..."></script>
```

The widget calls `POST /v1/widget/session/:id?key=pk_...` with `{ pageUrl }` instead of resolving
the page's product. It answers the same shape as the normal resolve (`available`, `item`,
`from`, `plans`) plus `checkoutUrl`, and the button opens that URL. It answers
`{ available: false, reason }` with `unknown_session` (wrong id, wrong store or mode),
`session_closed` (paid, cancelled or expired) or `no_plans`. These are answers, not errors, so a
stale id hides the button instead of breaking the page.

The first page that loads it is recorded as the session's `pageUrl` (only if it's one of the
store's allowed websites), so the checkout knows which page to message when it closes.

The checkout page now gets both `returnUrl` and `pageUrl`. It sends its "closed"/"paid" messages
to the **page's** origin (`pageUrl`, else `returnUrl`) and only uses `returnUrl` for the "back to
the store" link. An app link has no web origin, so it is never used as a message target.

## 3. Reading plans

`GET /v1/plans/:id` and `GET /v1/plans` answer plans in one shape, `apiPlan()` in
`services/api-views.ts`. Webhook events use the same function, so a store's code reads one
format:

```json
{
  "id": "cmx...", "object": "plan", "mode": "test", "status": "ACTIVE",
  "merchantRef": "ORDER-1042", "sessionId": "cmx...",
  "item": { "name": "Fridge", "productId": null, "priceKobo": "45000000", "priceFromPage": false },
  "currency": "NGN", "tenure": 3, "totalKobo": "46350000",
  "amountPaidKobo": "15450000", "remainingKobo": "30900000", "paidCount": 1,
  "nextDueDate": "2027-01-15",
  "autopay": true,
  "release": { "policy": "ON_FIRST_PAYMENT", "status": "NOT_RELEASED" },
  "customer": { "id": "...", "firstName": "Ada", "lastName": "Obi", "email": "...", "phone": "..." },
  "installments": [ { "sequence": 1, "dueDate": "...", "amountKobo": "...", "lateFeeKobo": "0", "status": "PAID", "paidAt": "..." } ],
  "createdAt": "...", "completedAt": null, "cancelledAt": null
}
```

Money is a **string of kobo**, as everywhere (chapter 05). `remainingKobo` includes late fees.

The list takes `merchantRef`, `status`, `limit` (1 to 100, default 20) and `startingAfter`
(the last id of the page before). Newest first. The answer is
`{ "object": "list", "data": [...], "hasMore": true }`. Why a cursor and not page numbers? New
plans arrive at the top while someone pages through; a cursor never shows a plan twice.

```ts
take: q.limit + 1,                                       // one extra tells us hasMore
...(q.startingAfter ? { cursor: { id: q.startingAfter }, skip: 1 } : {}),
```

A `startingAfter` that isn't one of the store's plans answers 400, so the cursor can't be used to
probe other stores' ids.

`POST /v1/plans/:id/release` calls the same `releaseItem()` as the dashboard (chapter 14). The
audit row's actor is the **API key** (`actorType: 'API_KEY'`, `actorId` = the key's id), so the
activity feed shows it was the store's system, not a person.

## 4. Webhooks: the tables

Two tables that existed since chapter 04 got new columns (migration
`20261215090000_merchant_webhooks`):

```prisma
model WebhookEndpoint {
  id          String   @id @default(cuid())
  merchantId  String
  mode        Mode
  url         String
  description String?
  secretEnc   String           // the signing secret, encrypted (lib/crypto.ts)
  events      String[]         // empty = every event, including ones added later
  active      Boolean  @default(true)
  createdAt   DateTime @default(now())
  updatedAt   DateTime @default(now()) @updatedAt
  ...
}

model WebhookDelivery {
  id            String    @id @default(cuid())
  endpointId    String
  endpoint      WebhookEndpoint @relation(fields: [endpointId], references: [id], onDelete: Cascade)
  eventId       String           // evt_..., the same for every endpoint and every try
  event         String           // plan.created...
  payload       Json             // exactly what is sent
  status        String  @default("pending")   // pending | delivered | failed
  attempt       Int     @default(0)            // tries so far
  responseCode  Int?
  lastError     String?
  durationMs    Int?
  nextAttemptAt DateTime?        // when to try again (also the lease while sending)
  deliveredAt   DateTime?
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  @@unique([endpointId, eventId])
  @@index([status, nextAttemptAt])
}
```

Deleting an endpoint deletes its log (`onDelete: Cascade`). The `(status, nextAttemptAt)` index
is exactly what the retry run searches.

## 5. The events

| Event | Sent when | `data` |
|---|---|---|
| `plan.created` | The first payment went through and the plan exists | `{ plan }` |
| `payment.succeeded` | Any payment on a plan: first, monthly, early, payoff | `{ payment, plan }` |
| `payment.failed` | An automatic monthly charge was declined | `{ payment, plan }` |
| `payment.voided` | The store undid a payment it had recorded by hand (chapter 24) | `{ payment, plan }` |
| `plan.completed` | The last payment went through | `{ plan }` |
| `plan.paid_off` | The buyer paid everything off early | `{ plan, discountKobo }` |
| `plan.defaulted` | The plan passed the store's grace days | `{ plan, daysLate }` |
| `plan.cancelled` | The store cancelled the plan | `{ plan, reason, refundKobo }` |

Plus `webhook.test`, only from the "send test" button.

Every event has the same envelope:

```json
{ "id": "evt_3f9a...", "object": "event", "type": "payment.succeeded", "created": "2026-12-15T09:00:00.000Z", "mode": "test", "data": { ... } }
```

`payment` is `apiPayment()`: `reference`, `kind` (`FIRST_INSTALLMENT`, `INSTALLMENT`, `PAYOFF`),
`status`, `amountKobo`, `currency`, `sequence`, `paidAt`, and `failureReason` on a failed one.
(A transaction has no currency column; it is passed in from the plan's terms.)

### 5.1 Where they are fired

One line at the end of each place that already did the work. The event goes out **after** the
database change is committed and after the emails, so a slow merchant server never holds a
payment up:

| File | Function | Events |
|---|---|---|
| `services/payments.ts` | `completeFirstInstallment` | `plan.created`, then `payment.succeeded` |
| `services/payments.ts` | `completeInstallment` | `payment.succeeded`, `plan.completed` if it was the last |
| `services/payments.ts` | `installmentChargeFailed` | `payment.failed` |
| `services/payments.ts` | `completePayoff` | `payment.succeeded`, `plan.paid_off` |
| `services/collections.ts` | `runOverdue` (default path) | `plan.defaulted` |
| `services/plan-actions.ts` | `cancelPlan` | `plan.cancelled` |

`payment.failed` only covers automatic charges. A buyer who gives up on Paystack's page didn't
"fail" a payment; they just didn't pay yet.

### 5.2 `emitEvent`: record, then queue

```ts
export async function emitEvent(e: EventInput): Promise<void> {
  try {
    const endpoints = await db.webhookEndpoint.findMany({ where: { merchantId: e.merchantId, mode: e.mode, active: true } });
    const targets = endpoints.filter((ep) => !ep.events.length || ep.events.includes(e.type));
    if (!targets.length) return;
    const id = eventIdFor(`${e.mode}:${e.key}`);
    ...
    for (const ep of targets) {
      const made = await db.webhookDelivery.create({ ... }).catch((err) => { if (err.code === 'P2002') return null; throw err; });
      if (made) await enqueue('webhook.deliver', { deliveryId: made.id }, `wh-${made.id}-1`);
    }
  } catch (err) {
    logger.error(...);
  }
}
```

Four rules are packed in here:

1. **It never throws.** A webhook problem must never undo or fail a payment.
2. **`data` is a function.** Most stores have no endpoints; then the plan isn't even loaded.
3. **The event id comes from what happened**, not from a random number:
   `evt_` + the first 24 hex of SHA-256 of `"TEST:payment.succeeded:<txn id>"`. The Paystack
   webhook can arrive twice and the job can run twice (chapter 12); both times the id is the
   same, the unique `(endpointId, eventId)` index refuses the second row (`P2002`), and nothing
   is sent twice.
4. **The row comes before the job.** If Redis loses the job, the row is still there, and the
   retry run (section 6.2) finds it because `nextAttemptAt` is now.

`plan.defaulted` uses the key `<planId>:<oldest missed due day>`: a plan that defaults, catches
up and defaults again later gets a second event, but the daily job running twice doesn't.

## 6. Sending

### 6.1 The `webhook.deliver` job

```ts
const claimed = await db.webhookDelivery.updateMany({
  where: { id: d.id, status: 'pending', attempt: d.attempt },
  data: { attempt: d.attempt + 1, nextAttemptAt: new Date(now.getTime() + LEASE_MS) },
});
if (!claimed.count) return null; // another worker has this try
```

**Claiming by the try count**: only one worker can move `attempt` from 2 to 3, so one try is sent
once. The claim also pushes `nextAttemptAt` 15 minutes ahead (a **lease**): if the worker dies
in the middle, the retry run picks the row up again after that.

Then `send()`:
- signs the exact body (section 7);
- POSTs with `postJson()` from `lib/safe-fetch.ts`: https only, **no redirects followed**, the
  address checked against private networks again at send time (a name can point somewhere else
  tomorrow), 10 second timeout, the answer read up to 64 KB and the first 500 characters kept;
- any **2xx** is success. Anything else becomes a short error for the log, like
  `Answered 500: boom` or `No answer within 10 seconds.`.

Afterwards the row is `delivered`, or `pending` with the next try time, or `failed` after the
seventh try:

```ts
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 6 * 3_600_000, 24 * 3_600_000] as const;

export function nextAttemptAt(tries: number, now: Date): Date | null {
  const wait = RETRY_DELAYS_MS[tries - 1];
  return wait === undefined ? null : new Date(now.getTime() + wait);
}
```

So a store whose server is down gets events for about a day and a half before PennyVault gives
up. A turned-off endpoint gets nothing more: its waiting deliveries are marked failed with
"The endpoint is turned off."

### 6.2 Retries live in the database

The `webhook.deliver` queue has `attempts: 1`: BullMQ does **not** retry. Instead a repeatable
job, `webhooks.retry`, runs **every minute** (cron `* * * * *`, chapter 15) and queues every
`pending` row whose `nextAttemptAt` has come, 200 at a time:

```ts
for (const d of due) await enqueue('webhook.deliver', { deliveryId: d.id }, `wh-${d.id}-${d.attempt + 1}`);
```

Why not BullMQ's own backoff? Our delays are up to a day; a queue that is flushed or a Redis
that restarts without its data would lose them silently. In the database they survive anything,
and the dashboard can show "next try at 14:05" from the same column. The job id
`wh-<delivery>-<try>` means queueing the same try twice does nothing.

### 6.3 Private addresses while developing

To try webhooks on your own machine you need to send to `http://localhost:4242`. That is
normally refused twice: by `webhookUrlProblem` (https only) and by `safe-fetch` (private
address). The env var `WEBHOOKS_ALLOW_PRIVATE=true` (chapter 03) allows both, **only for test
mode**, and the config refuses to start with it in production. Live endpoints are always public
https.

## 7. The signature

```
X-PennyVault-Signature: t=1734250000,v1=5f2c...e9
```

- `t`: when we sent it, in Unix seconds;
- `v1`: HMAC-SHA256 of `"<t>.<the exact body>"` with the endpoint's signing secret, as hex.

The store's server recomputes `v1` from the **raw** body (before any JSON parsing, which could
change spacing) and compares in constant time. It also refuses a `t` more than 5 minutes away
from now, so a recorded request can't be replayed later. `verifySignature()` in
`webhook-rules.ts` is the reference, and the docs page shows the same in Node.

Other headers: `X-PennyVault-Event`, `X-PennyVault-Event-Id`, `X-PennyVault-Delivery`,
`User-Agent: PennyVault-Webhooks/1.0`.

The secret is `whsec_` + 32 random characters, stored **encrypted** (not hashed: we need it to
sign). It is shown once when the endpoint is made; the dashboard can show it again or **roll** it
(the old one stops at once).

What the store should do (written in the docs page):
1. Check the signature, answer 2xx quickly, do slow work afterwards.
2. Ignore an event id it already handled (retries and "send again" reuse the id).
3. Not rely on order. Fetch the plan (`GET /v1/plans/:id`) when the current state matters.

## 8. Dashboard routes

All under `/v1/merchant/webhooks`, for **OWNER, ADMIN and DEVELOPER** (`can('developer')`),
scoped to the dashboard's mode like everything else (chapter 14):

| Route | What |
|---|---|
| `GET /webhooks` | Endpoints, with the last delivery and failures in the last 7 days; the event list; `max` |
| `POST /webhooks` | `{url, description?, events?}` → 201 `{endpoint, secret}`; 409 `too_many_endpoints` after 5 |
| `PATCH /webhooks/:id` | `{url?, description?, events?, active?}` |
| `DELETE /webhooks/:id` | With its log |
| `GET /webhooks/:id/secret` | `{secret}`, `Cache-Control: no-store` |
| `POST /webhooks/:id/roll-secret` | A new `{secret}` |
| `POST /webhooks/:id/test` | Sends `webhook.test` now, once, and answers the delivery (10 a minute) |
| `GET /webhooks/:id/deliveries?status=` | The last 50 (`all`, `pending`, `delivered`, `failed`) |
| `GET /webhooks/deliveries/:id` | One delivery with the exact payload |
| `POST /webhooks/deliveries/:id/redeliver` | Send again now (10 a minute) |

A bad URL answers 400 `invalid_input` with `details.url`, so the form shows it under the field.
Created, updated, deleted and rolled are audited (`webhook.created`, `webhook.updated`,
`webhook.deleted`, `webhook.secret_rolled`). Like all dashboard writes, DELETE also needs
`Content-Type: application/json` (otherwise 415).

The frontend is `components/dashboard/webhooks-settings.tsx`: Settings → **Webhooks**.

## 9. Tests

`test/unit/webhook-rules.test.ts` (10 tests): the event list, event ids, retry times and giving
up, signature made and checked (wrong secret, changed body, too old, broken header), URL rules
(https, localhost only while developing, never for live), and `postJson` refusing private
addresses and http.

`test/integration/merchant-api.test.ts` (15 tests), with a small HTTP server on localhost as
the "store":
- secret key auth: missing, wrong, the public key sent by mistake, an old key after rolling,
  and no CORS headers;
- sessions: with an item, with a SKU, bad input and `returnUrl`, a server-only store, and the
  widget opening the session;
- plans: by `merchantRef`, one plan, release (audited as the API key), pages with
  `startingAfter`;
- endpoints: add, edit, limit, secret, roll, delete;
- send test and send again, with the signature checked by `verifySignature`;
- events: created and succeeded on the first payment, failed and completed on monthly charges,
  paid off, defaulted, cancelled, each once even when the work runs twice;
- retries: the store answers 500, the row waits 1 minute, the retry run sends it again; after
  the last try it is failed; turning the endpoint off stops it;
- isolation: another store's and the other mode's endpoints get nothing.

The integration tests run jobs inline (no Redis worker), so `emitEvent` sends at once.

## Check

1. `npm test`: all pass (412).
2. Start a tiny receiver that prints what it gets:
   ```bash
   node -e "require('http').createServer((q,s)=>{let b='';q.on('data',c=>b+=c);q.on('end',()=>{console.log(q.headers['x-pennyvault-event'],b);s.end('ok')})}).listen(4242)"
   ```
3. With `WEBHOOKS_ALLOW_PRIVATE=true` in `.env`, open Settings → **Webhooks** in test mode, add
   `http://localhost:4242/hook`, copy the secret, and click **Send test**: the receiver prints
   `webhook.test`, and the delivery log shows 200.
4. Make a plan with the demo shop (chapter 19, section 5): the receiver prints `plan.created` and
   `payment.succeeded`.
5. Stop the receiver and run the plan simulator's next payment (chapter 15): the log shows the
   delivery waiting with a next try. Start the receiver again; within a few minutes it arrives.
6. With your test secret key:
   ```bash
   curl -s http://localhost:4000/v1/plans?limit=2 -H "Authorization: Bearer sk_test_..."
   ```
   answers `{"object":"list","data":[...],"hasMore":...}`.
