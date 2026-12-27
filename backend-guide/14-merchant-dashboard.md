# 14. Merchant dashboard and plan actions

At the end of this chapter:

- The merchant dashboard shows **real numbers**: money collected, fees, open plans, what is still
  owed, the next payments due, and a feed of what happened.
- A store can list and search its **plans**, open one, and see the customer, the schedule, every
  payment with its fees, and the plan's history.
- A store can **send a reminder**, **mark the item released**, keep **private notes**, and
  **cancel** a plan, with an optional **refund** to the buyer's card through Paystack.
- A store can list its **customers** and its **payments**, filter payments by status and dates,
  and download them as a **CSV** spreadsheet.
- The Sandbox page can open a **test checkout** for any item and show an **event log**.

This is milestone **M6**.

Full files: [services/merchant-data.ts](appendix/backend/src/services/merchant-data.ts.md),
[services/plan-actions.ts](appendix/backend/src/services/plan-actions.ts.md),
[routes/merchant/plans.ts](appendix/backend/src/routes/merchant/plans.ts.md),
[routes/merchant/customers.ts](appendix/backend/src/routes/merchant/customers.ts.md),
[routes/merchant/sandbox.ts](appendix/backend/src/routes/merchant/sandbox.ts.md),
[lib/paystack.ts](appendix/backend/src/lib/paystack.ts.md) (refunds),
[services/templates.ts](appendix/backend/src/services/templates.ts.md) (two new emails),
[services/widget-resolve.ts](appendix/backend/src/services/widget-resolve.ts.md) (`resolveForDashboard`).

---

## 1. The one rule: every query is scoped

A dashboard request always belongs to **one store** and **one mode** (test or live). Every query
in this chapter filters by **both**:

```ts
// middleware/auth.ts
export function scope(req: Request): Scope {
  const { merchant, mode } = merchantCtx(req);
  return { merchantId: merchant.id, mode };
}
```

```ts
db.plan.findFirst({ where: { id, merchantId: s.merchantId, mode: s.mode } })
```

Why both:
- **merchantId**: without it, a store could open another store's plan just by changing the id
  in the address. That is the most common way dashboards leak data. A plan from another store
  answers `404`, exactly like a plan that doesn't exist, so nobody can even learn that it exists.
- **mode**: test plans must never show up in live numbers, or a store would see fake money in its
  real totals.

Never write `findUnique({ where: { id } })` in a merchant route. Always `findFirst` with the scope.

**Customers are shared.** A `Customer` row is per email and mode, not per store: the same buyer
can have plans at two stores. So a customer query never lists the customer table directly. It
starts from **this store's plans** (`plan.groupBy({ by: ['customerId'], where: scope })`) and only
shows plans and payments of this store. Store A never sees what the buyer did at store B.

## 2. Where each number comes from

`services/merchant-data.ts` holds every read. Its header states the money rule:

| Number | Source | Why |
|---|---|---|
| Collected, fees, you receive | `Transaction` (status SUCCESS, PARTIALLY_REFUNDED, REFUNDED) | What the card was really charged, convenience fee included |
| Refunded | `Transaction.refundedKobo` | Money given back |
| Still to pay, due in 30 days | `Installment.amountKobo + lateFeeKobo`, unpaid installments of open plans | What the plan is worth to the store (price + markup) |
| Plan counts | `plan.groupBy({ by: ['status'] })` | One query for every status |
| Needs review | `Transaction.needsReview = true` | Payments the system could not trust (chapter 12, section 4.5) |

Card checks (`CARD_CHECK`, chapter 16) are PennyVault's own ₦50 payments, refunded at once: every
read leaves them out (`STORE_KINDS`), so they never show in the store's totals, review counts,
activity, payments or CSV.

`PAID_STATUSES` includes `REFUNDED`: a payment that was refunded later still **came in**. The
refund is shown on its own line, so "collected" never goes down by surprise.

`completed` counts `COMPLETED` and `PAID_OFF` together: for the store, both mean "fully paid".

"Due in the next 30 days" uses `dueDate <= today + 30` (Lagos days, chapter 05). A payment due in
31 days is not in it, which is correct even if it looks surprising on the 14th of a month.

### 2.1 The functions

