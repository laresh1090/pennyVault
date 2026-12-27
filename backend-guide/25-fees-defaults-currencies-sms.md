# 25. Fees, defaulted plans, currencies, SMS and the remaining gaps

At the end of this chapter:

- PennyVault's fee is **5%** by default, and **staff change it in the console** (Settings). It can
  apply to new stores only, or move every store at once. Plans already sold keep their fee.
- Each store **decides what happens when a plan defaults**: keep charging, stop charges, send it
  to a **collections partner**, or **write it off**. The store can also do any of these by hand on
  one plan, from the dashboard or from its server.
- Stores can sell in **currencies other than naira**: NGN, GHS, KES, ZAR and USD (what Paystack
  takes), each through its own Paystack account if needed. A store can change its currency before
  it goes live.
- Buyers get **text messages** (Termii) for reminders, overdue notices and failed charges, besides
  email.
- **Feature switches per store**, a **Webhooks** page across every store, and the worker's
  **health** are in the console.
- The server API can **record offline payments** and **fill in the buyer's details** at checkout.
- Stores get **`payment.refunded`**, **`payment.refund_failed`**, **`plan.sent_to_collections`**
  and **`plan.written_off`** webhooks, and `payment.failed` also when a buyer abandons a payment.
- A buyer's emailed **sign-in link works once**.

Full files: [services/platform-settings.ts](appendix/backend/src/services/platform-settings.ts.md),
[services/plan-defaults.ts](appendix/backend/src/services/plan-defaults.ts.md),
[lib/paystack.ts](appendix/backend/src/lib/paystack.ts.md),
[lib/sms.ts](appendix/backend/src/lib/sms.ts.md),
[lib/flags.ts](appendix/backend/src/lib/flags.ts.md),
[lib/heartbeat.ts](appendix/backend/src/lib/heartbeat.ts.md),
[routes/admin/platform.ts](appendix/backend/src/routes/admin/platform.ts.md),
[routes/api/server.ts](appendix/backend/src/routes/api/server.ts.md),
[routes/merchant/settings.ts](appendix/backend/src/routes/merchant/settings.ts.md).

---

## 1. Database changes

Two migrations:

- `20261216003918_default_actions_currency_flags_settings`
- `20261216005921_checkout_prefill`

```prisma
enum DefaultAction { KEEP_CHARGING STOP_CHARGING COLLECTIONS WRITE_OFF }

enum PlanStatus { /* ... */ WRITTEN_OFF }   // closed, like CANCELLED

model PlanRules {
  // ...
  defaultAction    DefaultAction @default(KEEP_CHARGING)
  collectionsEmail String?       // the store's debt recovery partner
}

model Plan {
  // ...
  chargesStopped Boolean   @default(false) // no more automatic card charges
  collectionsAt  DateTime?                 // handed to the collections partner
  writtenOffAt   DateTime?
  writtenOffKobo BigInt?                   // what was still owed when written off
}

model Transaction {
  // ...
  currency String @default("NGN")           // the currency it was charged in
}

model CheckoutSession {
  // ...
  prefill Json?                             // buyer details the store's server sent
}

model MerchantFlag {                        // one store's own value of a switch
  merchantId String
  key        String
  enabled    Boolean
  @@id([merchantId, key])
}

model PlatformSetting {                     // settings staff change in the console
  key         String  @id                   // e.g. "fee.default_bps"
  value       Json
  updatedById String?
}
```

The first migration also has hand-written SQL:

- it copies each merchant's currency onto its old transactions;
- it moves stores on the old 1.5% fee (150 bps) to 5% (500);
- it adds the `fee.default_bps` row.

Plans already sold are not touched: their fee is frozen in `Plan.terms` (chapter 10).

---

## 2. PennyVault's fee (`services/platform-settings.ts`)

`defaultFeeBps()` reads the `fee.default_bps` row and keeps it for 30 seconds. If there is no row,
it falls back to `DEFAULT_PV_FEE_BPS` in `.env` (now 500). Sign-up uses it for every new store.
`MAX_FEE_BPS` is 1000 (10%).

