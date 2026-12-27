# 16. Customer portal: the buyer manages their plans

At the end of this chapter:

- A buyer signs in to **/account** on the checkout site with a **6-digit code** sent to their
  email, or with one click on the **sign-in link** in any PennyVault email (7 days).
- They see **all their plans with every store**, or only one store's plans when the portal is
  opened from that store's website (`?store=<slug>`, the widget's "My payment plans").
- On a plan they can **pay the next payment early**, **pay everything off** with the store's
  early payoff discount, **change the card** (a ₦50 check payment, refunded at once), turn
  **automatic payments** on or off, and download **receipt** and **statement** PDFs.
- On their profile they change their name and phone and turn **reminders** on or off.
- Every money movement still goes through Paystack's page and `confirmPayment` (chapter 12).

This is milestone **M8**.

Full files: [routes/public/portal.ts](appendix/backend/src/routes/public/portal.ts.md),
[services/portal.ts](appendix/backend/src/services/portal.ts.md),
[services/portal-rules.ts](appendix/backend/src/services/portal-rules.ts.md),
[services/portal-pdf.ts](appendix/backend/src/services/portal-pdf.ts.md),
[lib/pdf.ts](appendix/backend/src/lib/pdf.ts.md),
[lib/paylink.ts](appendix/backend/src/lib/paylink.ts.md) (`portalLink`, `readPortalToken`),
[lib/sessions.ts](appendix/backend/src/lib/sessions.ts.md) (customer sessions),
[services/payments.ts](appendix/backend/src/services/payments.ts.md) (`completePayoff`,
`completeCardCheck`, `saveCard`).

---

## 1. Who is the buyer?

A buyer is a `Customer` row. The same person has **one row per mode**: buying in test mode and
in live mode with the same email gives two rows (chapter 04). They may also have plans with
several stores: a plan points at its merchant, the customer row does not.

So "the buyer" in the portal is **every customer row with that email**. The session stores the
list of ids, and every query is limited to them:

```ts
// lib/sessions.ts
type SessionData =
  | { kind: 'merchant'; userId: string; merchantId: string; mode: Mode }
  | { kind: 'customer'; customerIds: string[]; via: 'code' | 'link' }
  | { kind: 'partner'; email: string }; // the partner portal, chapter 26 §9
```

```ts
// services/portal.ts
export async function loadPortalPlan(c: PortalScope, id: string) {
  const p = await db.plan.findFirst({ where: { id, customerId: { in: c.customerIds } }, include: planInclude });
  if (!p) throw notFound('Plan');
  return p;
}
```

Another buyer's plan answers **404**, exactly like a plan that doesn't exist. Never 403: that
would tell an attacker the id is real.

### 1.1 Why a Bearer token and not a cookie

The merchant dashboard uses an httpOnly cookie. The portal can't: it also opens **inside the
store's website** (the widget's overlay is an iframe on another site), and browsers block
cookies there. So the API answers sign-in with a token, the page keeps it in `sessionStorage`
and sends it on every call:

```
Authorization: Bearer <token>
```

The session lives in Redis for **1 day** (`customer` sessions). `POST /v1/portal/auth/logout`
deletes it at once.

## 2. Signing in

### 2.1 With a code

```
POST /v1/portal/auth/code    {email}          → {sentTo: "ad•••@example.com", resendAfter: 30}
POST /v1/portal/auth/verify  {email, code}    → {token}
```

- The answer to `/auth/code` is **the same for an unknown email** (no code is sent). Otherwise
  anyone could find out who buys from PennyVault stores.
- The code uses the same OTP helper as checkout (`services/otp.ts`: 6 digits, 10 minutes,
  5 tries, 30 s between sends). Its "box" is `portal-<first 32 hex of sha256(email)>`, so a
  portal code can't be used at checkout, or the other way round.
- `testCode` is added to the answer only when the email has **no live customer** and the API is
  not in production. The portal shows it as "Test code: 123456".
- Errors: `code_wrong` (400, with `attemptsLeft`), `code_expired` (400), `code_locked` (423).
- The email template is `customer_portal_code` (chapter 13), sent in live mode if the buyer has
  any live customer row, else in test mode.

The code session holds **all** the customer ids for that email.

### 2.2 With the link in an email

Every buyer email now carries a **sign-in link** instead of the old pay link (chapter 15):

```
https://<checkout>/m/<customerId>.<expires>.<signature>?plan=<planId>
```

It is made like the pay link (`lib/paylink.ts`), with its own purpose in the signature, so a pay
link can never be used to sign in:

```ts
const sign = (purpose: Purpose, id: string, exp: string) =>
  hmacSha256(config.TOKEN_SECRET, `${purpose}:${id}:${exp}`).slice(0, 32);

export const portalToken = (customerId: string, now = new Date()) => makeToken('portal', customerId, PORTAL_LINK_DAYS, now);
export const portalLink = (customerId: string, planId?: string) =>
  `${config.CHECKOUT_URL}/m/${portalToken(customerId)}${planId ? `?plan=${planId}` : ''}`;
```

The page `/m/<token>` swaps it for a session:

```
POST /v1/portal/auth/link   {token}   → {token}
```

- Errors: `link_invalid` (400) and `link_expired` (410). Both tell the buyer to sign in with
  their email instead.
- A link session holds **only that customer id** (one mode). That is safer: someone who gets
  hold of a forwarded email sees only that row's plans.
- The link works for 7 days and can be used more than once. See chapter 22 for making it
  single-use.

Old pay links (`/pay/<token>`) still work for 30 days, for emails already sent.

## 3. The plans list and one plan

```
GET /v1/portal/plans?store=<slug>
GET /v1/portal/plans/:id
```

`listPortalPlans` returns `{plans, store}`. Each plan is a **summary**: store (name, slug, logo,
contact), item, status, tenure, currency, `totalKobo`, `paidKobo`, `remainingKobo`, `paidCount`,
`next` (the next unpaid installment), `autopay` and the `card`. Late and open plans come first.

- `paidKobo` is what the buyer **really paid**: successful payments minus refunds (not
  `Plan.amountPaidKobo`, which counts only the plan balance).
- `remainingKobo` is what the unpaid installments will charge, fees included.
- `card.usable` uses `cardUsable` (section 5).
- `store=<slug>` keeps only that store's plans. The widget's `/config` now includes the store's
  `slug` so it can build the link (chapter 11).

`portalPlanDetail` adds:

| Field | What |
|---|---|
| `installments` | the schedule: sequence, due date, status, charge, late fee, paid at |
| `payments` | every finished payment on the plan, **including card checks** (found through `meta.planId`), with a `receipt` flag |
| `payoff` | the payoff quote (section 4), or null |
| `can` | `{pay, payoff, changeCard, autopay}`: what the buyer may do now |
| `chargeInProgress` | a saved-card charge is waiting on Paystack: paying now could pay twice, so `pay` and `payoff` are false |

## 4. Paying

```
POST /v1/portal/plans/:id/pay   {what: "next" | "payoff", saveCard?, embed?}
→ {reference, authorizationUrl, mock}
```