| Function | Used by | Returns |
|---|---|---|
| `overview(s, currency)` | `GET /overview` | Money sums, payment count, plan counts, outstanding, due in 30 days, the next 6 payments, needs-review count, 8 activity events |
| `badges(s)` | `GET /badges` | `{ activePlans, needsReview }` for the sidebar |
| `recentActivity(s, currency, {take, planId?})` | overview, plan detail, sandbox | A merged, newest-first feed (2.2) |
| `listPlans(s, {filter, q, page})` | `GET /plans` | 25 plans a page, total, counts per filter |
| `planDetail(s, id, currency)` | `GET /plans/:id` | Plan, customer, card, schedule, payments, refundable amount, activity |
| `listCustomers(s, {q, page})` | `GET /customers` | Customers with plans here, plans count, paid, outstanding |
| `customerDetail(s, id)` | `GET /customers/:id` | That customer's plans and payments **here** |
| `listPayments(s, {filter, from, to, page})` | `GET /transactions` | 25 payments a page, total, sums |
| `paymentsCsv(s, currency, {...})` | `GET /transactions?format=csv` | The CSV text (section 5) |

All of them run their independent queries with `Promise.all`, so a page costs one round trip of
the slowest query, not the sum of all of them.

### 2.2 The activity feed

There is no "events" table. The feed is built from two things that already exist:

1. **Transactions** (not PENDING): "Payment received", "Payment failed (Declined)", "Refund".
2. **Audit log** entries with these actions: `plan.created`, `plan.cancelled`, `plan.released`,
   `plan.reminded`, `plan.refund_failed`, `payment.flagged`, and since M8 the buyer's own actions
   in the portal: `plan.paid_off`, `plan.card_changed`, `plan.autopay_changed` (chapter 16). Since M9 a release
   can also come from the store's server (`actorType: 'API_KEY'`, chapter 17).

The audit log has no `mode` column. So the code looks up the plans (or the transactions) the
entries point at, **with the mode and store in the query**, and drops every entry whose target
is not found. That is how a live dashboard never shows a test event.

Both lists are merged, sorted newest first and cut to `take`.

### 2.3 Plan filters and search

```ts
export const PLAN_FILTERS = {
  all: undefined,
  active: ['ACTIVE'],
  overdue: ['OVERDUE'],
  defaulted: ['DEFAULTED'],
  completed: ['COMPLETED', 'PAID_OFF'],
  cancelled: ['CANCELLED'],
};
```

The route validates `?status=` against these keys with `z.enum`, so an unknown filter is a
`400 invalid_input`, never an unfiltered list.

Search (`?q=`) splits the text into words (at most 5). **Every word** must match the customer's
first name, last name, email or phone. So "ada buyer" finds Ada Buyer, and "ada smith" does not.
The plan id also matches. The counts per filter (the numbers on the tabs) come from one
`groupBy` with the same search applied, so the tabs always agree with the list.

## 3. Plan actions (`services/plan-actions.ts`)

Every action:
- loads the plan **with the scope** (`loadPlan` → `404` if not this store's),
- checks the status with `plan-state.ts` (never `if (status === ...)` scattered in routes),
- writes an **audit** entry with who did it and their IP.

### 3.1 Who may do what

| Permission | Roles | Actions |
|---|---|---|
| `read` | every role | All the reads in this chapter, the sandbox |
| `plans_write` | OWNER, ADMIN, SUPPORT | Remind, release, notes |
| `plans_cancel` | OWNER, ADMIN, FINANCE | Cancel (it can move money) |

SUPPORT can talk to customers but cannot give money back. FINANCE can refund but does not
handle the customer conversation. A DEVELOPER only reads. These lists live in
`middleware/auth.ts`, next to the other permissions (chapter 06).

### 3.2 Send a reminder

1. The plan must be open (`409 plan_closed`).
2. The next **unpaid** installment is the one to remind about (`409 nothing_due` if none).
3. The dedupe key is `remind-manual-<installmentId>-<YYYY-MM-DD>`. If a notification with that
   key exists, `409 already_reminded`. So a store can remind **once a day per payment**, however
   many times someone clicks.
4. The amount in the email is the installment's **charge** (from the plan's frozen quote,
   `plan.terms.quote.schedule`, which includes any convenience fee) plus any late fee. That is
   what the card will be charged, so that is what the buyer must see.
5. If the payment is late (or failed), the email says "please pay **now**"; otherwise "**on**
   14 January 2027". If autopay is on it names the card ("Visa card ending 4081").

We check the key first instead of relying only on `notify`'s quiet de-duplication, because the
store must be **told** that nothing was sent. A silent "OK" would make them think the buyer got
a second email.

