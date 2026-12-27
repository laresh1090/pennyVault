# 26. Affiliates: data model, commission engine, program settings, join page, approval, tracking and sales, partner portal, payouts, staff console, pricing

Affiliates is a **product of its own**. A store can use it without Installments: it runs an
affiliate program for sales made on its own website, and PennyVault tracks who brought each sale
in, works out the commission and helps the store pay it. This chapter covers milestones A1 (the
tables, the commission rules and the program settings), A2 (the join page, approval, each
person's own rate and the tree), A3 (clicks, short links, coupons, referred sales and their
commissions), A4 (the partner portal), A5 (payouts), A6 (what stores pay PennyVault for
Affiliates: free, or a monthly subscription) and A7 (what staff see, the public docs, the last
checks).

At the end of this chapter:

- The database has every Affiliates table: affiliates (with their upline), clicks, coupons,
  referred sales, commissions, payout batches, the store's own Paystack key, and subscriptions.
- `services/affiliate-math.ts` holds every money and tree rule as pure, fully tested functions.
- The store picks a **Direct** or **Nested** program, and for nested, how many levels earn and what
  each earns. The settings page shows what one sale costs the store.
- People join on `/join/<store>` (or a recruit link `?by=<code>`), prove their email with a code,
  and the store approves, declines, pauses or removes them, sets their own rate, moves them to
  another upline and invites people by email.
- Visitors from a partner's link are tracked by the script tag (also on stores without
  Installments) or a short link `/r/<store>/<code>`. Sales come in from the store's server
  (`POST /v1/referrals`), from the thank-you page (`PennyVault.track('sale')`, reviewed first) or by
  hand, and every earning level gets its commission, held for the program's hold days.
- Partners sign in at `/partners` with an emailed code and see every store they promote: links
  (copy, WhatsApp, QR code, a link to any page), coupons, money on hold / ready / paid, sales, their
  team and payouts, and they add the bank account they are paid into.
- On each payout day a draft payout is made for the store to check. The store pays it in one click
  from **its own** Paystack balance (its own secret key, stored encrypted), or pays from its bank and
  marks it paid (CSV for the bank). Partners are emailed; failed transfers go back into their
  balance for the next payout.
- Staff choose in the console whether Affiliates is **free** or a **monthly subscription** (a price
  per currency, trial days, grace days). Stores using it in live mode get a trial, then their saved
  card is charged monthly on PennyVault's own Paystack account; if a payment stays unpaid past the
  grace days, live sales stop being credited until the store pays.
- Staff see each store's program, people, clicks, sales, commission and payouts (test and live) on
  the store's page in the console, next to its subscription.

Full files: [services/affiliate-math.ts](appendix/backend/src/services/affiliate-math.ts.md),
[services/affiliates.ts](appendix/backend/src/services/affiliates.ts.md),
[routes/merchant/products.ts](appendix/backend/src/routes/merchant/products.ts.md),
[routes/merchant/affiliates.ts](appendix/backend/src/routes/merchant/affiliates.ts.md),
[routes/public/join.ts](appendix/backend/src/routes/public/join.ts.md),
[services/referrals.ts](appendix/backend/src/services/referrals.ts.md),
[routes/api/affiliates.ts](appendix/backend/src/routes/api/affiliates.ts.md),
[routes/public/short-links.ts](appendix/backend/src/routes/public/short-links.ts.md),
[routes/public/widget.ts](appendix/backend/src/routes/public/widget.ts.md),
[services/partner-portal.ts](appendix/backend/src/services/partner-portal.ts.md),
[routes/public/partners.ts](appendix/backend/src/routes/public/partners.ts.md),
[lib/banks.ts](appendix/backend/src/lib/banks.ts.md),
[services/affiliate-payouts.ts](appendix/backend/src/services/affiliate-payouts.ts.md),
[lib/store-paystack.ts](appendix/backend/src/lib/store-paystack.ts.md),
[services/billing.ts](appendix/backend/src/services/billing.ts.md),
[services/billing-rules.ts](appendix/backend/src/services/billing-rules.ts.md),
[services/platform-settings.ts](appendix/backend/src/services/platform-settings.ts.md),
[services/affiliates-admin.ts](appendix/backend/src/services/affiliates-admin.ts.md),
[services/affiliate-import-rules.ts](appendix/backend/src/services/affiliate-import-rules.ts.md),
[services/affiliate-import.ts](appendix/backend/src/services/affiliate-import.ts.md),
[prisma/schema.prisma](appendix/backend/prisma/schema.prisma.md).

## 1. How it works (the whole product)

1. The store sets up its program: commission, Direct or Nested, who can join, when it pays.
2. People apply on the store's **join page** (hosted by PennyVault) and the store approves them,
   or lets everyone in.
3. Each affiliate gets ways to send buyers: a **referral link** (`yourshop.com/?ref=tunde`), a
   **short link** we host (`/r/<store>/<code>`), and a **coupon code** (`TUNDE10`).
4. When a referred buyer pays, the store reports the sale: from its **server** (secret key), with a
   **browser call** on its thank-you page (waits for the store's approval, because it can be
   faked), or **by hand** in the dashboard.
