# 15. Collections: monthly charges, reminders, retries

At the end of this chapter:

- Every morning the API **charges the saved card** for each installment due that day, through
  Paystack `charge_authorization`, with the same split as the first payment.
- A declined card is **tried again** on the plan's retry days, and the buyer gets an email with a
  **pay link** to pay with any card.
- Buyers get **reminder emails** before each due date (and after it, while it stays unpaid).
- An unpaid installment becomes **OVERDUE** (with the plan's late fee, once), and the store is
  told. After the grace days the plan becomes **DEFAULTED**.
- When the last installment is paid the plan is **COMPLETED** and both sides get an email.
- Paystack's `charge.failed`, `refund.processed` and `refund.failed` webhooks are acted on.
- In test mode, the plan page has a **simulator**: jump to the next due date, charge now, decline
  the next charge, make the next payment overdue.
- Every job can run **twice** without charging or emailing twice.

This is milestone **M7**.

Full files: [services/collections.ts](appendix/backend/src/services/collections.ts.md),
[services/collections-rules.ts](appendix/backend/src/services/collections-rules.ts.md),
[services/plan-emails.ts](appendix/backend/src/services/plan-emails.ts.md),
[services/payments.ts](appendix/backend/src/services/payments.ts.md) (`completeInstallment`,
`installmentChargeFailed`),
[services/plan-actions.ts](appendix/backend/src/services/plan-actions.ts.md) (`settleRefund`),
[services/sandbox-sim.ts](appendix/backend/src/services/sandbox-sim.ts.md),
[lib/paylink.ts](appendix/backend/src/lib/paylink.ts.md),
[lib/paystack.ts](appendix/backend/src/lib/paystack.ts.md) (`chargeAuthorization`),
[routes/public/pay.ts](appendix/backend/src/routes/public/pay.ts.md),
[jobs/queue.ts](appendix/backend/src/jobs/queue.ts.md).

---

## 1. The day of a plan

Times are Lagos time (`Africa/Lagos`, UTC+1, no daylight saving).

| Time | Job | What it does |
|---|---|---|
| 00:30 | `overdue.daily` | Unpaid installments whose due date has passed → `OVERDUE`, late fee, store email. Plans past the grace days → `DEFAULTED` |
| 07:00 | `collections.daily` | Installments due today → `DUE`, then one `charge.installment` job each (autopay plans) |
| 07:30 | `charges.retry` | Charge again the installments whose `nextAttemptAt` has come |
| 09:00 | `reminders.daily` | Reminder emails before and after due dates |
| :05 every hour | `sessions.expire` | Old checkout sessions → `EXPIRED` |
| 10:00 on the 1st | `cards.expiring` | Warn buyers whose saved card expires before their last payment |
| every minute | `webhooks.retry` | Queue the store webhooks whose next try has come (M9, chapter 17) |
| 02:00 | `reconcile.daily` | Compare payments with Paystack (M10, chapter 18) |
| 03:00 | `cleanup.daily` | Delete old webhook deliveries and expired codes (M10, chapter 18) |

Why this order: overdue runs first so that a payment missed yesterday is overdue before the day's
charges. Charges run before reminders so a buyer whose card was just charged doesn't also get a
"due today" reminder.

### 1.1 Scheduling with BullMQ

```ts
// jobs/queue.ts
export const SCHEDULES = [
  { name: 'overdue.daily', cron: '30 0 * * *' },
  { name: 'collections.daily', cron: '0 7 * * *' },
  { name: 'charges.retry', cron: '30 7 * * *' },
  { name: 'reminders.daily', cron: '0 9 * * *' },
  { name: 'sessions.expire', cron: '5 * * * *' },
  { name: 'cards.expiring', cron: '0 10 1 * *' },
  { name: 'webhooks.retry', cron: '* * * * *' },   // since M9 (chapter 17)
  { name: 'reconcile.daily', cron: '0 2 * * *' },  // since M10 (chapter 18)
  { name: 'cleanup.daily', cron: '0 3 * * *' },
  { name: 'commissions.release', cron: '15 * * * *' }, // Affiliates A3 (chapter 26): held commissions → payable
  { name: 'payouts.daily', cron: '0 6 * * *' },        // Affiliates A5 (chapter 26): payout drafts on each store's payout day
  { name: 'payouts.check', cron: '*/10 * * * *' },     // Affiliates A5: how transfers sent from stores' Paystack ended
  { name: 'billing.daily', cron: '0 8 * * *' },        // Affiliates A6: stores' subscriptions (only when staff turned Subscription on)
];

export async function scheduleRepeatingJobs() {
  for (const s of SCHEDULES) {
    await queueFor(ROUTES[s.name].queue).upsertJobScheduler(
      `sched-${s.name}`, { pattern: s.cron, tz: 'Africa/Lagos' }, { name: s.name, data: {}, ... });
  }
}
```

- **`upsertJobScheduler`** creates the schedule, or updates it if it exists. Running it on every
  start is safe: it never adds a second copy. (The older `repeat` option on `add` could leave
  duplicates when the pattern changed.)
- **`tz`** makes `0 7 * * *` mean 07:00 in Lagos, whatever the server's own time zone is.
- `worker.ts` calls it on start, and `server.ts` too when `WORKER_IN_API=true`.

Two new queues join `events` and `notify`:

| Job | Queue | Tries |
|---|---|---|
| `charge.installment` | `charges` | 3, waiting 1 min, 2 min… |
| the nine scheduled jobs | `scheduled` | 1 (the next run is the retry) |

A charge has its own queue so a slow Paystack never holds up emails or webhooks.

### 1.2 Running a job twice is safe

This is the most important rule of the chapter. A worker can crash and BullMQ runs the job
again; two servers can start at once; someone can press the simulator twice. Every step is
protected:

| Step | What stops a double |
|---|---|
| Queue a charge | `jobId` `charge-<installmentId>-<day>`: BullMQ ignores a second job with the same id |
| Charge a card | Under the plan row lock, only `DUE` / `FAILED` / `OVERDUE` installments are charged. A recent automatic `PENDING` charge (under 48 h) is confirmed instead of charging again |
| Mark paid | `completeInstallment` checks under the lock that the installment is still unpaid. A second payment for the same installment is kept and **flagged for review** ("Refund this one") |
| Late fee | Added only on the change to `OVERDUE`, which happens once |
| Every email | A `dedupeKey` (section 6); `notify` skips a key it has already sent |

## 2. Pure rules: `services/collections-rules.ts`

No database, so it is unit-tested (100% coverage, `test/unit/collections-rules.test.ts`).

| Function | Answer |
|---|---|
| `termsOf(plan.terms)` | The plan's **frozen** terms: currency, `graceDays` (default 14), `lateFeeKobo`, `retryDays` (default `[1, 3]`), `reminderDaysBefore` (default `[3, 1]`), and the quote |
| `chargeFor(quote, sequence, lateFeeKobo)` | `{chargeKobo, pvFeeKobo}`: the schedule line's charge plus the late fee. Unknown sequence → `RangeError` |
| `nextRetryAt(dueDate, retryDays, today)` | The first retry day **after** today, at 06:00 UTC (07:00 Lagos). `null` when no tries are left |
| `reminderFor({dueDate, today, reminderDaysBefore, autopay})` | `before-3`, `before-1`, `today` (only without autopay: with autopay the charge is the news), `overdue-1/3/7`, or `null` |
| `graceExpired(oldestDue, today, graceDays)` | `true` when the oldest unpaid payment is `graceDays` or more late |
| `cardExpiresBefore(card, date)` | `true` if the card's last valid day (end of its expiry month) is before `date` |

**Frozen terms.** A plan stores the rules it was sold with in `Plan.terms`. If the store later
changes its late fee from ₦2,000 to ₦5,000, old plans still charge ₦2,000. Always read
`termsOf(plan.terms)`, never the store's current settings.

## 3. Charging a card: `chargeInstallment(installmentId)`

In `services/collections.ts`:

1. **Can we charge?** The plan needs `autopay` and a valid saved card (`no_autopay`), and the
   store a subaccount for the mode (`store_not_ready`). Otherwise skip; reminders will ask the
   buyer to pay.
2. **A charge already in flight?** If an automatic `PENDING` charge for this installment is
   younger than 48 hours, confirm **that** one with Paystack instead of charging again.
3. **Under the plan row lock** (`SELECT ... FOR UPDATE`): check the installment status, add one to
   `attemptCount`, clear `nextAttemptAt`, and create the `PENDING` transaction: kind
   `INSTALLMENT`, reference `newReference('in')`, meta `{auto: true, sequence, attempt}`.
4. **Call Paystack**:
   ```ts
   paystack.chargeAuthorization(mode, {
     email, amountKobo: chargeKobo, reference, authorizationCode: decrypt(card.codeEnc),
     subaccount, transactionChargeKobo: pvFeeKobo, metadata: { planId, installmentId, sequence },
   });
   ```
   `POST /transaction/charge_authorization` with `bearer: 'subaccount'` and
   `transaction_charge`: the same split as the first payment (chapter 12, section 4.3).
5. **Confirm** with `confirmPayment(mode, reference)`, the same code the webhook uses.

| What happened | Result |
|---|---|
| Paystack says success | `confirmPayment` → `completeInstallment` (section 4) |
| Paystack declines (`paystack_error`, or `status: failed`) | Transaction `FAILED` → `installmentChargeFailed` (section 5) |
| Paystack unreachable | The transaction stays `PENDING`; the next run confirms it (step 2), or the webhook does |

> The authorization code is stored **encrypted** (`codeEnc`, chapter 05). It is decrypted only
> here, in memory, for the one call.

## 4. A paid installment: `completeInstallment`

`confirmPayment` (chapter 12) now sends each kind of payment to its own function:

| Kind | Function |
|---|---|
| `FIRST_INSTALLMENT` | `completeFirstInstallment` (creates the plan) |
| `INSTALLMENT` | `completeInstallment` (new) |
| `PAYOFF` | `completePayoff` (since M8, chapter 16) |
| `CARD_CHECK` | `completeCardCheck` (since M8, chapter 16) |

`completeInstallment`, in one database transaction with the plan locked:

1. The same checks as the first payment (`paymentProblems`: amount, currency, subaccount).
2. Installment already `PAID`, or plan closed? Record the money, **flag for review**:
   "Installment 2 was already paid by another payment. Refund this one."
3. Otherwise: transaction `SUCCESS` and its ledger lines; installment `PAID`
   (`nextAttemptAt: null`); `amountPaidKobo += amountKobo`; `nextDueDate` = earliest unpaid.
4. Plan status through `settlePlanStatus` (chapter 10): `OVERDUE` → `ACTIVE` when nothing is
   late any more (audit `plan.caught_up`), or `COMPLETED` when all are paid (audit
   `plan.completed`, `completedAt`).
5. After the transaction: the receipt email, and the two "paid in full" emails if completed.

The late fee is paid with the installment (it is part of the charge) but it is not part of the
plan total, so "Paid so far" counts only `amountKobo`.

## 5. A declined card: `installmentChargeFailed(transactionId)`

Called once per failed automatic charge (only when the `PENDING` → `FAILED` update actually
changed a row, so a repeated webhook does nothing):

- Installment → `FAILED` (the `CHARGE_FAILED` event; only if the status rules allow it).
- `nextAttemptAt = nextRetryAt(dueDate, retryDays, today)`. With `[1, 3]` and a due date of the
  10th: tries on the 11th and the 13th, then no more. Early charges (an installment not yet due)
  get no retry: the normal due-date charge still comes.
- Email `customer_charge_failed`: the bank's reason, when the card will be tried again, and a
  **pay link** (section 7).

## 6. Reminders, overdue, default

### 6.1 `runReminders`

For each unpaid installment due between 7 days ago and 60 days ahead, of a buyer with
`remindEmail` on, `reminderFor(...)` picks the kind. `sendReminder` uses the dedupe key
`remind-<installmentId>-<kind>`, so each kind is sent once per installment, whatever the number
of runs. Overdue kinds use the `customer_payment_overdue` template.

### 6.2 `runOverdue`

Per plan, under the lock:
- Installments `UPCOMING` / `DUE` / `FAILED` due **before today** → `OVERDUE` (an
  `UPCOMING` one goes through `BECAME_DUE` first, because the status rules only allow one step at
  a time). The plan's frozen late fee is set on the installment.
- Plan status settled (→ `OVERDUE`), audit `plan.overdue`, one `merchant_plan_overdue` email per
  newly overdue installment.

Then the **grace check**: `OVERDUE` plans whose oldest unpaid payment is `graceDays` late →
`DEFAULTED`, audit `plan.defaulted` with `daysLate`, `merchant_plan_defaulted` email. A
defaulted plan is still **open**: the card is still charged for new due dates and retries, and a
payment that catches up brings it back to `ACTIVE`. The store decides what else to do (for
example cancel it).

### 6.3 Sessions and cards

- `expireSessions`: `OPEN` / `VERIFIED` sessions past `expiresAt`, and `PAYMENT_PENDING` ones
  24 hours past it, become `EXPIRED`.
- `warnExpiringCards`: `customer_card_expiring` once per plan and card
  (`card-expiring-<planId>-<authorizationId>`).

## 7. The pay link: `lib/paylink.ts` and `/v1/pay`

> Since M8, emails link to the **customer portal** instead (a sign-in link, chapter 16). The pay
> link below still works for emails already sent, and `routes/public/pay.ts` now uses the shared
> `startInstallmentPayment` from `services/portal.ts`.

Until the customer portal (M8), emails needed a way for the buyer to pay a missed payment. The pay
link is a signed address for **one plan**, valid 30 days:

```
https://<checkout>/pay/<planId>.<expiry in base36>.<first 32 hex of HMAC>
HMAC-SHA256(TOKEN_SECRET, "pay:<planId>:<expiry>")
```

- No database row: the signature proves we made it, the expiry is inside it.
- Compared with `timingSafeEqual`. A changed planId or expiry breaks the signature.
- It only lets someone **pay** what is due on that plan. It shows the buyer's first name, never
  their email, phone or card. So a forwarded email can't leak anything useful.

Endpoints (chapter 20):
- `GET /v1/pay/:token`: what is due (next payment, late fee, paid so far, what is left).
- `POST /v1/pay/:token`: creates an `INSTALLMENT` transaction (meta `{auto: false, via:
  'pay_link'}`) and a Paystack payment page; the buyer can use **any** card. Refused while an
  automatic charge is in flight (`charge_in_progress`), so the buyer is not charged twice.
- `GET /v1/pay/:token/status?reference=`: confirms with Paystack (at most every 5 s).

A manual payment that fails does **not** call `installmentChargeFailed`: the buyer saw the error
on the page, and the card retry schedule is about the saved card.

## 8. Refund webhooks: `settleRefund`

Chapter 14 records a refund when Paystack **accepts** it. Paystack then sends:

- `refund.processed`: the refund entry in the transaction's `meta.refunds` is marked processed.
- `refund.failed`: the refund didn't reach the buyer. Under the transaction lock: `refundedKobo`
  is lowered back, the status returns to `SUCCESS` or `PARTIALLY_REFUNDED`, **reversal ledger
  lines** cancel the refund lines, audit `refund.failed`, and the store gets
  `merchant_refund_failed` (contact the buyer, refund another way).

Both find the entry by Paystack's refund id, and do nothing if it is already settled, so a
repeated webhook is harmless.

## 9. The sandbox simulator (test mode)

Waiting a month to test a monthly charge is not practical. `POST /v1/merchant/sandbox/simulate`
`{planId, action}` (role `plans_write`, test plans of this store only):

| Action | What it does |
|---|---|
| `jump` | Moves the plan's dates back so the next payment is due today, then runs overdue, collections, retries and reminders for this plan, inline |
| `pay_next` | Charges the saved card for the next unpaid payment now (early charge) |
| `fail_next` | The next charge of this plan is declined (mock Paystack only: `mockfail:<planId>` in Redis) |
| `mark_overdue` | Moves the dates so the next payment was due yesterday, then runs overdue and reminders |

**Moving dates instead of the clock.** The jobs use the real "today". So `shiftPlan` moves every
`dueDate`, `nextAttemptAt` and `nextDueDate` of the plan back by N days in one SQL update. The
gaps between payments stay the same days, so later due dates can land on a different day of the
month (14 Feb − 62 days = 14 Dec, but 14 Mar − 62 days = 11 Jan). That is expected in the
sandbox.

The plan page shows these four buttons on test plans; emails appear in the API terminal and the
Sandbox event log.

## 10. Emails added

See chapter 13 for the full table. New: `customer_payment_overdue`, `customer_charge_failed`,
`customer_plan_completed`, `customer_card_expiring`, `merchant_plan_overdue`,
`merchant_plan_defaulted`, `merchant_plan_completed`, `merchant_refund_failed`. The reminder now
has a "Pay" button (pay link) when the plan has no automatic payments.

All senders live in `services/plan-emails.ts`, which loads a plan with everything an email needs
(`loadFullPlan`) and builds the data in one place.

## 11. Tests

`test/unit/collections-rules.test.ts` (15 tests): terms defaults, charge amounts, retry days,
reminder kinds, grace, card expiry, pay link signing and expiry.

`test/integration/collections.test.ts` (14 tests), all through the API with mock Paystack:
- jump one month → card charged → installment 2 `PAID` → receipt;
- the last payment → `COMPLETED` + both emails;
- declined card → `FAILED`, retry date, email with pay link → the retry succeeds;
- every job run twice → no second charge, no second email;
- an in-flight charge blocks a new one;
- overdue → late fee → store email → past grace → `DEFAULTED` + store email;
- the pay link: show, pay, status; forged, expired and closed links;
- a double payment flagged for review;
- `refund.failed` and `refund.processed` webhooks;
- expired sessions, card warnings, simulator guards.

## Check

1. `npm test`: all pass (437 since M10).
2. In the browser (chapter 19, section 5), make a plan with the demo shop. Open it in the
   dashboard:
   - **Decline next charge**, then **Jump to next payment date** → payment 2 shows
     "Charge failed · card tried again <tomorrow>", and the API terminal shows the email
     "Your payment of ₦… didn't go through".
   - **Make next payment overdue** → plan "Overdue", late fee on the row, "Payment overdue" in
     the activity.
   - **Charge next payment now** → "Paid", plan back to "Active", "Back on track" in the activity.
3. Make a pay link and open it:
   ```bash
   cd backend
   npx tsx -e "import('./src/lib/paylink.ts').then(m => console.log(m.payLink('<planId>')))"
   ```
   Pay with the mock page → "Payment received".