### 3.3 Mark the item released

The store hands the item over (some stores only do it after the last payment, some after the
first). `releaseStatus` goes from `NOT_RELEASED` to `RELEASED`.

```ts
const updated = await db.plan.updateMany({
  where: { id: p.id, releaseStatus: 'NOT_RELEASED' },
  data: { releaseStatus: 'RELEASED' },
});
if (!updated.count) throw conflict('already_released', ...);
```

The `where` includes the old value. If two people click at the same moment, only one update
matches; the other gets `409 already_released`. This "compare and set" is cheaper than a lock
and is enough for a single column.

It can't be undone from the dashboard (the item is physically gone). A cancelled plan answers
`409 plan_closed`.

### 3.4 Notes

Free text, up to 2,000 characters, for the store's team only (never shown to the buyer). An
empty text clears them. The audit entry records **only the length**, never the text: notes may
contain phone numbers or addresses, and the audit log is kept for a long time.

### 3.5 Cancel, with or without a refund

This is the most dangerous action in the dashboard: it moves money. Read it slowly.

**Input:** `refundKobo` (0 to what can be refunded) and a `reason` (3 to 300 characters, shown
to the buyer in the email).

**Step 0. One at a time.** A Redis lock `lock:plan-cancel:<id>` (`SET NX EX 120`). A second
cancel while the first is running gets `409 busy`. Without it, a double click could send two
refunds to Paystack.

**Step 1. Checks.** The plan must be open (`409 plan_closed`). The refund can't be more than
`refundableOf(txns)`: successful (or partly refunded) payments, minus what was already refunded,
**not counting flagged payments** (those are for support to sort out). Too much →
`400 refund_too_large` with `details.refundableKobo`.

**Step 2. Spread the refund over the payments.** Paystack refunds one **payment** at a time, by
its reference, up to that payment's amount. `allocateRefund` takes the newest payment first:

```
payments: #1 ₦143,000 (Dec), #2 ₦114,400 (Jan)   refund ₦200,000
  → #2 ₦114,400 (all of it), then #1 ₦85,600
```

Newest first because the newest payment is the most likely to still be refundable at Paystack
and the least likely to be in a settlement that has already reached the store's bank.

**Step 3. Ask Paystack first.** For each slice, `paystack.refund(mode, { transaction:
reference, amount, merchant_note, customer_note })` (`POST /refund`). Only when **every** refund
was accepted do we touch the plan.

Why this order? The opposite (cancel the plan, then refund) can leave a plan cancelled with the
buyer's money not returned, and the store would not even see a button to try again. In our order,
if Paystack refuses:
- the refunds that **were** accepted are recorded (that money did leave),
- the plan stays **open**, so the store can try again for the rest,
- an audit entry `plan.refund_failed` appears in the activity feed,
- the answer is `502 refund_failed` with a message that says exactly how much was refunded and
  `details.refundedKobo`.

**Step 4. One database transaction** for everything else:

```ts
await db.$transaction(async (tx) => {
  await lockPlan(tx, p.id);                       // SELECT … FOR UPDATE
  const fresh = await tx.plan.findUniqueOrThrow(...);
  if (!isPlanOpen(fresh.status)) throw conflict('plan_closed', ...);
  // unpaid installments → CANCELLED (nextInstallmentStatus), nextAttemptAt null
  // plan → CANCELLED (nextPlanStatus), cancelledAt, autopay false, nextDueDate null
  await recordRefunds(tx, s.mode, txns, done);
});
```

`autopay: false` and `nextDueDate: null` make sure the collections job (chapter 15) will never charge
this plan again, even if it reads the plan a second before the status changes.

**Recording a refund** (`recordRefunds`), for each slice:
- `refundedKobo += amount`; status `REFUNDED` if the whole payment is back, else
  `PARTIALLY_REFUNDED`;
- the Paystack refund id and status go into `meta.refunds` (for support and reconciliation);
- two **ledger** lines that add up to 0 (`refundLedger`):

  | Account | Amount | Meaning |
  |---|---|---|
  | `MERCHANT_SETTLEMENT` | +amount | The store's share goes down by the refund... |
  | `REFUND` | −amount | ...and that money goes back out to the buyer |

  The **store** funds the refund: it comes out of their Paystack balance. PennyVault's fee and
  Paystack's fee are not returned (the modal says so before the store confirms).

