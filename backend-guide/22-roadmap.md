# 22. What comes next (after M10)

This chapter lists what is left after M10 and how it plugs into what exists. When a milestone is
built, move its explanation into a proper chapter (or a new one), add its endpoints to
chapter 20, and note it in the change log in [README.md](README.md).

> Items below are open work, not a plan. Details are settled when each is picked up.

---

## M5: Payment processing (built)

Built and explained in chapter 12: the Paystack webhook, the BullMQ job queue and worker,
`confirmPayment`, the plan, the saved card, the ledger, the emails, and the mock pay flow.

Open items left from M5:
- Old `PENDING` transactions (abandoned payment pages) are not closed yet. The daily
  reconciliation will verify them with Paystack and mark them `FAILED`.
- ~~Transactions with `needsReview` have no screen~~: the staff console lists them since M10
  (chapter 18, section 6).
- `charge.failed`, `refund.processed` and `refund.failed` are acted on since M7 (chapter 15).
  Transfer events are stored but not acted on.

## M6: Merchant dashboard with real data (built)

Built and explained in chapter 14: overview numbers, plans (filters, search, pages), plan detail,
customers, payments with CSV export, reminders, item release, notes, cancel with a Paystack
refund, and the dashboard Sandbox (test checkout + event log).

Open items left from M6:
- Payments flagged `needsReview` are counted in the sidebar but can't be refunded from the
  dashboard; staff handle them in the console (chapter 18).
- The Payouts page shows each payment's split. Paystack settlement batches (when the money
  actually reached the bank) are not read yet.

## M7: Collections (built)

Built and explained in chapter 15: the repeatable jobs (Lagos time), monthly charges with
`charge_authorization`, retries, reminders, overdue with the late fee, default after the grace
days, plan completion, the pay link, the refund webhooks, and the plan simulator.

Open items left from M7:
- **SMS** reminders: no provider yet (`sms_enabled` flag, chapter 13).
- ~~Payoff and changing the saved card~~: done in M8 (chapter 16).
- ~~Emails link to the pay link~~: since M8 they carry a portal sign-in link; old pay links keep working.
- A real Paystack test charge of a saved card needs a real test subaccount; the tests and the
  simulator use mock Paystack. "Decline next charge" only works with `PAYSTACK_MOCK=true`.
- A **defaulted** plan stays open and keeps being charged. What else happens (collections
  partner, write-off, stopping charges) is a business decision; the store can cancel the plan.

## M8: Customer portal (built)

Built and explained in chapter 16: sign-in by emailed code or 7-day sign-in link (customer
session, `Authorization: Bearer`), plans with every store or one store's (`?store=`, the
widget's "My installments" in an overlay), pay early (optionally saving the card), pay off with
the early payoff discount (`PAID_OFF`), change card with a ₦50 check payment refunded at once,
automatic payments on/off, receipt and statement PDFs, profile and reminder choices.

Open items left from M8:
- **SMS**: still no provider; `remindSms` is stored only.
- **Sign-in links** can be used again for their 7 days. Making them single-use needs a used-link
  store (Redis key per link until it expires); forwarded emails are the risk.
- **Card check cost**: PennyVault pays Paystack's fee on each ₦50 check (the ₦50 is refunded).
- **Framing**: the portal and checkout can be framed by any site; see the `frame-ancestors`
  decision below.
- A payoff flagged for review (the plan changed while the buyer paid) needs a person to refund
  or adjust it, then close it in the staff console (chapter 18).

## M9: Merchant server API and webhooks (built)

Built and explained in chapter 17: the secret-key API (server sessions, plans by `merchantRef`,
release), webhook endpoints per mode with signing secrets, the seven events, delivery with
retries kept in the database, the delivery log and "send again", and the widget's
`data-session`.

Open items left from M9:
- **Buyer details for server sessions**: the store's server can't pass the buyer's name, email
  or phone yet; the buyer types them at checkout.
- ~~Live events~~: live mode exists since M10; live events start with the first live plan.
- `payment.failed` is only sent for automatic monthly charges, not for a buyer leaving
  Paystack's page.