5. PennyVault creates the **commissions**: the seller's, and in a nested program their upline's.
   Each waits out the **hold days** (the store's refund window), then becomes payable.
6. On payout day the store reviews a **payout batch** and pays it: with **Paystack transfers from
   its own Paystack account** (one click), or from its bank and marks it paid. PennyVault never
   holds the money.
7. Affiliates see their links, sales, team and earnings in the **affiliate portal** on PennyVault,
   signing in with a one-time code.

Pricing: free for now. Staff can switch Affiliates to a monthly **subscription** later (A6).

## 2. Direct or nested

| | Direct | Nested (network) |
|---|---|---|
| Who earns on a sale | The affiliate who made it | The affiliate who made it, plus their upline |
| Recruiting | No | Affiliates share a recruit link; recruits join under them |
| Levels | 1 | 2 to 5, chosen by the store |
| Rates | The commission | The commission for level 1, then a rate per upline level |

Like a real estate agency: Tunde recruits Amaka, Amaka recruits Kofi. On a 3-level program with
5% / 2% / 1%, a ₦100,000 sale by Kofi pays Kofi ₦5,000, Amaka ₦2,000 and Tunde ₦1,000. The store
pays the upline **on top** of the seller's commission. All levels together may not pass **50%** of
the sale. Nothing is ever earned for recruiting someone, only on real sales (this keeps the program
clear of pyramid-scheme rules).

Rules the engine follows:

- **Percentage programs** pay each level a percentage of the sale (`levelBps`). **Fixed programs**
  pay each level a fixed amount per sale (`levelKobo`).
- A store can give one affiliate **their own rate**; it applies to that affiliate's own sales only.
- An upline affiliate who is **paused or removed earns nothing**; their level is skipped, it is
  not passed further up.
- `PER_INSTALLMENT` (a percentage of each installment) only makes sense with Installments, so the
  API refuses it for stores without Installments.

## 3. The tables

| Table | What it holds |
|---|---|
| `AffiliateProgram` | (extended) `structure` DIRECT/NESTED, `levels`, `levelBps` / `levelKobo` (level 2 onward), `attribution` LAST_CLICK/FIRST_CLICK, `minPayoutKobo`, `terms`, `landingUrl`, `paused` |
| `Affiliate` | One person promoting one store: email, name, `code` (unique per store), status (PENDING, ACTIVE, PAUSED, REMOVED, REJECTED), `parentId` and `ancestorIds` (their upline, nearest first) and `depth`, own rate, payout bank, Paystack transfer recipient per mode |
| `AffiliateClick` | A visit through a link: affiliate, mode, the visitor's random id, landing page, hashed IP |
| `AffiliateCoupon` | A coupon code that credits an affiliate (stored in capitals, unique per store). The discount itself lives in the store's checkout |
| `Referral` | A referred sale: affiliate, `source` (API, BROWSER, MANUAL), `status` (PENDING_REVIEW, APPROVED, REJECTED, REFUNDED), `orderRef` (unique per store and mode), amount, refunded amount, coupon, flag |
| `Commission` | What one affiliate earns from one sale at one `level`: amount, status (HELD, AVAILABLE, IN_PAYOUT, PAID, CANCELLED), `availableAt`, `adjustsId` for refund rows, payout line |
| `AffiliatePayout` / `AffiliatePayoutItem` | A payout batch per store, mode and currency, and one line per affiliate with the bank details used and the transfer result |
| `MerchantPaystackLink` | The store's own Paystack secret key per mode, **encrypted**, for paying affiliates from its balance |
| `Subscription` / `SubscriptionInvoice` | A store's subscription to a product and each monthly charge (used once staff switch on pricing) |

**Why `ancestorIds`?** Finding a seller's upline is the hot path on every sale. Storing the list
(nearest first) means one row read instead of walking up the tree. The tree itself is `parentId`.
When the store moves someone to another upline, `rebase()` rewrites the list for everyone below
them.

**Why refunds add rows instead of editing amounts.** A commission keeps what was earned. A refund
adds a negative row (`adjustsId` points at the original), so the history shows both, and a refund
after payment simply takes the money off the next payout.

Affiliates are shared by test and live; clicks, sales, commissions and payouts carry the `mode`.
Test commissions are never paid with real money.

## 4. The engine (`services/affiliate-math.ts`)

All pure functions; `test/unit/affiliate-math.test.ts` covers every line and branch.

| Function | What it does |
|---|---|
| `commissionsForSale(rates, seller, upline, amount)` | One share per earning level, seller first. Skips inactive affiliates and zero shares |
| `earningLevels(rates)` | 1 for Direct; `levels` (max 5) for Nested |
| `costPerSale(rates, amount)` | What the store pays on one sale when every level is filled (the settings preview) |
| `rateIssues(rates)` | Problems as `{ field: message }`: 2 to 5 levels, a rate for every upline level, 50% cap |
| `refundActions(rows, sale, refunded, now)` | After refunds total `refunded`: cancel unpaid commissions on a full refund; otherwise add negative rows cutting each commission by the refunded share (rounded half up), less what was already cut. Unpaid rows keep their hold; paid ones are taken off the next payout |
| `availableAt(occurredAt, holdDays)` | When a commission becomes payable |
| `payableTotals(rows, minPayout)` | Total per affiliate from AVAILABLE rows, only those at or above the minimum. Negative totals wait |
| `nextPayoutDay(from, schedule)` / `isPayoutDay` / `lastWorkingDay` | Fridays, or each month's last Monday-to-Friday |
| `placeUnder(parent)` / `canMoveUnder(who, to)` / `rebase(member, movedId, ancestors)` | The tree: place a recruit, refuse moves into your own downline, fix ancestors after a move |
| `codeCandidates(name)`, `normalizeCode`, `normalizeCoupon`, `CODE_RE`, `COUPON_RE` | Link codes from a name (`tunde`, `tundea`, `tunde2`...) and coupon format |

Example, the refund rule:

```ts
// a ₦1m sale, a ₦50,000 commission already paid, then a ₦250,000 refund:
refundActions([paidRow], 1_000_000_00n, 250_000_00n, now);
// → [{ kind: 'adjust', adjustsId: paidRow.id, amountKobo: -12_500_00n, status: 'AVAILABLE', availableAt: now }]
```

## 5. Program settings API

`PUT /v1/merchant/affiliates/program` (permission `settings`) takes the onboarding fields plus:

| Field | Default | Rule |
|---|---|---|
| `structure` | `DIRECT` | `DIRECT` or `NESTED` |
| `levels` | 1 | 2 to 5 for nested; saved as 1 for direct |
| `levelBps` | `[]` | Percentage programs: one rate per upline level (bps) |
| `levelKobo` | `[]` | Fixed programs: one amount per upline level |
| `attribution` | `LAST_CLICK` | Or `FIRST_CLICK`. A coupon always wins |
| `minPayoutKobo` | 0 | Smaller balances wait |
| `terms` | null | Up to 5,000 characters, shown on the join page |
| `landingUrl` | null | Where short links go; must be on one of the store's websites |
| `paused` | false | No new applicants, no new sales credited |

The route keeps only the fields that apply (a direct program saves `levels: 1` and no rates; a
percentage program drops `levelKobo`), runs `rateIssues`, and audits `before` and `after`. Old
onboarding payloads without the new fields still work, because every new field has a default.

## 6. In the dashboard

- **Onboarding** and **Settings → Products → Affiliate program** use the same form
  (`AffiliatesSetup` in `frontend/components/onboarding/product-setup.tsx`): Direct / Nested tiles,
  the number of levels, a rate per level, and a line like "On a ₦100,000 sale you pay ₦10,500 in
  commission (₦7,500 + ₦2,000 + ₦1,000, when every level is filled)".
- The Settings card (`frontend/components/dashboard/affiliates-settings.tsx`) adds the extras:
  smallest payout, which link gets the sale, where links go, terms and pause.
- The **Affiliates** page is described in section 7.

## 7. Join page, approval and the tree (A2)

Code: `services/affiliates.ts` (the rules, emails and lists), `routes/public/join.ts` (the public
page's API) and `routes/merchant/affiliates.ts` (the dashboard's API).

### The join page

The page lives on the checkout site at `/join/<store-slug>`
(`frontend/app/(CHECKOUT)/join/[slug]`) and calls the API through the site's `/api` rewrite.

| Call | What it does |
|---|---|
| `GET /v1/join/:slug?by=&invite=` | The store, the program in words ("5% of every sale you make", "2% on sales by people you recruit, 1% on sales 2 levels down"), terms, whether it is open, the recruiter's first name, the invited email |
| `POST /v1/join/:slug/code` `{email}` | Emails a 6-digit code (`affiliate_join_code`). Refuses removed people, people who already applied, and paused programs before any code is sent. Outside production the answer includes `testCode` |
| `POST /v1/join/:slug` | `{name, email, phone?, promoteWhere?, code?, by?, invite?, otp, acceptTerms: true}`: checks the code, then `applyToJoin` |

Rate limits per IP: 120 page loads, 10 codes and 30 applications every 15 minutes. One code "box"
per store and email, with a 30-second wait before another code.

`applyToJoin`:

- **Status:** `ACTIVE` when the program approves everyone or the person came from the store's
  invite for that same email; otherwise `PENDING`.
- **Upline:** `by` counts only in a nested program and only if that person is `ACTIVE`; then
  `placeUnder` fills `parentId`, `ancestorIds` and `depth`.
- **Link code:** the one they typed (checked against `CODE_RE`, reserved words like `admin`, and
  codes already taken: `409 code_taken`), else the first free one from `codeCandidates(name)`.
  Two people getting the same generated code at the same moment is caught by the unique index and
  retried with the next one.
- **Declined before?** They may apply again: the same row is updated, keeping their code.
- **Emails:** the store gets `merchant_affiliate_applied`; the person gets `affiliate_applied`
  (pending) or `affiliate_approved` with their links (active); an active recruit's upline gets
  `affiliate_new_recruit`.

An invite link (`?invite=<token>`) is a one-time Redis token (`affiliate_invite`, 14 days) holding
the store and email. It is used up when that email joins, so it can't be passed on to skip approval.

### The dashboard API

| Call | Permission | What it does |
|---|---|---|
| `GET /v1/merchant/affiliates?status=&q=&page=` | read | 50 per page, newest first; without `status` hides declined and removed people. Each row has its upline, recruit count and stats; `counts` per status |
| `GET /v1/merchant/affiliates/links` | read | The store's join link |
| `GET /v1/merchant/affiliates/tree?parent=` | read | One level of the tree (no `parent` = people who joined directly). Removed people stay only while they still have recruits |
| `POST /v1/merchant/affiliates/invite` `{email, name?}` | settings | Emails an invite (`affiliate_invite`), 50 an hour per store |
| `GET /v1/merchant/affiliates/:id` | read | The person, stats, the actions that apply, their upline (nearest first), direct recruits, team size per level, their referral and recruit links |
| `PATCH /v1/merchant/affiliates/:id` | settings | `{commissionBps?, commissionKobo?, note?}`: their own rate (`null` = back to the program rate) and a private note |
| `POST /v1/merchant/affiliates/:id/move` `{parentId}` | settings | Another upline (`null` = directly under the store). Their whole team moves with them |
| `POST /v1/merchant/affiliates/:id/approve\|reject\|pause\|resume\|remove` | settings | Status change by `nextStatus`; anything else is `400 invalid_status` |

Rules worth knowing:

- **Own rate:** only the field that matches the program's type is kept. For a percentage program the
  person's rate plus every upline level must stay within 50%, the same ceiling as the program.
- **Moves** refuse an upline that isn't active or paused, and anyone in the person's own team
  (`canMoveUnder`). The person and everyone below them are updated in one transaction (`rebase`).
- **Approving** sends the welcome email with their links and tells their upline; the other actions
  send `affiliate_status`. A declined person can still be approved later; a removed person can't
  rejoin.
- Stats (`statsFor`) count in the dashboard's mode: clicks, approved sales less part refunds
  (fully refunded and rejected sales don't count), and commission on every level that isn't
  cancelled.
- Every change is audited (`merchant.affiliates.*`).

### In the dashboard

`frontend/components/dashboard/affiliates-view.tsx`:

- **Affiliates** (`/dashboard/affiliates`): active and waiting counts, the join link with a Copy
  button, status filters, search, approve and decline on each waiting row, and for nested programs
  a **Tree** view that opens one level at a time. Filters live in the address
  (`?status=&q=&page=&view=tree`).
- **One person** (`/dashboard/affiliates/<id>`): the actions that apply, clicks / sales / earned /
  rate, their links, their upline and recruits, **Edit** (own rate and private note) and
  **Change upline**.
- **Invite someone** opens a small form that sends the invite email.

## 8. Tracking and sales (A3)

Code: `services/referrals.ts` (clicks, who gets a sale, commissions, refunds, coupons, lists,
webhooks), `routes/public/widget.ts` (the script's calls), `routes/public/short-links.ts`,
`routes/api/affiliates.ts` (secret key), `routes/merchant/affiliates.ts` (dashboard) and
`widget/src/index.ts` (pv.js).

### The script on an Affiliates-only store

Before A3, `loadWidgetKey` refused any key whose store had no Installments rules. Now
`loadScriptKey` answers every valid key with `rules: null` when Installments isn't set up, and
`installmentsOf()` gives the Installments side or null. The installment calls (`/resolve`,
`/session/:id`, `POST /v1/checkout/sessions`) answer `not_enabled` for such a store, and
`/config` sends `discovery: "off"` when Installments isn't turned on, so the script never places a
button there. `/config` also sends `affiliates: {cookieDays, attribution: "last"|"first"}`, or
`null` when the store runs no program (`trackingOn`: product on and set up, not suspended, live
only once live is enabled).

### Clicks

| Way in | What happens |
|---|---|
| A page opened with `?ref=<code>` (or `?pv_ref=`) | pv.js calls `POST /v1/widget/click {code, visitorId, pageUrl}`. `recordClick` counts it for an `ACTIVE` or `PAUSED` person; the same visitor and person within 24 hours gets the same click back. 60 a minute per IP |
| Short link `/r/<store>/<code>` | The checkout site forwards it (`next.config.ts` rewrite) to `GET /v1/r/:slug/:code`, which counts the click (visitor cookie `pv_vid`, 30 a minute per IP) and redirects to the landing page with `?ref=<code>&pv_click=<click id>`. Link previews (WhatsApp, Facebook, X, Slack... by user agent) are redirected without counting. Unknown code: the landing page without `ref`. Unknown store or no website: 404 |

The script keeps `{code, clickId, exp}` in `localStorage` (`pv_ref`) and in a first-party cookie
`pv_ref=<code>.<clickId>` for the program's cookie days. With `pv_click` in the address it keeps
that click instead of counting another. **Last click** replaces the referral; **first click** keeps
an unexpired one from someone else (the new click is still counted). The IP is never stored, only
a per-store hash.

### Who gets a sale

`recordSale(merchant, mode, source, input)`:

1. The program must be on (`422 not_enabled`) and not paused (`409 program_paused`). The currency
   must be the store's (`400 currency_mismatch`); the date can't be in the future.
2. **Credit**, in this order: an active **coupon** (`AffiliateCoupon`, upper case); a **click id**
   from this store and mode, inside the cookie window; a bare **ref code**. Manual sales name the
   person. Nobody: `422 no_affiliate`. A person who isn't `ACTIVE` or `PAUSED`:
   `422 affiliate_not_active`.
3. **Status:** `API` and `MANUAL` sales are `APPROVED`; `BROWSER` sales wait as `PENDING_REVIEW`.
   A buyer email equal to the partner's own is flagged `self_referral` and waits for review too
   (except manual ones: the store typed it in).
4. The sale and its commissions are written in one transaction. The same order number twice in a
   store and mode is `409 duplicate_order` (unique index).

### Commissions

`createCommissions` takes the seller and their upline (`ancestorIds`, up to the program's levels)
through `commissionsForSale`: one row per earning level, with `availableAt` = sale date + hold
days, `HELD` (or `AVAILABLE` straight away for an old sale whose hold is already over). A paused
person earns nothing, but their active upline still does. The hourly job `commissions.release`
(`releaseHeldCommissions`, minute 15) moves `HELD` rows whose time has come to `AVAILABLE`.

- **Approve** a waiting sale: its commissions are created then.
- **Reject** a waiting or approved sale: `applyRefund` with the whole amount cancels unpaid rows;
  paid ones get a negative row taken off the next payout (A5).
- **Refund** (`refundSale`, full or part): `refundedKobo` grows, a full refund makes the sale
  `REFUNDED`, and `refundActions` cuts every level by the same share (negative rows with
  `adjustsId`). A refund on a waiting sale is remembered and applied when it is approved.

Status changes use `updateMany ... where status and refundedKobo are still what we read`, so two
clicks at once can't apply a refund twice (`409 changed`).

### Coupons

Everyone who becomes active (auto approval, approval, resume) gets their link code in capitals as
a coupon (`ensureDefaultCoupon`; skipped if someone already has it). The store adds more (up to 10
a person) or removes them on the person's page. The discount itself is set up in the store's own
checkout; PennyVault only maps the code to the person.

### The APIs

| Call | Who | What it does |
|---|---|---|
| `POST /v1/widget/sale?key=pk_` | the thank-you page | `{orderRef, amountKobo, currency?, email?, coupon?, ref?{code, clickId}}` → `201 {ok, status: "PENDING_REVIEW"}`. 20 an hour per IP |
| `POST /v1/referrals` | secret key | `{orderRef, amountKobo, currency?, ref? \| clickId? \| coupon?, customerEmail?, occurredAt?}` → `201` the referral. `ref` may be the `pv_ref` cookie as it is (`code.clickId`) |
| `POST /v1/referrals/:orderRef/refund` | secret key | `{amountKobo?}` (none = the rest) |
| `GET /v1/referrals`, `/v1/referrals/:orderRef` | secret key | `?status=&affiliate=<code>&limit=&startingAfter=`, newest first |
| `GET /v1/affiliates` | secret key | `?status=&limit=&startingAfter=`: people with their coupons and links |
| `GET /v1/merchant/affiliates/overview` | read | Active / waiting people, clicks and approved sales in the last 30 days, sales to check, commission owed and payable, next payout day, top 5 sellers |
| `GET /v1/merchant/affiliates/sales?status=&affiliate=&q=&page=` | read | 50 a page with `counts` per status |
| `POST /v1/merchant/affiliates/sales` | finance | A sale typed in: `{affiliateId, orderRef, amountKobo, customerEmail?, occurredAt?, note?}` |
| `POST /v1/merchant/affiliates/sales/:id/approve\|reject` | finance | Review |
| `POST /v1/merchant/affiliates/sales/:id/refund` | finance | `{amountKobo?}` |
| `POST /v1/merchant/affiliates/:id/coupons`, `DELETE .../coupons/:couponId` | settings | `{code, discount?}`; `409 coupon_taken`, `400 too_many_coupons` |

The person's page (`GET /v1/merchant/affiliates/:id`) now also has `links.short`, `coupons`, their
latest 10 `sales` and `salesTotal`.

**Webhook events** (added to `WEBHOOK_EVENTS`): `affiliate.applied`, `affiliate.approved` (sent to
the store's endpoints in both modes, since people are the same in test and live),
`referral.created`, `referral.approved`, `referral.rejected`, `referral.refunded` (in the sale's
mode; `data` is the referral as `GET /v1/referrals/:orderRef` shows it). A5 adds `payout.paid` and
`payout.failed` (section 10).

### In the dashboard

`frontend/components/dashboard/affiliate-sales.tsx`:

- **Affiliates → Sales** tab (`/dashboard/affiliates?tab=sales`, `&affiliate=<id>` for one
  person): filters with counts, search, approve / reject waiting sales, refund (all or part) or
  reject approved ones, **Add a sale**, and **How sales get here** with code to copy. The tab shows
  how many sales are waiting.
- The page's stats show referred sales and commission owed (last 30 days).
- **One person**: their short link, a **Coupons** card and their latest **Sales**.
- **Overview → Affiliates**: real numbers, a "sales to check" notice and the top sellers.
- Webhook settings list the new events.

## 9. The partner portal (A4)

One sign-in for everyone who promotes a store, on PennyVault (`/partners` on the checkout site),
so stores do no work and bank details never touch a store's website. A partner is an **email**:
each store they joined is one `Affiliate` row ("membership"), and the portal shows them all.

### Signing in

Like the customer portal (chapter 16): `POST /v1/partners/auth/code` emails a 6-digit code
(`partner_portal_code`) if the email has any membership that isn't a rejected application, and
gives the same answer either way. `POST /auth/verify` checks it (`services/otp.ts`) and answers a
token for a new session kind in `lib/sessions.ts`:

```ts
| { kind: 'partner'; email: string };
```

It is a **Bearer token**, not a cookie, for the same reason as the customer portal: the portal
can open inside a store's website, where browsers block cookies. `sessions.ts` now keeps a set of
such kinds (`BEARER`) instead of checking for `'customer'`. The frontend keeps the token in
`sessionStorage` (`components/partners/partner-session.ts`). Every request looks the person's
rows up by the session's email, so `:id` from another email answers `404`.

### What a partner sees (`services/partner-portal.ts`)

- **`partnerHome`** (`GET /me`): every store with its status, code, mode, and money:
  `earningsFor` groups the person's commissions by state: HELD (on hold), AVAILABLE (ready),
  IN_PAYOUT, PAID; refund adjustments (negative rows) count, cancelled rows don't. Numbers are in
  the store's **current mode**: live once the store is live, else test (the page says so). `?store=`
  limits it to one store, for a link from that store's site.
- **`partnerStore`** (`GET /stores/:id`): the program in words with **their own rate** if the store
  set one; links (only while active or paused; the recruit link only for active people in a nested
  program); active coupons; clicks and sales; money with the date the next held commission is
  ready; the next payout day (`nextPayoutDay`); the bank as name + last 4 digits; payouts (lines of
  batches the store has sent, not drafts); the first page of sales.
- **The team** (nested programs): direct recruits by name with their own team size and what their
  sales earned this person (level-2 rows), then each level below as a head count and what that
  level earned. Level 1 = their recruits, which is commission level 2. Levels deeper than the
  program pays are shown as "doesn't earn".
- **`partnerSales`**: sales they made plus sales their team made that earned them something (any
  commission row of theirs). Their own sales show the order number; team sales show only the
  seller's first name, the amount and what they earned. Buyers' emails are never sent.

### Bank details

`lib/banks.ts` now holds what the store's payout account used (moved out of
`routes/merchant/settings.ts`): the cached Paystack bank list, the account number rules, and the
account-name lookup (live key when the server has one).

Changing the bank always needs a **fresh code from their inbox** (`POST /bank/code`, template
`partner_bank_code`), even when signed in, so a stolen session can't redirect someone's money.
`PUT /stores/:id/bank` checks it, looks the name up, and saves it on this store, or with
`everyStore` on every membership in the **same currency**. It clears the store's Paystack transfer
recipient (`recipientTest/Live`, made again at the next payout in A5), writes an audit entry per
store with the new actor type `AFFILIATE` (migration `affiliate_actor`), and emails the partner
(`partner_bank_changed`). Pending people can't add a bank yet.

### Pointers to the portal

- The approval email (`affiliate_approved`) has an **Open my partner account** button.
- The join page's success screen links to `/partners?store=<slug>`.
- The dashboard's Affiliates page shows a **partner sign-in** link under the join page
  (`GET /v1/merchant/affiliates/links` answers `portal`).

### In the browser

`frontend/components/partners/partner-views.tsx`, pages `app/(CHECKOUT)/partners/page.tsx` and
`partners/[id]/page.tsx`:

- **/partners**: sign in, then totals (ready, on hold, paid: live stores only once any is live) and
  one row per store.
- **/partners/&lt;id&gt;**: tabs **Overview** (stats, links with Copy, WhatsApp share and a QR code
  from the `qrcode` package, a link builder that adds `?ref=` to any page on the store's websites,
  the recruit link, coupons, "How you earn"), **Sales**, **Team** (nested only), **Payouts** and
  **Bank details** (bank list, account check, emailed code, "use for every store in NGN").

## 10. Payouts (A5)

PennyVault **never holds the money**. The store pays its partners, either from its own Paystack
balance through PennyVault (one click) or from its own bank app.

### The flow (`services/affiliate-payouts.ts`)

1. **A draft.** The `payouts.daily` job (06:00 Lagos) runs `runPayoutDay`: for every store whose
   payout day is today (Fridays, or the last working day of the month), in test and (if approved)
   live, `prepareDraft` takes every `AVAILABLE` commission not in a payout yet, of people who are
   **active or paused** (removed people are left out), adds them up per person with the refund cuts
   (negative rows) included, and keeps those owed **at least the minimum payout** who have **bank
   details**. One `AffiliatePayout` per store, mode and currency, one `AffiliatePayoutItem` per
   person (with a copy of their bank details and a Paystack-safe reference `pvaf_...`). Their
   commissions move to `IN_PAYOUT`, so nothing changes under the store while it checks the list.
   The store gets an email (`merchant_affiliate_payout_ready`). The dashboard's **Prepare payout
   now** button does the same at any time.
   - If a draft is already open, new money is **added to it** (a person's line grows), never a second
     draft. A Postgres advisory lock (`pg_advisory_xact_lock`) stops the job and the button from
     making two at once.
2. **The store checks it.** It can take a person out (`REMOVED`: their commissions go back to
   `AVAILABLE` for the next payout, and preparing again does not put them back into this batch), or
   cancel the whole draft.
3. **It pays**, one of two ways:
   - **Pay with Paystack**: needs the store's own secret key (below). We ask Paystack for the
     balance first and refuse (`balance_too_low`) if it is less than the total. The payout becomes
     `PROCESSING` and the `payouts.send` job sends one transfer per line: it makes the person's
     **transfer recipient** once (`recipientTest` / `recipientLive` on `Affiliate`, cleared when
     they change bank or the store changes key), then `POST /transfer` with the line's reference.
   - **Mark as paid**: after paying from the bank app (download the CSV: name, email, bank, account
     number, account name, amount, reference). Every line is paid at once.
4. **Results.** Paystack tells the *store's* server how a transfer ended, not ours, so the
   `payouts.check` job (every 10 minutes) asks `GET /transfer/verify/<reference>` for each line
   still `SENDING`:
   - `success` → line `PAID`, commissions `PAID`, email `affiliate_paid`, webhook `payout.paid`;
   - `failed` / `reversed` / `abandoned`... → line `FAILED`, commissions back to `AVAILABLE` (so the
     money goes into the next payout), email `affiliate_payout_failed` (check your bank details),
     webhook `payout.failed`;
   - `otp`: the store left "confirm transfers with OTP" on; the line fails with a message saying how
     to turn it off;
   - Paystack can't be reached: the line stays `SENDING` and is checked again. Paystack has never
     heard of it after 30 minutes: it never left, so it fails and can be paid next time.

   When no line is left sending, the payout closes as `PAID`, `PARTLY_PAID` or `FAILED` (its total
   becomes what was really paid) and the store gets `merchant_affiliate_payout_done`.

Every step is safe to run twice: lines are claimed with `updateMany ... where status = <old>`
before anything is sent, and emails and webhooks have fixed dedupe keys.

**Refunds after payment** need nothing new: A3 already adds a negative `AVAILABLE` row for money
already paid (or in a payout), and the next draft adds it to the person's total, so it comes off
their next payout. A person whose total is below the minimum (or negative) waits.

### The store's Paystack key (`lib/store-paystack.ts`)

Settings → Integration → **Paystack for partner payouts**, one row per mode. The key must start
with `sk_test_` / `sk_live_` for that mode; we call `GET /balance` with it (a wrong key answers
`paystack_key_invalid`), then keep it in `MerchantPaystackLink` **encrypted** (`lib/crypto`,
AES-256-GCM) with only its last 4 shown again. Only the **owner** can connect or disconnect it
(permission `bank`); paying needs `finance`. Disconnecting is refused while a payout is sending.

This client is separate from `lib/paystack.ts` on purpose: that one always uses PennyVault's own
keys; this one only ever uses the key it is given. With `PAYSTACK_MOCK=true` it moves no money: a
key containing `invalid` is refused, one containing `empty` has a zero balance, and a transfer to an
account number ending in **9999** fails.

### API and webhooks

Dashboard (`/v1/merchant`, in the dashboard's mode): `GET /affiliates/payouts` (batches and what
is owed now), `POST /affiliates/payouts` (prepare now), `GET /affiliates/payouts/:id`,
`GET .../:id/csv`, `DELETE .../:id/items/:itemId`, `POST .../:id/pay|mark-paid|cancel`;
`GET|PUT|DELETE /payout-paystack`. The full table is in chapter 20.

`payout.paid` / `payout.failed` (one per person, in the payout's mode):

```json
{ "id": "<line id>", "object": "payout", "batchId": "...", "status": "PAID", "method": "PAYSTACK",
  "amountKobo": "400000", "currency": "NGN", "reference": "pvaf_...", "failureReason": null,
  "paidAt": "...", "affiliate": { "id": "...", "code": "tunde", "name": "...", "email": "..." } }
```

A new `PayoutStatus` value `FAILED` (every line failed) came with migration
`20261217120000_payout_failed` (additive).

### In the dashboard

`frontend/components/dashboard/affiliate-payouts.tsx`: the Affiliates page's **Payouts** tab (what
is ready to pay and who has no bank details, **Prepare payout now**, the list of payouts, and one
payout with its lines, the Paystack balance, Take out, Mark as paid, Pay with Paystack, CSV,
Cancel; it reloads itself while transfers are sending) and the Paystack card in Settings →
Integration. Partners see each payout in their portal's **Payouts** tab (section 9).

## 11. What staff see (A7)

Staff never change a store's program: that is the store's own business. The console only reads it,
so support can answer "why wasn't my partner paid?" without asking for screenshots.

### One store (`services/affiliates-admin.ts`)

`GET /v1/admin/merchants/:id/affiliates` (any staff role) returns, for one store:

- `enabled` and `setUp`: is Affiliates on, and has the store finished setting it up.
- `program`: its name, direct or nested and how many levels earn, the commission in words (the same
  `commissionText` / `uplineText` the join page uses), approval, payout schedule, hold days, link
  days and whether it is paused. `null` before the store saves a program.
- `people`: how many partners are active, waiting, paused, removed and declined.
- `test` and `live`, each with:
  - clicks, in total and in the last 30 days;
  - approved sales (count and amount, refunds taken off), in total and in the last 30 days, and how
    many browser sales wait for review;
  - commission on hold, ready to pay, in a payout and paid (by commission status, so a part-paid
    payout counts only the lines that were paid);
  - payouts paid and when the last one was;
  - whether the store connected its own Paystack key for that mode (last 4 only).
- `subscription`: the store's row from the pricing table (section 12), or `null`.

The subscription row is the same one the Settings table shows: `adminSubscriptions` and
`adminStoreSubscription` in `services/billing.ts` share one mapper (`staffRow`).

### On screen

The store's page in the console (`/admin/merchants/<id>`) has an **Affiliates** card
(`StoreAffiliates` in `frontend/components/admin/admin-platform.tsx`). It shows the program in
words, the people, the subscription with a link to all subscriptions, and a Test / Live table of the
numbers above. The card is hidden for a store that never turned Affiliates on. The Installments
**Installment rules** and **Plans and payments** cards are likewise shown only to stores that use
Installments (or already have plans), so an Affiliates-only store's page isn't framed around plans.

The pricing switch and every store's subscription are in **Settings → Affiliates pricing**
(section 12).

### Public pages

- `/docs#affiliates-docs`:
  - the three steps (program, links, reporting sales);
  - the server API with a `curl` sample (sale and refund);
  - the thank-you page call `PennyVault.track("sale")`, with `amount` in naira, not kobo;
  - the eight webhook events;
  - a checklist before inviting partners.
- `/affiliates`, `/pricing` and the chat widget describe only what is built:
  - links, short links and coupons;
  - partners recruiting their own team;
  - payouts from the store's own Paystack or by bank with a CSV;
  - free today, with a trial and an email before any monthly price.

  Nothing says Affiliates needs Installments.

## 12. What stores pay: free or a subscription (A6)

This is **PennyVault's own revenue**, so it never touches a store's subaccount or its Paystack
key: every charge goes to PennyVault's main Paystack account, in the store's currency. Production
bills in live mode; everywhere else it bills in test mode (`billingMode()`).

### The switch (`services/platform-settings.ts`)

One `PlatformSetting` row, `affiliates.pricing`:

```json
{ "mode": "SUBSCRIPTION", "prices": { "NGN": 500000 }, "trialDays": 14, "graceDays": 7 }
```

Prices are monthly, in minor units (kobo). A currency left out is free. With no row, Affiliates is
free (`FREE_PRICING`). Staff can only price a currency that PennyVault's Paystack account for that
mode takes (`availableCurrencies`), or the charge could never happen.

### Who is billed, and when (`services/billing.ts`, rules in `services/billing-rules.ts`)

A store is billed when it uses Affiliates **for real money**: Affiliates turned on and set up, live
enabled, not suspended, and its currency has a price. A sandbox-only store is never billed, and
test mode is always free.

| Status | Meaning | What the daily job (`billing.daily`, 08:00) does |
|---|---|---|
| `TRIALING` | free until `trialEndsAt` | 3 days before the end, reminds a store with no card. On the day: card saved → charges the first month; no card → `PAST_DUE` from that day |
| `ACTIVE` | paid up to `currentPeriodEnd` | on that day, charges the saved card for the next month |
| `PAST_DUE` | a charge failed, or the trial ended with no card | tries the card again once a day while in grace; once `graceDays` have passed since `pastDueSince`, tells the store (once) that its sales are paused and stops trying |
| `CANCELLED` | not billed: the store's currency has no price | nothing; a price later starts a fresh trial |

- **Turning it on never charges anyone at once.** When staff switch from Free to Subscription
  (`pricingTurnedOn`), every subscription not inside a month already paid for starts a fresh trial
  (a saved card is kept), and every store that should be billed gets one. A store that starts
  using Affiliates later gets its trial from the daily job, or as soon as it opens Settings →
  Billing.
- **A price change** applies from each store's next payment.
- **A re-run never charges twice in a day**: the job skips a store that already had an automatic
  charge today, and a charge Paystack hasn't answered yet (`PENDING`) is checked with verify before
  anything new is tried.
- **Paused** means: `recordSale` refuses **live** sales with `402 subscription_unpaid` (API, browser
  and manual). Clicks are still counted and test mode keeps working. Paying lifts it at once.
  Switching back to Free lifts it too.

### Cards and payments

`SubscriptionInvoice` rows record every attempt (references start `pvsub_`):

- `kind: PERIOD`: a month. `auto: true` when the job charged the saved card
  (`charge_authorization` with no subaccount), `false` when the store paid on Paystack's page.
- `kind: CARD`: a ₦50 card check (`CARD_CHECK_KOBO`, as in the buyer portal) to save or change a
  card during a trial or a paid month. It is refunded straight away (`refundedAt`).

The rule from `payments.ts` holds: a payment counts only when Paystack's **verify** says so, and
the amount, currency and "no subaccount" must match the invoice. The Paystack webhook
(`charge.success` / `charge.failed` with a `pvsub_` reference, in `paystack-events.ts`) and the
store coming back from Paystack's page (`POST /billing/confirm`) both call `checkInvoice`, which is
safe to run many times. A paid month sets `ACTIVE`, moves `currentPeriodEnd`, clears
`pastDueSince` and saves the card (encrypted, like buyers' cards). A failed automatic charge makes
the store `PAST_DUE`. A failed payment on the page changes nothing.

Emails to the store (`templates.ts`): `merchant_billing_trial_started`,
`merchant_billing_trial_ending`, `merchant_billing_receipt`, `merchant_billing_failed`,
`merchant_billing_paused`. Each one has a `dedupeKey`, so a re-run never sends it twice.

Migration `20261218090000_billing_invoice_kind` (additive) adds `InvoiceKind` and the invoice's
`kind`, `auto` and `refundedAt`. The `Subscription` and `SubscriptionInvoice` tables were already
there from A1.

### API

Store (`/v1/merchant`, not tied to the dashboard's mode): `GET /billing`,
`POST /billing/checkout {what: "pay" | "card"}` (owner, admin, finance) → Paystack's page,
`POST /billing/confirm {reference}`, `DELETE /billing/card`.

Staff (`/v1/admin`): `GET /billing?status=` (the pricing, counts and every store's subscription),
`PUT /billing/pricing` (finance), and `POST /billing/subscriptions/:id/free-days {days}`. Free days
make a trial run longer or a paid month end later; a past-due store gets a fresh trial of that many
days, and its sales are credited again at once. The full table is in chapter 20.

### On screen

- Dashboard → Settings → **Billing** (`frontend/components/dashboard/billing.tsx`), shown to stores
  using Affiliates: the price, trial, paid or past-due state, Add a card / Change card / Pay now
  (on Paystack's page), the saved card, and past payments. While a payment is due, the Affiliates
  page shows a banner.
- Staff console → Settings → **Affiliates pricing** (`frontend/components/admin/admin-platform.tsx`):
  Free or Subscription, a price per currency, trial and grace days, and the table of stores'
  subscriptions with a filter and **Free days**.

## 13. Check it

```bash
cd backend
npx vitest run --project unit test/unit/affiliate-math.test.ts
npx vitest run --project integration test/integration/affiliates.test.ts
```

Both pass. The integration test signs up an **Affiliates-only** store and checks: the old payload
still saves with defaults; a nested program saves its rates; fixed and direct programs drop what
doesn't apply; missing rates, more than 50% in total, and a landing page outside the store's
websites are refused; per-installment commission needs Installments.

For A2 it also checks: the join page shows the program in words and the recruiter; a wrong code is
refused, the application is saved as pending and both sides are emailed, and asking again is
stopped before a code is sent; a chosen code is kept once and taken or reserved codes are refused;
approving sends the welcome email and the recruit link places a new person under the recruiter;
moves into one's own team are refused; an own rate is saved, refused over 50% and cleared; an
invite skips approval once and is then used up; lists, counts and the tree; a paused program takes
no new applications.

The tests clear the rate-limit keys between joins, because every test shares one IP.

For A3:

```bash
npx vitest run --project integration test/integration/affiliate-sales.test.ts
```

It runs an Affiliates-only nested store (5%, 2%, 1%) with Ada → Bola → Chi and checks: the
script's config says tracking on and installments off; clicks are counted once per visitor a day
and unknown codes are ignored; short links redirect with `ref` and `pv_click`, skip link previews,
and send unknown codes to the plain landing page; everyone active has a coupon; a server sale on a
click pays all three levels and records a `referral.created` delivery; duplicates, uncredited
sales and the wrong currency are refused; a coupon beats a link; the `pv_ref` cookie is accepted
as it is; a sale to the partner's own email waits for review; a part refund cuts every level and
the rest cancels them; the server API lists sales and people with paging; a browser sale waits,
approval starts its commissions and rejection cancels them; a typed-in old sale is payable at once
and the hourly job releases held ones; the overview numbers, coupons (add, taken, remove), and a
paused program credits nothing.

By hand: open `http://localhost:3000/join/<your-slug>`, join (the code is shown on the page in
development), then approve the person on **Affiliates** in the dashboard. For tracking, add a
local test page's address (e.g. `http://localhost:5500`) to your websites, put the script tag on
it, open it with `?ref=<code>` and check `PennyVault.referral()` in the console; then call
`PennyVault.track('sale', { orderRef: 'T1', amount: 15000 })` and approve the sale on
**Affiliates → Sales**. A short link: `http://localhost:3000/r/<your-slug>/<code>`.

For A4:

```bash
npx vitest run --project integration test/integration/partner-portal.test.ts
```

Ada promotes a nested store (with Bola as her recruit) and a direct one with one email. It checks:
unknown emails get the same answer and no code; a wrong code is refused and the right one signs in;
nothing works without a session; `/me` lists both stores with money on hold and `?store=` filters;
the nested store's page has links, the coupon, Bola in the team with what she earned, and Bola's
sale without its order number; Bola sees her own sale with the order number and gets `404` on
Ada's store; a direct program has no team or recruit link; banks and the name lookup; saving a bank
needs a fresh code, updates both stores, writes two audit entries and one email, and the page shows
only the last 4 digits; nobody can change another person's bank; signing out ends the session.

By hand: open `http://localhost:3000/partners`, sign in with a partner's email (the code is shown
on the page in development while the store is in test), open the store, try the tabs, and save a
bank account (with `PAYSTACK_MOCK=true` any 10-digit number resolves).

For A5:

```bash
npx vitest run --project integration test/integration/affiliate-payouts.test.ts
```

A direct program with no hold days and a ₦300 minimum: Ada (bank), Bola (account ending 9999, so
the mock transfer fails), Chi (no bank) and Dan (below the minimum). It checks: what is owed and
who has no bank; the draft takes only Ada and Bola and locks their commissions; a second prepare
explains why there is nothing to add; the payout-day job adds new money to the open draft; the CSV;
paying is refused without a key, with a key for the wrong mode, a key Paystack refuses and a
balance that is too low; the key is stored encrypted and shown as its last 4; paying sends Ada's
transfer and fails Bola's (back to available), the payout is `PARTLY_PAID`, both partners and the
store are emailed and Ada's portal shows the payout; a sent payout can't be cancelled; the next
draft takes Bola again, a removed line goes back to available and is not added again; mark as paid;
a refund after payment comes off the next payout; cancelling a draft; disconnecting the key.

To try it by hand: in the dashboard (test mode) connect any `sk_test_...` key in Settings →
Integration, sell something through a partner who has bank details, end the hold (or set the hold
days to 0), then Affiliates → Payouts → Prepare payout now → Pay with Paystack.

For A6:

```bash
npx vitest run --project unit test/unit/billing-rules.test.ts
npx vitest run --project integration test/integration/billing.test.ts
```

The unit test covers every step of `billingStep`, `pausesOn`, `salesPaused` and `priceFor` (100%
coverage is enforced). The integration test runs a live store with one partner. It checks:
- Affiliates is free by default and the job does nothing.
- Staff need a price to turn Subscription on, and support staff can't.
- Turning it on starts a 14-day trial and sends an email, with no charge.
- The reminder goes out 3 days before the end, once.
- Adding a card is a ₦50 check that is refunded, and the card is stored encrypted.
- The card is charged once when the trial ends, with a receipt.
- A declined monthly charge makes the store past due, and live sales still count during grace.
- After grace, a live sale gets `402` while test sales, emails and the retry rules work as above.
- A failed payment on the page changes nothing, and paying restores live sales.
- Staff can give free days.
- A currency with no price isn't billed, and pricing it again starts a fresh trial.
- Switching back to Free lifts the pause.

The job's totals count every store in the shared test database, so the test checks its own store's
invoices.

By hand:
1. In the staff console, go to **Settings → Affiliates pricing → Change**. Choose Subscription and
   enter an NGN price.
2. In the dashboard, open **Settings → Billing** on a store that has live enabled.
3. Click **Add a card**. The mock pay page stands in for Paystack.
4. To see a store past due, set its subscription's `status` to `PAST_DUE` and `pastDueSince` to a
   date more than the grace days ago. Then check the Affiliates page banner and **Pay now**.

For A7, the last test in `billing.test.ts` reads the store's page in the console:
- The program comes back in words.
- The one partner is active.
- The live sales match the database, with no Paystack key.
- The subscription is still on record as past due, but nothing is held back on Free.
- An unknown store answers `404`.

By hand:
1. In the console, open **Merchants**, pick a store that uses Affiliates, and check the
   **Affiliates** card against the store's own dashboard (Affiliates → Overview, Sales and
   Payouts).
2. Open `/docs#affiliates-docs` and `/affiliates` and check the event names against
   `emitReferral` / `emitAffiliateEvent` in `services/referrals.ts` and `payout.paid` /
   `payout.failed` in `services/affiliate-payouts.ts`.

## 14. The extras (E1–E10)

After A7, the good-to-have list is built one item at a time (`plans/03-affiliates-extras-plan.md`).
Each part below says what was added and how to check it.

### E1. Importing partners from a CSV

A store that already works with partners brings them in from a spreadsheet instead of inviting
them one by one.

- **The rules** (`services/affiliate-import-rules.ts`, pure, 100% unit-tested):
  - `parseCsv` reads quotes, `""` inside quotes, line breaks inside quotes, CRLF, a BOM, and
    semicolon or tab files (Excel saves those in many countries).
  - `mapHeader` matches column names loosely ("Full Name", "E-mail Address", "Referred by",
    "Commission %"...). Only `name` and `email` are required.
  - `checkImport` checks each row on its own (name, email, phone, note, code, rate), then the same
    email or code twice in the file, codes already taken, and uplines. An upline is an email or code
    of someone already in the program (active or paused) or of another row; a loop or a row under
    a row with a problem can't be imported. Uplines count only in nested programs; a direct program
    ignores them with a warning.
  - An own rate is a percentage for percent programs (it must leave room for the upline levels
    under the 50% cap) or an amount for fixed programs.
  - `order` lists the rows that can be imported, uplines first. Rows without a code get one made
    from the name (`pickCode`), never one already used or reserved.
  - At most 2,000 rows per file. A person already in the program is **skipped**, never changed.
- **The service** (`services/affiliate-import.ts`): `importAffiliates(m, csv, {commit, welcome})`
  checks the file against the program and the people already in it. Without `commit` it only
  returns the preview. With `commit` it creates the rows in one transaction in `order` (each with
  `placeUnder` its upline, so `ancestorIds` and `depth` are right), as `ACTIVE`, then gives each
  their default coupon, sends `affiliate.approved`, and if asked emails the usual welcome. If
  someone with one of these emails joins between the check and the import, the whole import is
  refused with `409 changed` and nothing is half-made.
- **The route**: `POST /v1/merchant/affiliates/import {csv, commit, welcome}` (settings
  permission, 30 an hour). `app.ts` gives this one path a 2 MB body limit, ahead of the usual
  100 KB, because a file of 2,000 partners is bigger than any other request. Audited as
  `merchant.affiliates.import` with the counts.
- **On screen**: Affiliates → **Import** (`frontend/components/dashboard/affiliate-import.tsx`).
  Choose a file, see every row (problems first), tick or untick the welcome email, then
  **Import N people**. A sample file can be downloaded from the dialog.

Check it:

```bash
npx vitest run --project unit test/unit/affiliate-import-rules.test.ts
npx vitest run --project integration test/integration/affiliate-import.test.ts
```

The integration test runs a nested store with one partner, Ada, and checks:
- A file it can't read is refused.
- The preview creates nobody.
- A file over 100 KB is still read.
- The import puts Bola under Ada and Chi under Bola, with codes, own rates, coupons, three welcome
  emails and the audit entry.
- The same file again imports nobody.
- Someone can be placed under a partner who is already in the program.

### E2. Withholding tax on payouts

Some stores must keep back withholding tax from what they pay partners and pay it to the tax
office themselves. PennyVault only does the sums and keeps the records; the money still goes from
the store's own Paystack or bank.

- **The setting**: `AffiliateProgram.taxBps`, **0 = off** (the default). A store sets 0.5% to 25%
  (50 to 2,500) in Settings → Products → Affiliate program → "Keep back withholding tax from
  payouts". `PUT /affiliates/program` only changes it when `taxBps` is sent, so the onboarding
  wizard (which doesn't send it) never turns it off. Changing the rate re-works every line of an
  open draft (`retaxDrafts`); payouts already sent keep the rate they were paid at.
- **The sums** (`services/affiliate-math.ts`, 100% unit-tested): `withholding(gross, bps)` keeps
  back the rate rounded **down** to the kobo and returns what is sent. Nothing is kept back from a
  zero or negative amount. `lagosYear(year)` gives the year's start and end in Lagos time.
- **Each payout line** (migration `20261219090000_affiliate_withholding_tax`) keeps `grossKobo`
  (what was earned), `taxBps`, `taxKobo` and `amountKobo` (what is sent: gross minus tax). The
  payout keeps `totalKobo` (sent) and `taxKobo`. Lines made before E2 got `grossKobo =
  amountKobo`. Everything that moves money uses `amountKobo`: the Paystack transfer, the bank
  CSV's Amount column and the balance check. The CSV adds Earned and Tax kept back columns only
  when some tax was kept.
- **Who is told**: the "you were paid" email says what was earned and what was kept back; the
  `payout.paid` / `payout.failed` webhooks carry `grossKobo` and `taxKobo` next to `amountKobo`;
  the staff console shows the rate on the store's Affiliates card.
- **Yearly statement**: `taxStatement` / `taxStatementCsv` add up the PAID lines per partner for a
  Lagos-time year (`GET /affiliates/tax-statement?year=`, CSV at `/tax-statement/csv`). On screen:
  the **Yearly statement** card under Affiliates → Payouts. Partners get theirs in the portal
  (`GET /v1/partners/stores/:id/statement?year=`), under Payouts, payout by payout, with a print
  button; the portal's "How you earn" card names the rate.

Check it:

```bash
npx vitest run --project unit test/unit/affiliate-math.test.ts
npx vitest run --project integration test/integration/affiliate-tax.test.ts
```

The integration test has one partner, Ada, at 5% commission, and checks:
- Tax is off by default; only 0.5% to 25% is taken; a save without the field keeps the rate.
- At 5%, her ₦500 line keeps back ₦25 and sends ₦475.
- Moving to 10% re-works the open draft (₦50 kept, ₦450 sent).
- The bank CSV sends ₦450 and lists earned and tax.
- Marking it paid emails her the amounts.
- With tax turned off, the next payout is paid in full and the CSV has no tax columns.
- The yearly statement (JSON and CSV) and her portal statement both add up to ₦1,000 earned, ₦50
  kept back and ₦950 paid; another store's statement is not hers to see.