Staff change it with `PUT /v1/admin/settings/fee` (the `fee` permission: super admin or finance):

```json
{ "defaultFeeBps": 500, "applyTo": "new" }
```

- `new`: only stores that sign up from now on.
- `all`: every store is moved now. Each store's Paystack subaccounts are updated too, because the
  subaccount keeps a backup share. A Paystack error doesn't stop the move; it is counted in
  `subaccountErrors`. The real fee still goes with each payment.

A store can still have its own fee (merchant page → Change fee, chapter 18).

---

## 3. When a plan defaults (`services/plan-defaults.ts`)

A plan **defaults** when an installment stays unpaid past the store's grace days (chapter 15).
Before this change it just stayed open and kept being charged. Now the store picks, in
Settings → Products → "When a plan defaults":

| Action | What happens |
|---|---|
| `KEEP_CHARGING` (default) | Nothing changes. The card is still tried and reminders continue. |
| `STOP_CHARGING` | `chargesStopped = true`. No more automatic charges. The buyer can still pay from the portal, and the store can record offline payments. If the buyer catches up, the plan goes back to active. |
| `COLLECTIONS` | Charges stop, `collectionsAt` is set, and the **collections partner** gets an email with the buyer's name, email, phone, the item and what is owed. Needs `collectionsEmail`. |
| `WRITE_OFF` | The plan closes as `WRITTEN_OFF`. Unpaid installments are cancelled, `writtenOffKobo` records what was owed, and the buyer gets no more charges or reminders. |

`runOverdue` (chapter 15) calls `applyDefaultAction(planId)` right after it emits
`plan.defaulted`. It returns a sentence that goes into the store's "plan defaulted" email, so the
store knows what was done. It never throws: if something fails, the plan stays defaulted and the
email asks the store to choose.

If the store chose `COLLECTIONS` but there is no partner email, only the charges are stopped.

### 3.1 By hand on one plan

The same four functions are used from the dashboard (plan page), the server API, and the daily job:

| Function | Allowed when | Refusals |
|---|---|---|
| `stopCharges` | the plan is open | `409 plan_closed` |
| `resumeCharges` | the plan is open | `409 plan_closed` |
| `sendToCollections` | `DEFAULTED`, not sent yet | `409 not_defaulted`, `409 already_sent`, `400 no_partner` |
| `writeOffPlan` (needs a reason) | `DEFAULTED` | `409 not_defaulted`, `409 charge_in_progress` (a card payment started in the last 30 minutes) |

Each one locks the plan row (`SELECT ... FOR UPDATE`), writes an audit entry with who acted
(`SYSTEM`, `MERCHANT_USER` or `API_KEY`) and emits its webhook. Where a payment could change the
plan at the same time, the change is a guarded update: if another change won, the call answers
`409 plan_changed`.

A payment that arrives after a write-off is flagged for a refund, like one for a cancelled plan.

### 3.2 Where it shows

- `services/collections.ts` skips plans with `chargesStopped` (and stores with `autopay_enabled`
  off, section 6) when it picks charges.
- The agreement (`services/agreement.ts`) tells buyers when the store uses stop-charging or
  collections. `AGREEMENT_VERSION` is `2026-12-16.1`.
- In **test mode** the collections hand-over email goes to the store, never to the real partner.
- A write-off sends no email to the buyer; the store tells them if it wants to.
- The plan detail (`planDetail` in `services/merchant-data.ts`) and the API plan (`apiPlan`) have
  `chargesStopped`, `collectionsAt`, `writtenOffAt` and `writtenOffKobo`. The plans list has a
  `written_off` filter.

---

## 4. Currencies

### 4.1 Paystack accounts (`lib/paystack.ts`)

Paystack takes `NGN`, `GHS`, `KES`, `ZAR` and `USD` (`PAYSTACK_CURRENCIES`). One Paystack account
is in one country, so PennyVault can have **one account per currency**:

```bash
# the main account (PAYSTACK_SECRET_KEY_TEST / _LIVE) takes these
PAYSTACK_CURRENCIES=NGN
# more accounts, one per currency
PAYSTACK_ACCOUNTS_TEST=GHS=sk_test_xxx,KES=sk_test_yyy
PAYSTACK_ACCOUNTS_LIVE=GHS=sk_live_xxx
```

Config checks that each extra key starts with `sk_test_` or `sk_live_` as it should.

Every Paystack call now takes a **target**: a mode, or `{ mode, currency }`:

- `accountOf(target)` picks the account.
- `availableCurrencies(mode)` lists what this server can take (with `PAYSTACK_MOCK=true`,
  everything).
- `paystackAccounts(mode)` lists the accounts for the console.
- `bankCountryFor(currency)` gives the country for Paystack's bank list.

Every place that moves money passes the currency: checkout initialize, verify, monthly charges,
refunds, subaccounts and transfers. So do the webhook signature check (each account has its own
secret) and reconciliation and settlements, which loop over the accounts. A transaction keeps its
`currency`, so a refund goes to the account that took the payment.

### 4.2 Signing up and changing currency

- Sign-up refuses Installments or Affiliates in a currency Paystack doesn't take. Harjota-only
  stores can use any currency.
- `GET /v1/merchant/currencies` lists what the store can pick.
- `PUT /v1/merchant/currency` changes it. Amounts are never converted, so it is only allowed while:
  - nothing runs in the old currency (`409 plans_running`), and
  - the store is not live (`409 live_enabled`: support does it then).
- The change clears the payout account and subaccounts (a bank account belongs to one country).
  Catalog items keep the currency they were priced in.

### 4.3 Bank accounts outside Nigeria

`GET /v1/merchant/banks` lists the banks of the currency's country. Account numbers are 10 digits
for NGN and USD; elsewhere 6 to 20 letters or digits. Paystack can look up the account name for
NGN, GHS and USD. For the others, `/bank/resolve` answers `{ accountName: null, typeName: true }`
and the store types the name, sent as `accountName` with `POST /bank`.

### 4.4 The widget and phones

- The widget refuses a store whose currency this server can't take (`currency_not_supported`),
  and a server session in another currency (`currency_mismatch`).
- Phone numbers are stored in international form. `normalizePhone(input, callingCode)` uses the
  store's country code from `callingCodeFor(currency)`, e.g. 233 for GHS.

---

## 5. Text messages (`lib/sms.ts`)

`sendSms(to, text)` posts to Termii. With no `TERMII_API_KEY` it only logs the text, which is
what development and tests use.

| Variable | Default | Meaning |
|---|---|---|
| `TERMII_API_KEY` | empty | Termii key; empty = log only |
| `TERMII_SENDER_ID` | `PennyVault` | The approved sender name |
| `TERMII_BASE_URL` | `https://api.ng.termii.com` | Termii's API |
| `TERMII_CHANNEL` | `generic` | `dnd` also reaches Do-Not-Disturb numbers, after Termii approves it |

`services/templates.ts` has short texts for `reminder`, `overdue` and `charge_failed` (`renderSms`,
`hasSms`). `smsCopy` in `services/plan-emails.ts` sends one next to the email when all three are
true:

1. the buyer gave a phone;
2. they kept text reminders on in the portal (`remindSms`);
3. `sms_enabled` is on for the store.

Each text is a `Notification` row with channel `SMS`, so it shows in the console's email log and
is never sent twice.

---

## 6. Feature switches (`lib/flags.ts`)

`FLAG_DEFS` lists every switch, its fallback and whether it can differ per store:

| Key | Per store | What it does |
|---|---|---|
| `signups_enabled` | no | New businesses can sign up |
| `sms_enabled` | yes | Text buyers as well as email them |
| `offline_payments` | yes | Stores can record offline payments |
| `autopay_enabled` | yes | Saved cards are charged on due dates |

`flag(key, fallback?, merchantId?)` checks the store's own `MerchantFlag` first, then the global
`FeatureFlag`, then the fallback. Values are kept for a minute; `clearFlagCache()` after a change.

---