**Step 5. After the transaction:** the audit entry `plan.cancelled` (before/after status,
reason, refund, each Paystack refund id), then the email `customer_plan_cancelled` (dedupe key
`plan-cancelled-<planId>`, so it is sent once even if something retries). If the email can't be
queued, the error is logged and the cancel still succeeds: the plan **is** cancelled, and lying
about it would be worse.

**Step 6.** The lock is released in `finally`, whatever happened.

> **Refund timing.** Paystack accepts a refund at once (`status: "pending"`) and finishes it
> later (`refund.processed` webhook). We record the refund when it is **accepted**. The later
> webhook, and a refund that fails afterwards, are handled in chapter 15, section 8.

### 3.6 `lib/paystack.ts`: refunds

```ts
export interface RefundInput {
  transaction: string;       // the payment's reference
  amount: bigint;            // minor units, at most what is left of that payment
  merchant_note?: string;
  customer_note?: string;
}
export interface Refund { id: number; status: string; amount: number; currency: string }
```

The real client sends `amount` as a JSON **number** (Paystack expects one). Kobo amounts are far
below `Number.MAX_SAFE_INTEGER`, so this is safe. In mock mode `refund` logs the call and answers
`{ status: 'pending' }` with a random id.

## 4. The two new emails

| Template | Data | Subject |
|---|---|---|
| `customer_payment_reminder` | name, store, item, amount, sequence, tenure, date, when, overdue (`yes` or empty), card, remaining, contact | `Reminder: <amount> due <when> for <item>` |
| `customer_plan_cancelled` | name, store, item, reason, refund (empty if none), paid, contact | `Your installment plan for <item> was cancelled` |

Both use the buyer footer. The cancel email says whether money is coming back and that refunds
usually take 5 to 10 working days to reach the card. `contact` is the store's support email (or their
account email), because questions about the item belong to the store. Chapter 13 has the
rules every template follows.

## 5. The CSV export

`GET /v1/merchant/transactions?status=paid&from=2026-12-01&to=2026-12-31&format=csv`

The same filters as the list, as a spreadsheet, at most 10,000 rows, newest first. Columns:
Date, Reference, Status, Payment, Customer, Customer email, Item, Plan, Currency, Amount,
Paystack fee, PennyVault fee, You receive, Refunded.

Three details that matter:

1. **Formula injection.** A customer could type their name as `=HYPERLINK("http://evil",...)`.
   When the store opens the CSV in Excel, that would run as a formula. `csvCell` puts a `'` in
   front of any cell that starts with `= + - @`, a tab or a return, **except** plain numbers
   (so `-500.00` stays a number). Cells with commas, quotes or line breaks are quoted.
2. **Amounts are plain numbers** with two decimals (`143000.00`), not `₦143,000`, so the store
   can add them up in the spreadsheet. `csvMoney` does it with bigint maths: no float rounding.
3. **The file starts with a BOM** (`﻿`). Without it, Excel reads the file in the wrong
   encoding and shows accented names as rubbish. Write it as the escape `﻿` in the source,
   never as the invisible character itself, or the next person won't know it's there.

Headers: `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment;
filename="pennyvault-payments-test-2026-12-14.csv"`, `Cache-Control: no-store`.

Dates: `from` and `to` are Lagos days (`YYYY-MM-DD`, checked by `parseDay`). `to` is
**inclusive**: the query uses `createdAt < to + 1 day`. `from` after `to` → `400 bad_range`.

## 6. Sandbox endpoints (test mode only)

### 6.1 `POST /v1/merchant/sandbox/checkout`

Body: `{ productId }` (from the store's catalog) or `{ name, priceKobo }` (anything typed in).
Answer `201 { sessionId, checkoutUrl, expiresAt }`. The dashboard opens `checkoutUrl` in a new
tab: the same checkout a buyer sees, in test mode.

- Live mode → `400 test_only`. A test button must never create a real checkout.
- 30 a minute per store (`rateLimit`).
- No installment rules yet → `400 not_enabled`.
- `resolveForDashboard` (in `widget-resolve.ts`) runs the **same** price and rule checks as the
  widget, so a test shows exactly what a buyer would see. One difference: it allows stores set
  to "server sessions only" (the merchant is signed in, so the browser is trusted here).
  Anything the store's rules refuse (price too low, product hidden, no subaccount...) answers
  `422` with the same reason code and message the widget would give.
- The session's `pageUrl` is the dashboard Sandbox page, so the checkout's "back to the store"
  button returns there.

### 6.2 `GET /v1/merchant/sandbox/events`

The last 60 things that happened in **test** mode: the activity feed (section 2.2) plus the
emails sent about the store's test plans (`email.sent`, `email.queued`, `email.failed`, with
the template and recipient). The Sandbox page asks for it every 5 seconds while it is open, so a
store sees "payment.succeeded" and the receipt email appear while they test.

