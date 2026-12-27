# 24. Offline payments and the full staff console

At the end of this chapter:

- A store can **record a payment the buyer made offline** (cash at the shop, bank transfer to the
  store, POS terminal...). The installment is marked paid, the buyer gets a receipt, and the store
  owes PennyVault its fee on it. A payment recorded by mistake can be **undone** within 30 days.
- Staff manage **their own team** in the console: invite (the person sets their password and
  authenticator from an emailed link), change role, disable, turn back on, reset a lost phone.
  The one-off script from chapter 18 is no longer needed.
- Staff can help **people on merchant teams** (disable, sign out everywhere, turn off 2FA, send a
  password reset, confirm an email, change role) and **buyers** (fix name, email, phone; sign out
  of the portal).
- A **System health** page shows the job queue, failed jobs (run again / remove), Paystack events
  not processed (process again), and every **email** sent, with resend for failed ones.
- Staff can **refund a card payment** from the console (Paystack is called for them).
- A **Settlements** page shows, per merchant and date range, what was paid by card, what the
  merchant's share was, PennyVault's fees, the **payouts Paystack sent** to each subaccount, and
  the **offline fees still owed**, which staff mark collected.
- **Reconciliation** reads Paystack's list of payments in pages instead of asking about each
  payment, and checks the rest 5 at a time.

Full files: [services/offline-rules.ts](appendix/backend/src/services/offline-rules.ts.md),
[services/offline-payments.ts](appendix/backend/src/services/offline-payments.ts.md),
[services/admin-rules.ts](appendix/backend/src/services/admin-rules.ts.md),
[routes/admin/people.ts](appendix/backend/src/routes/admin/people.ts.md),
[routes/admin/ops.ts](appendix/backend/src/routes/admin/ops.ts.md),
[services/plan-actions.ts](appendix/backend/src/services/plan-actions.ts.md) (`refundPayment`),
[services/reconciliation.ts](appendix/backend/src/services/reconciliation.ts.md),
[lib/paystack.ts](appendix/backend/src/lib/paystack.ts.md) (`listTransactions`, `listSettlements`),
[jobs/queue.ts](appendix/backend/src/jobs/queue.ts.md) (failed jobs).

---

## 1. Database changes

Migration `20261215015332_admin_users_offline_payments`:

```prisma
model Transaction {
  // ...
  manual         Boolean   @default(false) // recorded by the store, not paid through Paystack
  recordedById   String?                   // the MerchantUser who recorded it
  feeCollectedAt DateTime?                 // PennyVault was paid its fee on this offline payment
  @@index([manual, feeCollectedAt])
}

model AdminUser {
  // ...
  passwordHash  String?   // empty until the person opens their setup link
  totpSecretEnc String?
  invitedById   String?
}
```

`passwordHash` and `totpSecretEnc` became optional because an invited person has neither until
they finish setup. Sign-in checks `admin?.totpSecretEnc && passwordOk && totpValid(...)`, so a
half-set-up account can't sign in.

```bash
cd backend
npx prisma migrate dev     # applies it (stop the API first on Windows: it holds the Prisma client file)
```

## 2. Offline payments

### 2.1 The rules (`services/offline-rules.ts`, pure)

- Methods: `cash`, `bank_transfer`, `pos`, `other`. Stored as `Transaction.channel = 'offline:<method>'`.
- The amount is what the card would have been charged for that installment, **late fee
  included**, so the plan's numbers are the same whichever way it was paid. PennyVault's fee comes
  from the same `chargeFor(quote, sequence, lateFee)` as a card charge (chapter 15).
- The reference is `pv_off_<random>`, so it never clashes with a Paystack reference.
- Ledger lines (they add up to 0):

  | Account | Amount | Meaning |
  |---|---|---|
  | `CUSTOMER_PAYMENT` | +amount | the buyer paid |
  | `MERCHANT_SETTLEMENT` | -amount | ...straight to the store |
  | `PV_FEE_DUE` | +fee | the store owes PennyVault its fee |
  | `PV_REVENUE` | -fee | ...which is our revenue |

- The paid date may not be in the future or before the plan's first day.
- If a card payment for the same installment was started in the last **30 minutes**, recording is
  refused (`charge_in_progress`): the buyer may be paying right now, and we'd count it twice.

### 2.2 Recording (`recordOfflinePayment`)

```
POST /v1/merchant/plans/:id/payments/offline   (permission finance: OWNER, ADMIN, FINANCE)
{ "sequence": 2, "method": "cash", "paidOn": "2026-12-14", "reference": "Receipt 0042", "note": "Paid at the Ikeja shop" }
```

Checks, in order: plan open (`plan_closed`), installment exists (`bad_sequence`), not paid
(`already_paid`), date valid (`bad_date`), no card payment in progress (`charge_in_progress`).
Then one database transaction, with the plan row locked (`SELECT ... FOR UPDATE`) so two clicks
can't both win:

1. create the Transaction (`manual: true`, status SUCCESS, `paystackFeeKobo: 0`);
2. write the ledger lines;
3. mark the installment PAID, add to `plan.amountPaidKobo`, settle the plan (it may complete).

After the commit: audit `payment.recorded_offline`, receipt email (it says "(cash)" etc.),
merchant webhook `payment.succeeded` with `offline: true`, and if the plan finished,
`plan.completed` plus the completion email.

### 2.3 Undo (`voidOfflinePayment`)

```
POST /v1/merchant/plans/:id/payments/:txnId/void   { "reason": "Recorded the wrong month" }
```

Allowed only when the payment is an offline one that still counts (`not_voidable`), the fee is not
collected yet (`fee_collected`), it was recorded under 30 days ago (`too_old`), the plan is still
running (`plan_finished`) and nothing else changed the plan meanwhile (`plan_changed`).

It sets the Transaction to FAILED with `failureReason: "Undone by the store: <reason>"`, writes the
reversal lines, reopens the installment as UPCOMING, DUE or OVERDUE by its due date, takes the
amount off the plan, audits `payment.offline_voided` and sends the merchant webhook
`payment.voided` (the 8th event type).

### 2.4 What else treats them differently

- **Refunds** (plan cancel and the console refund): offline payments are skipped. The store
  refunds the buyer itself.
- **Reconciliation** and the overview's Paystack volumes: `manual: false` only. Paystack never saw
  these payments.
- Payment rows in the dashboard and the server API carry `offline: { method, paidOn, reference,
  note, voided, canVoid }` (dashboard) or `offline` / `offlineMethod` (API).

## 3. Staff team (`routes/admin/people.ts`)

New permissions in `middleware/admin.ts`:

| Permission | SUPER_ADMIN | OPS | FINANCE | SUPPORT |
|---|---|---|---|---|
| staff (invite, role, disable, reset) | ✓ | | | |
| users (merchant team members and buyers) | ✓ | ✓ | | ✓ |
| ops (failed jobs, events, resend emails) | ✓ | ✓ | | |

### 3.1 Inviting

`POST /v1/admin/staff {email, name, role}` creates the AdminUser with no password and no
authenticator, then `sendSetupLink`:

- a link token, purpose `admin_setup`, 72 hours, that carries a freshly generated TOTP secret;
- Redis `admin-setup:<adminId>` holds the newest token, so an older link stops working when a new
  one is sent;
- the `admin_invite` email; the link is also returned once in the answer (`setupLink`) for when
  email is slow.

The person opens `/admin/setup?token=...` (public page). `GET /v1/admin/auth/setup/:token` gives
their email, name, role, the secret and the `otpauth://` link (the page draws a QR code). `POST
/v1/admin/auth/setup {token, password, totp}` checks the code against the secret, saves the
password hash and the encrypted secret, burns the link and marks that code as used.

### 3.2 Rules (`staffRefusal`, pure)

- Nobody changes their own account here.
- The **last active super admin** can't be disabled or demoted.
- A role change must change the role.

`reset` clears the password and authenticator, signs them out and sends a new setup link (lost
phone). `resend` sends a new link to someone who never finished (`already_set_up` otherwise).
Disabling signs them out at once.

## 4. Merchant team members and buyers

Merchant team members (`/v1/admin/users`): list with search, then one action per person. Every
action is audited against the business.

| Action | What it does |
|---|---|
| deactivate / activate | Sign-in off or on. Disabling ends their sessions. |
| sign-out | Ends all their sessions (lost laptop). |
| reset-2fa | Turns off two-step sign-in and emails them `merchant_security_notice`. |
| send-password-reset | The normal 1-hour reset email. |
| verify-email | Confirms the email by hand. |
| PUT role | Any merchant role. |

`memberRefusal` keeps every business with at least one active owner.

Buyers (`/v1/admin/customers`): list and search by name, email, phone or reference; detail with
plans across stores; `PUT` to fix name, email or phone (`email_taken` if another buyer has it;
the phone is stored as `234...`; a changed email signs them out of the portal); `sign-out`.

## 5. System health and emails (`routes/admin/ops.ts`)

`GET /v1/admin/health` returns:

- the queue type (BullMQ or in-process) and counts per state;
- failed jobs (jobs that used all their tries), from `failedJobs()` in `jobs/queue.ts`;
- Paystack events stored but not processed;
- email and merchant-webhook counts for the last 7 days.

Actions (permission `ops`): run a failed job again, remove it, process a Paystack event again
(safe: event handling is idempotent, chapter 12).

`GET /v1/admin/emails?status=&q=&page=` lists every notification; `GET /emails/:id` shows the
rendered subject and text (sign-in links and codes are hidden); `POST /emails/:id/resend` sends
a failed one again (`not_failed` otherwise; each row says `canResend`).