## 7. Console: Settings, switches, Webhooks (`routes/admin/platform.ts`)

| Page | API |
|---|---|
| **Settings**: the fee, currencies and accounts, SMS status | `GET /settings`, `PUT /settings/fee` |
| **Feature flags**: global value, and how many stores have their own | `GET /flags`, `PUT /flags/:key` |
| Merchant page → **Switches** (turn on / off / reset to everyone's value) | `GET /merchants/:id/flags`, `PUT /merchants/:id/flags/:key` with `{ enabled: true \| false \| null }` |
| **Webhooks**: failed, retrying or delivered deliveries across all stores, the stores with the most failures this week, the exact event, send again | `GET /webhooks?status=&merchantId=&event=&page=`, `GET /webhooks/:id`, `POST /webhooks/:id/redeliver` |

Changing a switch needs the `flags` permission (super admin). Sending a webhook again needs
`ops`, and is refused with `409 endpoint_off` if the store turned the endpoint off.

The settlements list now gives `totals` as **one entry per currency**, because naira and cedis are
never added together.

---

## 8. The remaining gaps

### 8.1 Server API

- `POST /v1/plans/:id/offline-payments` with `{ sequence, method, paidOn, reference?, note? }`
  records a payment made to the store (201). `POST .../offline-payments/:reference/void` undoes
  it. Both use the same service as the dashboard (chapter 24); the actor is the API key.
- `POST /v1/plans/:id/charges/stop`, `/charges/resume`, `/collections`, `/write-off` (section 3).
- `POST /v1/sessions` takes `customer: { firstName, lastName, email, phone }`. The checkout form
  starts filled in (`session.prefill`) while the session is open; the buyer can still change it.

### 8.2 Webhook events

There are now twelve events:

| Event | When |
|---|---|
| `payment.refunded` | Paystack confirmed a refund (`settleRefund`) |
| `payment.refund_failed` | Paystack couldn't complete a refund |
| `plan.sent_to_collections` | A plan went to the collections partner |
| `plan.written_off` | A plan was written off |
| `payment.failed` | Also for a first or early payment that was declined, and for one abandoned for a day (reconciliation, `reason: "abandoned"`) |

`emitPaymentEvent` works for payments with no plan yet (checkout payments): the event has a
`checkout` object instead.

### 8.3 Sign-in links work once

`POST /v1/portal/auth/link` stores `portal-link-used:<sha256 of the link>` in Redis with `NX` for
as long as the link could work (7 days). The second use answers `410 link_used`, so a forwarded
email can't be used to sign in. The `/m/` page shares one request per link, because React runs
effects twice in development.

### 8.4 Worker health (`lib/heartbeat.ts`)

The worker (or the API, with `WORKER_IN_API=true`) writes `worker:heartbeat` to Redis every 30
seconds. `GET /health/worker`:

- answers 200 with the last beat;
- answers **503** after 2 minutes without one;
- answers `inline` when there is no Redis (jobs run inside the API).

Point an uptime monitor at it (chapter 23). The console's System health page shows the same as a
"Worker" card.

---

## 9. Tests

| File | Covers |
|---|---|
| `integration/defaults-and-api.test.ts` | The four default actions (automatic and by hand), refusals, API offline payments and undo, prefill, single-use link, `/health/worker`, fee settings with `applyTo`, store switches, webhooks across stores, currency change rules, sign-up currency check |
| `unit/currency-sms-defaults.test.ts` | Phone numbers per country, calling codes, SMS texts, default-action wording |

Updated:

- `unit/webhook-rules.test.ts` (twelve events);
- `integration/dashboard.test.ts` (`writtenOff` count, refunds called with `{ mode, currency }`).

484 tests in all.

## Check

```bash
cd backend
npx tsc --noEmit -p . --noUnusedLocals
npm test                      # 484 passed
curl -s localhost:4000/health/worker
```

In the browser:

- Console → Settings shows 5%.
- Console → a merchant → Switches turns SMS off for that store only.
- Dashboard → a plan → Stop charges, then Resume charges.