- **No refund event**: `plan.cancelled` carries `refundKobo`, but a refund that Paystack
  finishes later (`refund.processed`) sends nothing to the store.
- **Delivery log retention**: rows are kept forever. A cleanup job (e.g. delete delivered rows
  after 30 days) is needed before there is real traffic.
- **Framing**: still the `frame-ancestors` decision below.

## M10: Going live and the staff console (built)

Built and explained in chapter 18: submit for review, the staff console (sign-in with password and
authenticator code, roles, approve with the live subaccount, ask for changes, suspend, reactivate,
fee), the Test / Live switch and live keys, flagged payments, nightly reconciliation and cleanup,
checkout `frame-ancestors`, and Sentry error reporting.

## After M10: offline payments and staff tools (built)

Built and explained in chapter 24: offline payments recorded by the store (with undo and fees
owed), staff invites, merchant team members and buyers in the console, system health and the
email log, console refunds, settlements and payouts, faster reconciliation.

## Fees, defaulted plans, currencies and SMS (built)

Built and explained in chapter 25: the 5% fee staff change in the console, what happens to
defaulted plans (the store chooses: keep charging, stop charges, collections partner, write-off),
NGN/GHS/KES/ZAR/USD with a Paystack account per currency, text messages through Termii,
per-store switches, webhooks across stores, offline payments and default actions in the server
API, checkout prefill, refund and collections webhook events, single-use sign-in links, worker
health.

Open items (operations, not code):
- **Deploy, backups and the pilot** (chapter 23).
- **Paystack accounts per country**: a Paystack business account (and keys) in each country to
  sell in; until then only the main account's currencies work.
- **Termii**: an account, an approved sender ID (and DND approval) and `TERMII_API_KEY`.
- **A real Paystack test subaccount** check end to end before the pilot.
- **Uptime monitor** on `/health` and `/health/worker`.
- **Lawyer review** of the agreement (now with the collections and stop-charging wording) and the
  legal pages.

## Affiliates (in progress)

A standalone product (a store can use it without Installments). Chapter 26.

- **A1 built**: tables, the commission engine (`services/affiliate-math.ts`), program settings
  (direct or nested, levels and rates, attribution, minimum payout, terms, landing page, pause).
- **A2** join page, approval, the tree and the Affiliates page.
- **A3** tracking (script, short links, coupons) and sales (server API, browser call, by hand),
  commissions, webhook events, fraud checks.
- **A4** affiliate portal on PennyVault (one-time code sign-in, links, team, earnings, bank).
- **A5** payouts: batches, Paystack transfers from the store's own account, or mark as paid + CSV.
- **A6** pricing switch (free / subscription) and subscription billing.
- **A7** console, docs, marketing copy.

## Decisions made

- PennyVault's fee: 5% for new stores (staff can change it; plans keep the fee they were sold with).
- Defaulted plans: each store decides; test-mode collections emails go to the store; a write-off
  doesn't email the buyer.
- Currencies: any Paystack currency; a store can change currency only before going live, with
  nothing running, and adds its bank account again.
- Affiliates: the store chooses direct or nested (2 to 5 levels, upline paid on top, max 50% in
  total, nothing for recruiting alone); sales reported by server API, browser call (approved by the
  store) or by hand; referral links, short links and coupon codes; affiliates manage everything in
  a portal hosted by PennyVault; payouts from the store's own Paystack account or by hand
  (PennyVault never holds the money); free for now, with a staff switch to a subscription.

## How to add a feature (the routine)

1. Schema change? Edit `schema.prisma`, `npx prisma migrate dev --name ...`, read the SQL.
2. Pure logic in `services/` (or `lib/`), with unit tests first.
3. Route in `routes/...`: validate with zod, scope by merchant and mode, role check, audit
   important actions, use `AppError` helpers.
4. Mount it in `app.ts` if it's a new router.
5. Integration tests through the API.
6. `npm run typecheck && npm test`.
7. Update this guide: chapter, API reference, env table, change log, and
   `node backend-guide/tools/build-listings.mjs`.