## 6. Refunds from the console

`POST /v1/admin/transactions/:id/refund {amountKobo, reason, closeReview?}` (permission
`payments`) runs `refundPayment` in `services/plan-actions.ts`:

1. a Redis lock per payment;
2. refuses offline payments (`offline_payment`), card checks (`card_check`), anything not paid
   (`not_refundable`) and more than what is left (`refund_too_large`);
3. calls Paystack's refund, then records it with `recordRefunds` in one database transaction;
4. optionally closes the payment's review with the reason as the note;
5. audits `transaction.refunded` and emails the buyer `customer_refund`.

The plan itself is not changed: a refund here is money back for a payment, not a cancellation. To
end a plan, the merchant cancels it (chapter 14).

## 7. Settlements

`GET /v1/admin/settlements?mode=&from=&to=` (at most 92 days, `range_too_long`):

- per merchant (`settlementRows`, pure): card payments (count, amount, Paystack fee, our fee,
  merchant share, refunded) and offline payments (count, amount, our fee);
- totals, and **fees owed**: every offline fee not collected yet, whatever the dates;
- Paystack payouts from `paystack.listSettlements` (GET `/settlement`), matched to merchants by
  subaccount code. If Paystack can't be reached the page still loads and shows `payoutsError`.

`GET /settlements/:merchantId` gives the same per day (`byDay`), that merchant's payouts and the
list of offline payments whose fee is owed. `POST /settlements/:merchantId/fees-collected {mode,
transactionIds?, note}` (permission `fee`) marks them collected (`feeCollectedAt`, ledger
`PV_FEE_DUE -fee` / `PV_FEE_COLLECTED +fee`); `nothing_owed` if there is none.

With `PAYSTACK_MOCK=true` the mock makes one payout per subaccount per day from the mock payments
(`mockpay:index` in Redis keeps the last 24 hours of them).

## 8. Faster reconciliation

Before, step 2 of chapter 18's reconciliation asked Paystack about every payment, one at a time.
Now:

1. `paystack.listTransactions` reads Paystack's payments from 48 hours ago in pages of 100 (at most
   100 pages) into a map by reference;
2. each of our SUCCESS payments is compared with the map;
3. payments missing from the map (or all of them, if the list call failed) are verified one by one,
   **5 at a time** (`eachLimit` in `reconcile-rules.ts`);
4. step 1 (stale PENDING payments) also runs 5 at a time.

At 10,000 payments a day that is about 100 list calls instead of 10,000 verify calls.

## 9. The console pages

Built from `residem/admin.html`, in `components/admin/`:

| Page | File | Section |
|---|---|---|
| Users (Merchant teams, Buyers), one buyer | `admin-people.tsx` | 4 |
| Admin team | `admin-people.tsx` (`TeamView`) | 3 |
| `/admin/setup` (public) | `admin-people.tsx` (`AdminSetup`) | 3.1 |
| Settlements, one merchant | `admin-ops.tsx` | 7 |
| System health (Jobs and events, Emails) | `admin-ops.tsx` | 5 |
| Refund button on Payments | `admin-ops.tsx` (`RefundModal`) | 6 |

In the merchant dashboard, a plan's page has **Record offline payment** (owner, admin, finance)
and an **Undo** link on offline payments.

## 10. Tests

- `test/unit/offline-admin-rules.test.ts` (13): channels and methods, ledgers add up to 0,
  reopened status, valid dates, void deadline, `staffRefusal`, `memberRefusal`, settlement rows,
  totals and days, `eachLimit` never runs more than its limit.
- `test/integration/admin-ops.test.ts` (11):
  - offline payments: the installment is paid, Paystack refunds skip it, it can be undone; the last
    payment completes the plan and then can't be undone; only owners, admins and finance record;
  - settlements: card money and offline fees owed per store; finance marks the fees collected;
  - staff: a super admin invites, the person sets their own password and authenticator;
  - merchant team members: support signs a person out and resets 2FA, the only owner stays; a
    second owner can be made admin, then disabled;
  - buyers: search, plans, email fix, `email_taken`;
  - refunds: part of a card payment, never an offline one; refunding a flagged payment closes its
    review;
  - health: failures are shown and a failed email is sent again.
- The existing reconciliation tests in `admin.test.ts` now run through the list path.
- `test/integration/admin-helpers.ts`: helpers shared by both admin test files.

## Check

1. `npm test`: all pass (461).
2. In the console, **Admin team → Invite admin**. Open the link (shown once, also in the API
   terminal's email), scan the QR code, set a password and type a code. Sign in as them.
3. In the dashboard, open an active plan, **Record offline payment** for the next installment.
   The installment shows paid, "paid to you directly", with the fee owed to PennyVault.
4. In the console, **Settlements**: the fee shows under offline fees owed; open the merchant and
   **Mark collected**.
5. **System health → Emails**: the receipt you just sent is listed.