The page sends the buyer to `authorizationUrl` (Paystack, or the mock pay page). Paystack sends
them back to `/account/plans/<id>?reference=...` (plus `embed=1` when inside the store's site),
and the page asks:

```
GET /v1/portal/payments/:reference   → {reference, kind, status, message, cardSaved?, card?}
```

Like the checkout status (chapter 12, section 5) it **confirms with Paystack itself**, at most
once every 5 seconds per payment (a Redis key `confirm:<ref>`).

### 4.1 Pay the next payment early

`startInstallmentPayment` is shared with the pay link (`routes/public/pay.ts` now calls it). It
makes a `PENDING` `INSTALLMENT` transaction for the next unpaid installment with the same split
as a monthly charge, and `meta.via = 'portal'`.

With `saveCard: true`, `completeInstallment` also makes the card used **the plan's card** and turns
automatic payments on (unless that payment finished the plan). It writes the audit entry
`plan.card_changed` with `after.via = 'payment'`.

### 4.2 Pay off early

The maths is a pure function, so it is unit tested on its own:

```ts
// services/portal-rules.ts
export function payoffQuote(t, installments): PayoffQuote | null {
  const unpaid = installments.filter((i) => isInstallmentUnpaid(i.status)).sort((a, b) => a.sequence - b.sequence);
  if (!unpaid.length) return null;
  const balanceKobo = sum(unpaid.map((i) => i.amountKobo));
  const lateFeesKobo = sum(unpaid.map((i) => i.lateFeeKobo));
  const discountKobo = percentOf(balanceKobo, t.earlyPayoffDiscountBps);
  const base = balanceKobo - discountKobo + lateFeesKobo;
  const fee = pvFee(base, t.fees);
  const feeKobo = t.feePaidBy === 'CUSTOMER' ? fee : 0n;
  const chargeKobo = base + feeKobo;
  ...
}
```

In words:

1. Add up the **plan balance** left (the installments' `amountKobo`, no fees).
2. Take off the store's **early payoff discount** (`earlyPayoffDiscountBps`, frozen in
   `Plan.terms` when the plan was sold; `termsOf` reads it, 0 to 5000, else 0).
3. Add any **late fees** already charged.
4. PennyVault's fee is worked out on that one payment. The buyer pays it on top only when the
   plan's convenience fee is paid by the customer (`feePaidBy`), exactly like a monthly payment.
5. `savingKobo` = what the remaining monthly payments would have cost, minus `chargeKobo`.

`startPayoff` makes a `PAYOFF` transaction (reference `pv_po_...`) with
`meta.sequences` (which installments it pays) and `meta.discountKobo`.

When Paystack confirms it, `confirmPayment` sends it to **`completePayoff`**:

- It checks the payment (`paymentProblems`: amount, currency, status), then locks the plan row.
- It works out the quote **again**. If the plan is no longer open, or the charge or the list of
  installments differs from `meta.sequences` (a monthly charge landed meanwhile), the payment is
  **flagged for review** ("The plan changed before this payoff came in..."). The money is kept,
  and a person decides (refund or adjust). It never guesses.
- Otherwise: every unpaid installment becomes `PAID`, the plan becomes **`PAID_OFF`**
  (`settlePlanStatus(..., {payoff: true})`), `amountPaidKobo` grows by balance minus discount,
  `nextDueDate` becomes null and `completedAt` is set. Audit entry `plan.paid_off` with the
  discount.
- `sendPlanCompleted(plan, {payoff})` emails both sides, with the payoff line (chapter 13).

### 4.3 Change the card

Paystack only gives a reusable card code after a **real successful charge** with that card. So
changing the card is a small payment of `CARD_CHECK_KOBO` (₦50) that PennyVault takes and
refunds straight away:

```
POST /v1/portal/plans/:id/card   {embed?}   → {reference, authorizationUrl, mock}
```

- The transaction is kind **`CARD_CHECK`**, reference `pv_cc_...`, with **no `planId`** (it is not
  a plan payment) and `meta = {planId, currency}`. It goes to PennyVault's own account: no
  subaccount and no split (`subaccount: null` in `paystack.initialize`).
- `completeCardCheck`, under the plan lock: saves the card (`saveCard`, the same helper the first
  payment uses) if the plan is still open, makes it the plan's card and turns automatic payments
  on. The transaction becomes `SUCCESS` with `meta.cardSaved` and `meta.card` (the label).
- Ledger: `CUSTOMER_PAYMENT` +50, `PAYSTACK_FEE` −fee, `PV_REVENUE` −(50 − fee). Then it asks
  Paystack for a **refund** of the full ₦50: status `REFUNDED`, ledger `PV_REVENUE` +50,
  `REFUND` −50. PennyVault pays the Paystack fee.
- If the refund call fails, the payment is flagged for review. If Paystack later sends
  `refund.failed`, `settleRefund` reverses the refund lines (chapter 15) and flags it. No store
  email: the store has nothing to do with a card check.
- Audit `plan.card_changed` (`after.via = 'card_check'`) and the email `customer_card_changed`.
- For the buyer, `GET /payments/:ref` reports a refunded card check as `SUCCESS`, with
  `cardSaved` and `card`.

Card checks never count as store money: the merchant dashboard leaves out `kind: 'CARD_CHECK'`
everywhere (`STORE_KINDS` in `services/merchant-data.ts`): totals, review counts, activity,
payments list and CSV.

## 5. Automatic payments

```
POST /v1/portal/plans/:id/autopay   {on}   → {autopay}
```

Turning on needs a card that still works, or it answers `409 no_card`:

```ts
export function cardUsable(card, on: Date): boolean {
  if (!card || card.revokedAt || card.reusable === false) return false;
  ...
  return Date.UTC(year, month, 1) > on.getTime(); // cards work to the end of their expiry month
}
```

A change writes the audit entry `plan.autopay_changed`. With autopay off, the daily collections
job (chapter 15) skips the plan, and reminders carry a "Pay" button instead.

## 6. Receipts and statements (PDF)

```
GET /v1/portal/receipts/:transactionId   → application/pdf (attachment)
GET /v1/portal/plans/:id/statement       → application/pdf (attachment)
```

No PDF library: `lib/pdf.ts` writes a small PDF by hand (A4, the two built-in fonts Helvetica
and Helvetica-Bold, text, lines and boxes). It is about 150 lines and has no dependencies,
which matters for a payments service.

Things to know:

- The built-in fonts only know Western European letters (WinAnsi). `pdfText` writes `₦` as
  `NGN `, turns smart quotes and dashes into plain ones, and any other character outside the font
  becomes `?`.
- `textWidth` uses the real Helvetica character widths, so right-aligned amounts line up, and
  `wrapText` breaks long lines.
- `renderPdf` writes the cross-reference table with exact byte offsets. A wrong offset makes some
  viewers refuse the file, so the unit test checks them.

`services/portal-pdf.ts` lays out the receipt (amount, store, item, payment n of N, card,
reference) and the statement (plan summary, schedule, payments). Test-mode documents say
**TEST MODE: no real money moved**. A card check or a payment under review has no receipt (404).
Answers are `Cache-Control: private, no-store`.

## 7. Profile

```
GET /v1/portal/profile   → {firstName, lastName, email, phone, remindEmail, remindSms, hasTestPlans}
PUT /v1/portal/profile   {firstName?, lastName?, phone?, remindEmail?, remindSms?}
```

The update goes to **every** customer row in the session (`updateMany`), so test and live stay
the same. The **email can't change** here: it is how the buyer signs in, and it links their rows.
`remindEmail: false` stops reminder emails. Receipts and failed-payment emails always go.
`remindSms` is stored for when SMS is added (chapter 13, section 5).

## 8. The pages (frontend)

The portal pages live in `frontend/app/(CHECKOUT)/`: `account/`, `account/plans/[id]/`,
`account/profile/` and `m/[token]/`, with the code in `frontend/components/portal/`. They are
not part of the API, but you need them to test by hand:

- The token is kept in `sessionStorage` (`pv_portal_token`). A 401 from the API signs the buyer
  out.
- `?store=<slug>` and `?embed=1` are kept for the tab, because Paystack sends the buyer back with
  only `?embed=1`.
- Inside the widget's overlay (`embed=1`) a close button posts `{type: "pv:close"}` to the store's
  page, like checkout does.
- PDFs are fetched with the Bearer header and saved through a blob link, because a plain link
  can't carry the header.

## 9. Routes and limits

All under `app.use('/v1/portal', requireJson, portalRouter)`. Everything except `/auth/*` needs
the customer session (`requireCustomer`).

| Route | Limit per IP |
|---|---|
| `POST /auth/code` | 10 per 15 min |
| `POST /auth/verify` | 30 per 15 min |
| `POST /auth/link` | 30 per 15 min |
| `POST /plans/:id/pay` | 10 per minute |
| `POST /plans/:id/card` | 5 per minute |
| PDFs | 30 per minute |
| `GET /payments/:reference` | 120 per minute |
| `PUT /profile` | 20 per minute |

## 10. Tests

`test/unit/portal-rules.test.ts` (13 tests): the new terms fields, payoff quote (discount, late
fees, fee paid by the customer, nothing left), `cardUsable`, sign-in link signing, expiry and
purpose, PDF text and widths, a valid PDF with correct offsets.

`test/integration/portal.test.ts` (13 tests), all through the API with mock Paystack:
- sign in by code (an unknown email gets the same answer and no email, a wrong code, a used
  code) and by link (it opens the plan; forged and expired links), no session → 401, logout;
- a buyer with two stores sees both, `?store=` shows one, the widget config has the slug;
- plan detail, another buyer's plan → 404;
- pay early with `saveCard` → card and autopay set;
- pay off → `PAID_OFF`, discount, emails; a payoff that no longer matches → review;
- `charge_in_progress`;
- card check → card saved, refunded, ledger back to zero, audit and email, not in the store's
  payments;
- autopay on/off and `no_card`;
- receipt and statement PDFs; profile.

## Check

1. `npm test`: all pass (387).
2. In the browser, make a plan with the demo shop (chapter 19, section 5). Then open
   `http://localhost:3000/account`, enter the buyer's email, and type the test code shown.
3. Open the plan:
   - **Pay payment 2 now** → mock pay page → back on the plan, "Payment received", the schedule
     shows payment 2 paid. **Receipt** downloads a PDF.
   - **Change card** → pay the ₦50 → "Done: Visa card ending 4081 is now the card...".
   - Turn **Automatic payments** off and on.
   - **Pay off everything** → the plan shows "Paid off".
4. Make a sign-in link and open it in a private window:
   ```bash
   cd backend
   npx tsx -e "import {portalLink} from './src/lib/paylink'; console.log(portalLink('<customerId>', '<planId>'))"
   ```
   It opens the plan, signed in.
5. On the demo shop, click **My installments** → the portal opens in the overlay with only that
   store's plans.