## 7. What the frontend does with it

The pages are in `frontend/components/dashboard/plan-views.tsx` (shared pieces in `ui.tsx`):

| Page | Endpoint(s) |
|---|---|
| Overview, "Recent activity" card | `GET /overview` → `activity` |
| Overview, "Installments" tab | `GET /overview` |
| Payment plans | `GET /plans?status=&q=&page=` (filters live in the address, so a link reopens the same view) |
| Plan detail | `GET /plans/:id`, and the four actions |
| Customers, customer detail | `GET /customers`, `GET /customers/:id` |
| Payouts | `GET /transactions`, plus the CSV link |
| Sandbox | `POST /sandbox/checkout`, `GET /sandbox/events` |
| Sidebar number | `GET /badges` on load and on every page change |
| Top search box | Opens Payment plans with `?q=` |

The amounts arrive as **strings** of minor units (chapter 06); the frontend formats them.

## 8. Tests

| File | What it proves |
|---|---|
| `test/unit/dashboard-pure.test.ts` | `allocateRefund` (newest first, never more than a payment, skips flagged and failed, throws when it can't cover), `refundLedger` sums to 0, `refundableOf`, `csvCell` (formula injection, quoting, negative numbers kept), `csvMoney` (9 tests) |
| `test/integration/dashboard.test.ts` | Everything through the real routes, with mock Paystack |

The integration tests (17), by group:

- **Overview and badges.** Starts at zero, then every number equals sums taken straight from the
  rows. Another store's numbers never show.
- **Plans.** Filters, word search and pages. The detail has the schedule, payments with fees, the
  refundable amount and the activity. Another store's plan → 404; live mode before approval → 403.
- **Actions.** A reminder once a day (`409 already_reminded`). Release once
  (`409 already_released`). Notes saved and cleared, with no text in the audit log. Cancel with a
  partial refund: Paystack gets the right reference and amount, the payment is
  `PARTIALLY_REFUNDED`, the ledger adds up to 0, the installments are cancelled and the email is
  queued. Cancel with a full refund and with none. Paystack refuses
  (`vi.spyOn(paystack, 'refund')`): `502 refund_failed` and the plan stays open. Roles: SUPPORT
  can remind but not cancel, FINANCE can cancel but not release or write notes, DEVELOPER can
  only read.
- **Customers.** One buyer with plans at two stores: each store sees only its own plans and sums.
- **Payments.** Fees and totals, failed ones on request, dates (`to` included), an impossible date
  → 400, `bad_range`. The CSV: headers, file name, BOM, one row per payment with amounts that
  match the database.
- **Sandbox.** A test checkout for a typed-in item and for a catalog item; the events include
  the emails.

```bash
npm run test:integration -- dashboard
npm run test:unit -- dashboard-pure
```

## Check

1. API, frontend and worker running (`npm run dev` with `WORKER_IN_API=true`), `PAYSTACK_MOCK=true`.
2. Make one plan with the demo shop walkthrough (chapter 19, section 5).
3. Dashboard → **Overview**: "Recent activity" shows "New plan" and "Payment received". The
   **Installments** tab shows the amount collected and the next payments.
4. **Payment plans**: the plan is there; the sidebar shows **1**. Type part of the buyer's name in
   the search box: still there. Type something else: "No plans match".
5. Open the plan. Press **Send reminder**: a message "Reminder emailed to ..." and a "Reminder
   sent" line in Activity. Press it again: "already sent today".
6. **Customers**: the buyer, with paid and outstanding amounts that match the plan.
7. **Payouts**: the payment with its fees. **Export CSV** downloads a file that opens in a
   spreadsheet with numbers you can add up.
8. **Sandbox**: type an item and a price, **Open test checkout**: a new tab with the checkout.
   The event log shows the emails.
9. Cancel a **test** plan with a partial refund. The API terminal shows the mock refund and the
   cancel email; in Prisma Studio the payment is `PARTIALLY_REFUNDED` and there are two new
   `LedgerEntry` rows adding up to 0.
