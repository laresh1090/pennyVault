# 20. API reference

Every endpoint the backend has today. Base URL locally: `http://localhost:4000` (or
`http://localhost:3000/api` through the frontend).

**Conventions**
- Money is a **string of minor units**: `"125000000"` = ₦1,250,000.
- Writes need `Content-Type: application/json` on `/v1/auth` and `/v1/merchant` (else `415 json_required`),
  DELETE included. The server API (`/v1/sessions`, `/v1/plans`) uses a Bearer secret key instead and
  doesn't need it.
- Errors: `{ "error": { "code", "message", "details"? } }`. Validation errors:
  `400 invalid_input` with `details` = `{ field: [messages] }`.
- Rate limits answer `429 rate_limited` (or `otp_wait` for code resends).
- 🔒 = needs the merchant login cookie `pv_m`. Role in brackets.
- Mode: merchant routes read `X-PV-Mode: live` or `?mode=live` (default test).

---

## Health

| Method | Path | Answer |
|---|---|---|
| GET | `/health` | `200 {ok:true, database:true, redis:true, time}` or `503` |
| GET | `/health/worker` | `200 {ok, lastSeen, host}` or `{ok:true, worker:"inline"}` without Redis; `503` when no heartbeat for 2 minutes (chapter 25) |

## Auth (`/v1/auth`)

| Method | Path | Body | Answer | Errors |
|---|---|---|---|---|
| POST | `/signup` | businessName, name, email, password, phone?, industry, country, currency?, products[] | `201 {user, merchant}` + cookie | `409 email_taken`, `403` sign-ups paused, `429` (5/h/IP) |
| POST | `/verify-email` | token | `{ok}` | `400 invalid_token` |
| POST | `/resend-verification` 🔒 | none | `{ok, alreadyVerified?}` | `429` (3/h) |
| POST | `/login` | email, password, totp? | `{user, merchant}` + cookie | `401` incorrect, `401 totp_required`, `429` |
| POST | `/logout` | none | `{ok}` | |
| GET | `/me` 🔒 | | `{user, merchant, mode, checklist}` | `401` |
| POST | `/forgot-password` | email | `{ok, message}` (always the same) | `429` (5/h/IP) |
| POST | `/reset-password` | token, password | `{ok}` | `400 invalid_token` |
| POST | `/2fa/setup` 🔒 | none | `{otpauthUrl, secret}` | |
| POST | `/2fa/enable` 🔒 | code | `{ok}` | `400 setup_expired`, `400 invalid_code` |
| POST | `/2fa/disable` 🔒 | password, code | `{ok}` | `400 not_enabled`, `401` |
| POST | `/invite/accept` | token, name, password | `{user, merchant}` + cookie | `400 invalid_token` |

## Merchant settings (`/v1/merchant`) 🔒

| Method | Path | Role | Body | Answer |
|---|---|---|---|---|
| GET | `/profile` | read | | `publicMerchant` |
| PUT | `/profile` | settings | businessName?, industry?, phone?, rcNumber?, logoUrl?, supportEmail? | `publicMerchant` |
| GET | `/currencies` | read | | `{current, installments, live, currentSupported}` (chapter 25) |
| PUT | `/currency` | settings | currency | `publicMerchant`; `400 currency_not_supported`, `409 live_enabled`, `409 plans_running` |
| GET | `/banks` | read | | `[{name, code}]` in the country of the store's currency |
| POST | `/bank/resolve` | bank (owner) | bankCode, accountNumber (10 digits for NGN/USD, else 6-20 letters or digits) | `{accountName, accountNumber}`, or `{accountName: null, typeName: true}` where Paystack can't look names up; `400 account_not_found` |
| POST | `/bank` | bank (owner) | bankCode, accountNumber, bankName?, accountName? (needed when `typeName`) | `publicMerchant` (creates/updates Paystack subaccount); `400 currency_not_supported` |
| GET | `/keys` | read | | `[{mode, publicKey, secretKeyHint, createdAt}]` |
| POST | `/keys/roll` | developer | mode: test\|live | `{mode, publicKey, secretKey}` (secret shown once) |
| GET | `/domains` | read | | `{domains}` |
| PUT | `/domains` | developer | domains[] (max 10) | `{domains, localOnly, merchant}`; `400 invalid_domains` |
| POST | `/review/submit` | settings | | `{merchant, checklist}`; `400 not_ready` (`details.missing`), `409 wrong_status` (chapter 18) |
| POST | `/products/:key/enable` | settings | | `{merchant}` |
| GET | `/rules` | read | | PlanRules row |
| PUT | `/rules` | settings | any PlanRules field (chapter 08), incl. `defaultAction`, `collectionsEmail` (chapter 25) | `{settings, merchant}`; `400 product_not_enabled`; `400 invalid_input` (COLLECTIONS without `collectionsEmail`) |
| GET | `/affiliates/program` | read | | program or `null` |
| PUT | `/affiliates/program` | settings | programName, commissionType, commissionBps, commissionKobo, approval, payoutSchedule, holdDays, cookieDays; optional structure (DIRECT/NESTED), levels, levelBps, levelKobo, attribution, minPayoutKobo, taxBps (0 or 50–2500; left out = unchanged; changing it re-taxes open drafts), terms, landingUrl, paused (chapter 26) | `{settings, merchant}` |
| GET | `/harjota/setup` | read | | `{workspace, outlets}` |
| PUT | `/harjota/setup` | settings | outlets[], costCategories[], weekStartsOn, reportEmail | `{settings, merchant}` |

## Affiliates (`/v1/merchant/affiliates`) 🔒 (chapter 26)

| Method | Path | Role | Body / query | Answer |
|---|---|---|---|---|
| GET | `/affiliates` | read | status?, q?, page | `{affiliates, total, page, pageSize, counts}` |
| GET | `/affiliates/links` | read | | `{join, portal}` (portal = the partner sign-in page, `/partners?store=<slug>`) |
| GET | `/affiliates/tree` | read | parent? | `{people}` |
| POST | `/affiliates/invite` | settings | email, name? | `201 {sentTo, expiresInDays}`; `409 already_joined`; `400 no_program` |
| POST | `/affiliates/import` | settings | csv (≤1.5 MB), commit (false = preview), welcome | `{counts{ok, skip, error}, rows: [{line, name, email, code, phone, upline, commissionBps, commissionKobo, status, problems, warnings}], imported}` (201 on commit); `400 invalid_file`, `400 nothing_to_import`, `400 no_program`, `409 changed`; 30/hour (chapter 26 section 14) |
| GET | `/affiliates/:id` | read | | `{affiliate, stats, actions, upline, recruits, team, links}` |
| PATCH | `/affiliates/:id` | settings | commissionBps?, commissionKobo?, note? (null = program rate) | `{affiliate}`; `400 validation_error` (over 50% in total) |
| POST | `/affiliates/:id/move` | settings | parentId (null = top) | `{affiliate}`; `400 invalid_upline` |
| POST | `/affiliates/:id/approve\|reject\|pause\|resume\|remove` | settings | | `{affiliate}`; `400 invalid_status` |
| POST | `/affiliates/:id/coupons` | settings | code, discount? | `201 {coupon}`; `409 coupon_taken`; `400 too_many_coupons` |
| DELETE | `/affiliates/:id/coupons/:couponId` | settings | | `{ok}` |
| GET | `/affiliates/overview` | read | | `{affiliates, clicks, sales, waitingReview, commission, nextPayout, top}` |
| GET | `/affiliates/sales` | read | status?, affiliate?, q?, page | `{sales, total, page, pageSize, counts}` |
| POST | `/affiliates/sales` | finance | affiliateId, orderRef, amountKobo, customerEmail?, occurredAt?, note? | `201 {sale}`; `409 duplicate_order`; `409 program_paused` |
| POST | `/affiliates/sales/:id/approve\|reject` | finance | | `{sale}`; `400 invalid_status`; `409 changed` |
| POST | `/affiliates/sales/:id/refund` | finance | amountKobo? (none = the rest) | `{sale}`; `400 refund_too_large`; `409 invalid_status` |
| GET | `/affiliates/payouts` | read | page | `{payouts: [{id, status, method, currency, totalKobo, periodEnd, paidAt, counts}], total, page, pageSize, owed{ready, readyKobo, noBank, noBankKobo, schedule}}` |
| POST | `/affiliates/payouts` | finance | | `201 {id, ids, noBank}` (a draft made or added to); `400 nothing_to_pay`; 20/hour |
| GET | `/affiliates/payouts/:id` | read | | `{payout{…, totalKobo (sent), taxKobo}, items: [{id, status, grossKobo, taxBps, taxKobo, amountKobo (sent), reference, bankName, accountNumber, accountName, failureReason, paidAt, affiliate}], paystack{connected, balanceKobo, error?} \| null}` (balance only on drafts) |
| GET | `/affiliates/payouts/:id/csv` | finance | | `text/csv` for the bank (name, email, bank, account, amount sent, reference, status; plus earned and tax kept back when tax was kept) |
| GET | `/affiliates/tax-statement?year=` | read | | `{year, currency, rows: [{affiliate{id, name, email, code, phone}, payouts, earnedKobo, taxKobo, paidKobo}], totals}`: paid lines in that Lagos-time year (E2, chapter 26 section 14) |
| GET | `/affiliates/tax-statement/csv?year=` | finance | | `text/csv`: name, email, phone, code, payouts, earned, tax kept back, paid, currency |
| DELETE | `/affiliates/payouts/:id/items/:itemId` | finance | | payout as GET; `409 invalid_status` (not a draft) |
| POST | `/affiliates/payouts/:id/pay` | finance | | payout as GET (now `PROCESSING`); `400 paystack_not_connected`, `400 balance_too_low`, `400 payout_empty`, `400 paystack_key_invalid`, `409 invalid_status` |
| POST | `/affiliates/payouts/:id/mark-paid\|cancel` | finance | | payout as GET; `400 payout_empty`, `409 invalid_status` |
| GET | `/payout-paystack` | read | | `{TEST: {last4, checkedAt} \| null, LIVE: …}` |
| PUT | `/payout-paystack` | bank (owner) | mode (test/live), secretKey | `{last4, checkedAt, balances}`; `400 invalid_input` (wrong mode's key), `400 paystack_key_invalid`; 10/hour |
| DELETE | `/payout-paystack?mode=` | bank (owner) | | as GET; `409 payout_in_progress` |
| GET | `/billing` | read | | `{pricing: {mode, priceKobo, currency, trialDays, graceDays}, waitingFor, subscription: {status, amountKobo, trialEndsAt, nextChargeOn, pastDueSince, pausesOn, salesPaused, card, canPayNow, canAddCard} \| null, cardCheckKobo, invoices}` (PennyVault's Affiliates subscription, section 12 of chapter 26) |
| POST | `/billing/checkout` | finance | what: `pay` \| `card` | `{url, reference}` (Paystack's page) | `409 not_billed`, `409 nothing_due`, `409 pay_instead`; 20/hour |
| POST | `/billing/confirm` | read | reference (`pvsub_...`) | `{status, kind, billing}` | `404`; 60/hour |
| DELETE | `/billing/card` | finance | | as GET `/billing` | |

`GET /affiliates/:id` also answers `links.short`, `coupons`, `sales` (latest 10) and `salesTotal`.

## Catalog (`/v1/merchant`) 🔒

| Method | Path | Role | Body / query | Answer |
|---|---|---|---|---|
| GET | `/catalog` | read | `?q=&status=active\|review\|archived\|all` | `{items, reviewCount}` |
| POST | `/catalog` | settings | name, sku?, priceKobo, imageUrl?, active?, planOptions? | `201 {item}`; `409 sku_taken` |
| PUT | `/catalog/:id` | settings | same, all optional | `{item}` |
| DELETE | `/catalog/:id` | settings | | `{deleted:true}` or `{archived:true, item}` |
| POST | `/catalog/:id/approve` | settings | | `{item}` |
| POST | `/catalog/:id/reject` | settings | | `{item}` |
| POST | `/catalog/:id/recheck` | settings | | `{item}`; `400 <reason>` |
| POST | `/catalog/import` | settings | url | `202 {progress}`; `400 not_allowed_domain`, `400 import_running` |
| GET | `/catalog/import` | read | | `{progress}` or `{progress:null}` |
| GET | `/agreement/preview` | read | | `{agreement}` (sample numbers) |

Catalog item shape:
```json
{ "id", "name", "sku", "priceKobo", "imageUrl", "active", "source": "manual|website", "pageUrl",
  "needsReview", "reviewReason": "new|price_drop|null", "pendingPriceKobo",
  "planOptions": { "tenures": [12], "markupBpsByTenure": { "12": 1500 }, "minFirstPaymentBps": 2000 },
  "variants": [{ "name", "sku", "priceKobo" }], "lastCheckedAt", "lastSeenAt", "createdAt", "updatedAt" }
```

## Dashboard data and plan actions (`/v1/merchant`) 🔒

Everything here is scoped to the signed-in store **and** the mode (chapter 14). Another store's
id answers `404`. Lists are 25 a page.

| Method | Path | Role | Query / body | Answer | Errors |
|---|---|---|---|---|---|
| GET | `/overview` | read | | `{collectedKobo, refundedKobo, paystackFeeKobo, pvFeeKobo, merchantNetKobo, payments, plans: {active, overdue, defaulted, completed, cancelled}, outstandingKobo, dueNext30Kobo, upcoming[6], needsReview, activity[8]}` | |
| GET | `/badges` | read | | `{activePlans, needsReview}` | |
| GET | `/plans` | read | `status` = all\|active\|overdue\|defaulted\|completed\|cancelled, `q`, `page` | `{plans, page, pageSize, total, counts}` | `400 invalid_input` |
| GET | `/plans/:id` | read | | `{plan, customer, card, installments, payments, refundableKobo, activity}` | `404` |
| POST | `/plans/:id/remind` | plans_write | | `{sentTo, sequence}` | `409 plan_closed`, `409 nothing_due`, `409 already_reminded` |
| POST | `/plans/:id/release` | plans_write | | `{releaseStatus: "RELEASED"}` | `409 plan_closed`, `409 already_released` |
| POST | `/plans/:id/notes` | plans_write | `notes` (max 2,000, empty clears) | `{notes}` | |
| POST | `/plans/:id/cancel` | plans_cancel | `refundKobo` (default "0"), `reason` (3-300) | `{status: "CANCELLED", refundedKobo, refunds}` | `409 busy`, `409 plan_closed`, `400 refund_too_large` (`details.refundableKobo`), `502 refund_failed` (`details.refundedKobo`) |
| GET | `/customers` | read | `q`, `page` | `{customers, page, pageSize, total}` (only customers with plans at this store) | |
| GET | `/customers/:id` | read | | the customer, their plans and payments **at this store** | `404` |
| GET | `/transactions` | read | `status` = paid\|refunded\|failed\|all (default paid), `from`, `to` (YYYY-MM-DD, `to` included), `page` | `{payments, page, pageSize, total, totals}` | `400 bad_range`, `400 invalid_input` |
| GET | `/transactions?format=csv` | read | same filters | `text/csv` file, BOM first, max 10,000 rows | same |

| POST | `/plans/:id/payments/offline` | finance | `sequence`, `method` = cash\|bank_transfer\|pos\|other, `paidOn` (YYYY-MM-DD), `reference?`, `note?` | `{reference, amountKobo, pvFeeKobo, sequence, planStatus, currency, amountText}` | `409 plan_closed`, `400 bad_sequence`, `409 already_paid`, `400 bad_date`, `409 charge_in_progress` |
| POST | `/plans/:id/payments/:txnId/void` | finance | `reason` (3+) | `{sequence, installmentStatus, planStatus}` | `404`, `409 not_voidable`, `409 fee_collected`, `409 too_old`, `409 plan_finished`, `409 plan_changed` |

Roles: `plans_write` = OWNER, ADMIN, SUPPORT. `plans_cancel` and `finance` = OWNER, ADMIN, FINANCE.

## Dashboard sandbox (`/v1/merchant/sandbox`) 🔒 test mode only

| Method | Path | Role | Body | Answer | Errors |
|---|---|---|---|---|---|
| POST | `/sandbox/checkout` | read | `{productId}` or `{name, priceKobo}` | `201 {sessionId, checkoutUrl, expiresAt}` (30 min) | `400 test_only`, `400 not_enabled`, `422 <reason>` (the widget's reason codes), 30/min/store |
| GET | `/sandbox/events` | read | | `{events}`: last 60 test events, emails included | |
| POST | `/sandbox/simulate` | plans_write | `{planId, action}`, action = `jump` \| `pay_next` \| `fail_next` \| `mark_overdue` | `{message, days?}` (chapter 15, section 9) | `400 test_only`, `404`, `409 plan_closed`, `409 nothing_due`, `400 mock_only` (fail_next), `409 no_autopay` / `409 not_charged` (pay_next), 30/min/store |

## Merchant webhooks (`/v1/merchant/webhooks`) 🔒 [developer]

Chapter 17, section 8. Scoped to the dashboard's mode.

| Method | Path | Body | Answer | Errors |
|---|---|---|---|---|
| GET | `/webhooks` | | `{endpoints, events, max}`; endpoint = `{id, url, description, events, active, createdAt, updatedAt, last{status, at}, failing}` | |
| POST | `/webhooks` | `{url, description?, events?}` (events empty or left out = all) | `201 {endpoint, secret}` (`whsec_...`, shown once) | `400 invalid_input` (`details.url`, unknown event), `409 too_many_endpoints` (5 per mode) |
| PATCH | `/webhooks/:id` | any of `{url, description, events, active}` | `{endpoint}`. Turning off fails its waiting deliveries | `400 invalid_input`, `404` |
| DELETE | `/webhooks/:id` | `{}` | `{ok: true}` (its log is deleted too) | `404` |
| GET | `/webhooks/:id/secret` | | `{secret}`, `no-store` | `404` |
| POST | `/webhooks/:id/roll-secret` | `{}` | `{secret}` (old one stops at once) | `404` |
| POST | `/webhooks/:id/test` | `{}` | `{delivery}` with payload: a `webhook.test` event sent now, no retries | `404`, 10/min/store |
| GET | `/webhooks/:id/deliveries?status=` | | `{deliveries}`, last 50; status `all` \| `pending` \| `delivered` \| `failed`; delivery = `{id, eventId, event, status, attempts, responseCode, error, durationMs, nextAttemptAt, deliveredAt, createdAt}` | `404` |
| GET | `/webhooks/deliveries/:id` | | `{delivery}` with `payload` | `404` |
| POST | `/webhooks/deliveries/:id/redeliver` | `{}` | `{delivery}` with payload, sent now | `404`, 10/min/store |

## Server API (`/v1/sessions`, `/v1/plans`): secret key

Chapter 17. `Authorization: Bearer sk_test_...` (or `sk_live_...`); the key sets the store and the
mode. No CORS. 300 requests a minute per key. Errors for every route: `401 invalid_key`,
`403 forbidden` (store suspended or rejected, or a live key before live mode).

| Method | Path | Body | Answer | Errors |
|---|---|---|---|---|
| POST | `/sessions` | `product` (id or SKU) **or** `item{name, priceKobo, imageUrl?}`; `merchantRef?`, `returnUrl?` (https or an app link), `expiresInMinutes?` (5-1440, default 60) | `201 {id, object: "checkout_session", status, mode, checkoutUrl, expiresAt, merchantRef, returnUrl, item, plans}` | `400 invalid_input`, `422 not_enabled`, `422 unknown_product`, `422 <reason>` (the widget's reasons, e.g. `price_below_minimum`, `no_plans`) |
| GET | `/sessions/:id` | | the session + `tenure`, `planId` (once paid); status `EXPIRED` when past `expiresAt` | `404` |
| GET | `/plans?merchantRef=&status=&limit=&startingAfter=` | | `{object: "list", data: [plan], hasMore}`, newest first, limit 1-100 (20) | `400 invalid_input` (bad status, or `startingAfter` not one of yours) |
| GET | `/plans/:id` | | plan (chapter 17, section 3) | `404` |
| POST | `/plans/:id/release` | none | the plan, `release.status: "RELEASED"`; audited as the API key | `404`, `409 already_released`, `409 plan_closed` |
| POST | `/plans/:id/offline-payments` | sequence, method, paidOn (YYYY-MM-DD), reference?, note? | `201 {reference, sequence, amountKobo, currency, planStatus, plan}` (chapter 25) | `403` (switch off for the store), `400 bad_sequence`, `409 already_paid`, `400 bad_date`, `409 plan_closed` |
| POST | `/plans/:id/offline-payments/:reference/void` | reason (3+) | the undo result + `plan` | `404`, `409 not_voidable`, `fee_collected`, `too_old`, `plan_finished`, `plan_changed` |
| POST | `/plans/:id/charges/stop`, `/charges/resume` | none | the plan | `409 plan_closed` |
| POST | `/plans/:id/collections` | note? | the plan | `409 not_defaulted`, `409 already_sent`, `400 no_partner` |
| POST | `/plans/:id/write-off` | reason (3+) | the plan | `409 not_defaulted`, `409 charge_in_progress`, `409 plan_changed` |

`POST /sessions` also takes `customer{firstName?, lastName?, email?, phone?}`: the checkout form starts
filled in (`session.prefill`).

Events sent to webhook endpoints: `plan.created`, `payment.succeeded`, `payment.failed`,
`payment.voided`, `payment.refunded`, `payment.refund_failed`, `plan.completed`, `plan.paid_off`,
`plan.defaulted`, `plan.cancelled`, `plan.sent_to_collections`, `plan.written_off`, and for
Affiliates `affiliate.applied`, `affiliate.approved`, `referral.created`, `referral.approved`,
`referral.rejected`, `referral.refunded`, `payout.paid`, `payout.failed` (+ `webhook.test`).

Affiliates (chapter 26, section 8): errors also `422 not_enabled` (Affiliates off or not set up).

| Method | Path | Body | Answer | Errors |
|---|---|---|---|---|
| POST | `/referrals` | orderRef, amountKobo, currency?, one of ref / clickId / coupon (ref may be the `pv_ref` cookie `code.clickId`), customerEmail?, occurredAt? | `201` referral `{id, object: "referral", mode, orderRef, source, status, amountKobo, refundedKobo, currency, customerEmail, couponCode, clickId, flag, occurredAt, affiliate, commissions, commissionKobo, createdAt}` | `400 invalid_input`, `400 currency_mismatch`, `409 duplicate_order`, `409 program_paused`, `422 no_affiliate`, `422 affiliate_not_active` |
| POST | `/referrals/:orderRef/refund` | amountKobo? | the referral | `404`, `400 refund_too_large`, `409 invalid_status` |
| GET | `/referrals?status=&affiliate=&limit=&startingAfter=` | | `{object: "list", data, hasMore}` | `400 invalid_input` |
| GET | `/referrals/:orderRef` | | the referral | `404` |
| GET | `/affiliates?status=&limit=&startingAfter=` | | `{object: "list", data: [{id, object: "affiliate", name, email, code, status, parentId, depth, coupons, links{referral, short}, approvedAt, createdAt}], hasMore}` | `400 invalid_input` |
Headers: `X-PennyVault-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<body>">`,
`X-PennyVault-Event`, `X-PennyVault-Event-Id`, `X-PennyVault-Delivery`. Any 2xx = delivered.

## Widget (`/v1/widget`): public key + allowed website

All need `?key=pk_...` and an `Origin` header that is an allowed website.
Errors: `401 invalid_key`, `403 origin_not_allowed`.

| Method | Path | Body | Answer |
|---|---|---|---|
| OPTIONS | any | | `204` (CORS preflight) |
| GET | `/config` | | `{store, mode, currency, available, reason, tenures, minPriceKobo, maxPriceKobo, discovery, checkoutOrigin, affiliates}` (`affiliates`: `{cookieDays, attribution}` or null). Works for Affiliates-only stores (`available: false`, `discovery: "off"`) |
| POST | `/click` | code, visitorId, pageUrl | `{ok:true, code, clickId, cookieDays}` or `{ok:false, reason: not_enabled \| unknown_code}`. 60/min per IP |
| POST | `/sale` | orderRef, amountKobo, currency?, email?, coupon?, ref?{code, clickId} | `201 {ok:true, status:"PENDING_REVIEW"}`; errors as `POST /v1/referrals`. 20/hour per IP |
| POST | `/resolve` | pageUrl, product?, hint?{name, priceKobo, sku, imageUrl}, merchantRef? | `{available:true, item, from, plans}` or `{available:false, reason, message}`. 120/min |
| POST | `/session/:id` | pageUrl | a server session for `data-session`: as resolve + `checkoutUrl`, or `{available:false, reason}` with `unknown_session` / `session_closed` / `no_plans`. 120/min |

Unavailable reasons: `not_enabled`, `live_not_approved`, `server_sessions_only`,
`unknown_product`, `pending_review`, `price_changed`, `hidden`, `no_price`,
`price_below_minimum`, `price_above_maximum`, `no_plans`, `busy`, `currency_mismatch`,
`page_not_allowed`.

## Checkout (`/v1/checkout`)

| Method | Path | Auth | Body | Answer | Errors |
|---|---|---|---|---|---|
| POST | `/sessions?key=` | key + origin | same as resolve | `201 {sessionId, checkoutUrl, expiresAt}` | `422 <reason>`, 20/min/IP |
| GET | `/sessions/:id?tenure=` | session id | | `{session, store, terms, plans, tenure, agreement}` | `404` |
| GET | `/sessions/:id/frame` | session id | | `{frameAncestors}`: websites allowed to frame the checkout (chapter 18) | `404` |
| POST | `/sessions/:id/start` | session id | tenure, firstName, lastName, email, phone, agreementHash | `{sentTo, resendAfter, testCode?}` | `400 plan_unavailable`, `409 agreement_changed`, `409 checkout_completed`, `410 checkout_expired`, `429 otp_wait`, `429` |
| POST | `/sessions/:id/resend` | session id | | same as start | `409 not_started`, `429 otp_wait` |
| POST | `/sessions/:id/verify` | session id | code | `{token}` | `400 code_wrong` (details.attemptsLeft), `400 code_expired`, `423 checkout_locked`, `409 details_changed`, `409 not_started` |
| POST | `/sessions/:id/pay` | `X-Checkout-Token` | agreementHash, autopay: true | `{reference, authorizationUrl, accessCode, mock}` | `401 not_verified`, `409 agreement_changed`, `409 store_not_ready`, `409 not_started`, `410 checkout_expired`, `400 invalid_input` |
| GET | `/sessions/:id/status?reference=` | session id | | `{status, planId, payment}` | `404`, `400 invalid_input` (bad reference), 120/min/IP |

Session `status` values: `OPEN`, `VERIFIED`, `PAYMENT_PENDING`, `COMPLETED`, `EXPIRED`.

`payment` is `null` without `?reference=`. With it: `{reference, status, message}`, where `status`
is `PENDING`, `SUCCESS`, `FAILED` (with a `message` for the buyer) or `REVIEW`. Asking with a
reference also confirms the payment with Paystack, at most every 5 s (chapter 12).

## Sandbox (`/v1/sandbox`): only with `PAYSTACK_MOCK=true`

| Method | Path | Auth | Body | Answer | Errors |
|---|---|---|---|---|---|
| POST | `/mock-pay/:reference` | none (development only) | `outcome`: `success` \| `failed` | `{ok: true, outcome}` | `404` (unknown reference, or not mock mode), `409 not_pending`, `400 no_checkout`, 30/min/IP |

A success also sends a signed `charge.success` webhook through the real webhook code. A `pvsub_`
reference is PennyVault's own billing of a store (Affiliates subscription): paid to PennyVault, no
subaccount, and a failure also sends `charge.failed`.

## Pay link (`/v1/pay`): signed token, no login

The token is `<planId>.<expiry>.<signature>`, valid 30 days (chapter 15, section 7). Errors for
every route: `410 link_expired`, `404` (bad signature or unknown plan).

| Method | Path | Body | Answer | Errors |
|---|---|---|---|---|
| GET | `/:token` | | `{mode, store{name, logoUrl, contact}, customer{firstName}, item, currency, tenure, status, paidCount, remainingKobo, next}`; `next` = `{sequence, dueDate, status, amountKobo, lateFeeKobo}` or `null` | 60/min/IP |
| POST | `/:token` | `{}` | `{reference, authorizationUrl, mock}`: send the buyer to `authorizationUrl` | `409 plan_closed`, `409 nothing_due`, `409 charge_in_progress`, `409 store_not_ready`, 10/min/IP |
| GET | `/:token/status?reference=` | | `{reference, status, message}`; `status` is `PENDING`, `SUCCESS`, `FAILED` (with a `message`), `REVIEW`… Confirms with Paystack at most every 5 s | `404` (payment of another plan), 120/min/IP |

## Short links (`/v1/r`): public (chapter 26)

`GET /v1/r/:slug/:code` (the checkout site's `/r/:slug/:code` forwards here): counts the click and
answers `302` to the landing page with `?ref=<code>&pv_click=<id>`; link previews are not counted;
unknown code → the landing page; unknown store or no website → `404` (plain text).

## Join page (`/v1/join`): public (chapter 26)

| Method | Path | Body / query | Answer |
|---|---|---|---|
| GET | `/:slug` | by?, invite? | `{store, program, open, recruiter, invitedEmail}`; `404` no program |
| POST | `/:slug/code` | email | `{sentTo, resendAfter, testCode?}` (testCode outside production only); `409 program_paused`, `409 already_joined`, `403 removed`, `429 otp_wait` |
| POST | `/:slug` | name, email, phone?, promoteWhere?, code?, by?, invite?, otp, acceptTerms: true | `201 {status, name, code, link, recruit}`; `400 code_wrong`/`code_expired`, `423 code_locked`, `409 code_taken` |

## Partner portal (`/v1/partners`) (chapter 26)

`/auth/*` needs no login; everything else needs `Authorization: Bearer <token>` (a partner session,
1 day), else `401`. `:id` is the person's Affiliate id with one store; another email's id answers
`404`. Numbers are in the store's current mode (live once the store is live, else test).

| Method | Path | Body / query | Answer | Errors |
|---|---|---|---|---|
| POST | `/auth/code` | `{email}` | `{sentTo, resendAfter}` (+ `testCode` when none of their stores is live, outside production). Same answer for unknown emails | `429 otp_wait`, 10/15 min/IP |
| POST | `/auth/verify` | `{email, code}` | `{token}` | `400 code_wrong`, `400 code_expired`, `423 code_locked`, 30/15 min/IP |
| POST | `/auth/logout` | `{}` | `{ok: true}` | |
| GET | `/me?store=<slug>` | | `{email, name, stores: [{id, status, code, mode, store{name, slug, logoUrl, website, currency}, earnings{heldKobo, availableKobo, inPayoutKobo, paidKobo}, stats}]}` (rejected applications left out) | |
| GET | `/stores/:id` | | `{id, status, code, name, joinedAt, mode, store{…, domains}, program{name, commission, upline, structure, cookieDays, holdDays, payoutSchedule, minPayoutKobo, taxBps, terms, paused}, links{referral, short, recruit} \| null, coupons, stats, earnings{…, nextReleaseAt}, nextPayoutOn, bank{bankName, accountLast4, accountName} \| null, team{recruits, levels} \| null, payouts, sales}` | `404` |
| GET | `/stores/:id/statement?year=` | | `{year, currency, store, name, lines: [{id, paidAt, grossKobo, taxBps, taxKobo, amountKobo}], totals{earnedKobo, taxKobo, paidKobo}}` (E2) | `404` |
| GET | `/stores/:id/sales?page=` | | `{sales: [{id, own, orderRef (own sales only), by (team sales: first name), level, status, amountKobo, refundedKobo, currency, occurredAt, commissionKobo, commissionStatus, availableAt}], total, page, pageSize: 20}` | `404` |
| GET | `/stores/:id/banks` | | `{banks: [{name, code}], lookup, currency}` | `404` |
| POST | `/stores/:id/bank/resolve` | `{bankCode, accountNumber}` | `{accountName, accountNumber, typeName}` (`accountName` null where Paystack can't look names up) | `400 account_not_found`, 20/hour per partner |
| POST | `/bank/code` | `{}` | `{sentTo, resendAfter, testCode?}`: a code to confirm a bank change | `429 otp_wait` |
| PUT | `/stores/:id/bank` | `{bankCode, bankName?, accountNumber, accountName?, everyStore?, code}` | `{bank, stores}` (how many stores were updated); emails the partner | `400 code_wrong`/`code_expired`, `423 code_locked`, `400 not_active`, `400 account_not_found`, 10/hour per partner |

## Customer portal (`/v1/portal`)

Chapter 16. `/auth/*` needs no login; everything else needs `Authorization: Bearer <token>` (a
customer session, 1 day), else `401`. Another buyer's plan or receipt answers `404`.

| Method | Path | Body | Answer | Errors |
|---|---|---|---|---|
| POST | `/auth/code` | `{email}` | `{sentTo, resendAfter}` (+ `testCode` when the email has no live customer, outside production). Same answer for unknown emails | `429 otp_wait`, 10/15 min/IP |
| POST | `/auth/verify` | `{email, code}` | `{token}` | `400 code_wrong` (`details.attemptsLeft`), `400 code_expired`, `423 code_locked`, 30/15 min/IP |
| POST | `/auth/link` | `{token}` (from `/m/<token>`) | `{token}` | `400 link_invalid`, `410 link_expired`, `410 link_used` (each link signs in once), 30/15 min/IP |
| POST | `/auth/logout` | `{}` | `{ok: true}` | |
| GET | `/plans?store=<slug>` | | `{plans: [summary], store}`; summary = `{id, mode, store{name, slug, logoUrl, contact}, item, status, tenure, currency, startedAt, totalKobo, paidKobo, remainingKobo, paidCount, next, autopay, card}` | |
| GET | `/plans/:id` | | `{plan, installments, payments, payoff, can{pay, payoff, changeCard, autopay}, chargeInProgress}` | `404` |
| POST | `/plans/:id/pay` | `{what: "next" \| "payoff", saveCard?, embed?}` | `{reference, authorizationUrl, mock}`; references `pv_in_…` / `pv_po_…` | `409 plan_closed`, `409 nothing_due`, `409 charge_in_progress`, `409 store_not_ready`, 10/min/IP |
| POST | `/plans/:id/card` | `{embed?}` | `{reference, authorizationUrl, mock}`; a ₦50 card check `pv_cc_…`, refunded | `409 plan_closed`, 5/min/IP |
| POST | `/plans/:id/autopay` | `{on}` | `{autopay}` | `409 plan_closed`, `409 no_card` |
| GET | `/plans/:id/statement` | | PDF (attachment, `no-store`) | `404`, 30/min/IP |
| GET | `/receipts/:transactionId` | | PDF | `404` (card check, under review, failed, not theirs), 30/min/IP |
| GET | `/payments/:reference` | | `{reference, kind, status, message}` (+ `cardSaved`, `card` for a card check). Confirms with Paystack at most every 5 s | `404`, 120/min/IP |
| GET | `/profile` | | `{firstName, lastName, email, phone, remindEmail, remindSms, hasTestPlans}` | |
| PUT | `/profile` | any of `{firstName, lastName, phone, remindEmail, remindSms}` (not the email) | the profile | `400 invalid_input`, 20/min/IP |

## Paystack webhooks (`/webhooks/paystack`)

| Method | Path | Auth | Body | Answer | Errors |
|---|---|---|---|---|---|
| POST | `/test`, `/live` | `x-paystack-signature` = HMAC-SHA512 of the raw body with that mode's secret key | Paystack event (raw JSON) | `200 {ok: true}` (also for repeats) | `401 bad_signature`, `400 bad_payload`, `404` (other mode names) |

Not under `/v1`: the address is set once in the Paystack dashboard and must never change.

Events acted on: `charge.success` and `charge.failed` (confirm the payment, chapter 12; a `pvsub_`
reference is a store's Affiliates subscription, chapter 26 section 12),
`refund.processed` and `refund.failed` (chapter 15, section 8). Others are stored only.

## Staff console (`/v1/admin`): cookie `pv_a`, optional IP allowlist

Full table with permissions in chapter 18, section 11.

| Method | Path | Body | Answer | Errors |
|---|---|---|---|---|
| POST | `/auth/login` | email, password, totp | `{admin}` (with `permissions`) | `401` (any part wrong, or code already used), `429` |
| POST | `/auth/logout` | | `{ok}` | |
| GET | `/auth/me` | | `{admin}` | `401` |
| GET | `/overview` | | merchants, live totals, flagged payments, failures, last runs | |
| GET | `/merchants?status=&q=&page=` | | `{merchants, total, page, pages}` | |
| GET | `/merchants/:id` | | merchant detail | `404` |
| GET | `/merchants/:id/affiliates` | | `{enabled, setUp, program{name, structure, levels, commission, upline, approval, payoutSchedule, holdDays, cookieDays, paused} \| null, people{active, pending, paused, removed, rejected}, test, live, subscription}`; `test`/`live`: `{clicks{total, last30Days}, sales{count, amountKobo, last30Days{count, amountKobo}, waitingReview}, commission{heldKobo, availableKobo, inPayoutKobo, paidKobo}, payouts{paid, lastPaidAt}, paystack{last4, checkedAt} \| null}`; `subscription` is a row as in `GET /billing` or null (chapter 26 section 11) | `404` |
| POST | `/merchants/:id/approve` | pvFeeBps?, note? | merchant detail | `409 wrong_status`, `403` (fee change without fee permission), `503 paystack_not_configured` |
| POST | `/merchants/:id/reject` | reason (5+) | merchant detail | `409 wrong_status` |
| POST | `/merchants/:id/suspend` | reason (5+) | merchant detail | `409 wrong_status` |
| POST | `/merchants/:id/reactivate` | | merchant detail | `409 wrong_status` |
| PUT | `/merchants/:id/fee` | pvFeeBps (0-1000), pvFeeCapKobo? | merchant detail | |
| GET | `/transactions?review=&mode=&status=&merchantId=&q=&page=` | | `{transactions, total, page, pages}` | |
| POST | `/transactions/:id/resolve` | note (5+) | `{ok, reviewNote}` | `409 not_in_review` |
| GET | `/reconciliation?mode=` | | runs | |
| POST | `/reconciliation/run` | mode | run | `429` (6 per hour per mode) |
| GET | `/audit?merchantId=&action=&actorType=&before=` | | `{entries, next}` | |
| GET | `/flags` | | flags with `perStore`, `storesOn`, `storesOff` | |
| PUT | `/flags/:key` | enabled | flag | `404` |
| GET | `/merchants/:id/flags` | | one store's switches `{key, global, override, enabled}` | `404` |
| PUT | `/merchants/:id/flags/:key` | enabled: true / false / null (back to everyone's value) | the store's switches | `400 not_per_store`, `404` |
| GET | `/settings` | | fee, currencies and Paystack accounts, SMS status (chapter 25) | |
| PUT | `/settings/fee` | defaultFeeBps (0-1000), applyTo: new / all | `{defaultFeeBps, storesMoved, subaccountErrors}` | `403` without the fee permission |
| GET | `/billing?status=` | | Affiliates `{pricing, currencies, billingMode, limits, counts, rows}` (every store's subscription; chapter 26 section 12) | |
| PUT | `/billing/pricing` | mode: FREE / SUBSCRIPTION, prices `{NGN: kobo}`, trialDays (0-90), graceDays (0-30) | `{pricing, trialsStarted}` (turning it on starts trials, never charges) | `400` (no price, `currency_unavailable`), `403` without the fee permission |
| POST | `/billing/subscriptions/:id/free-days` | days (1-365) | as GET `/billing` | `400 not_billed`, `404` |
| GET | `/webhooks?status=&merchantId=&event=&page=` | | `{stats, stores, deliveries, page, pages, total}` across all stores | |
| GET | `/webhooks/:id` | | one delivery with the event sent | `404` |
| POST | `/webhooks/:id/redeliver` | | the delivery | `409 endpoint_off`, `404` |
| GET | `/staff` | | staff list | |
| POST | `/staff` | email, name, role | `{staff, setupLink}` | `409 email_taken` |
| PUT | `/staff/:id` | role | staff | `409 not_allowed` |
| POST | `/staff/:id/deactivate`, `/activate` | | staff | `409 already_inactive` / `already_active`, `409 not_allowed` |
| POST | `/staff/:id/reset`, `/resend` | | `{staff, setupLink}` | `409 not_allowed`, `409 inactive`, `409 already_set_up` |
| GET | `/auth/setup/:token` (public) | | `{email, name, role, secret, otpauthUrl}` | `400 invalid_token` |
| POST | `/auth/setup` (public) | token, password (12+), totp | `{ok, email}` | `400 invalid_token`, `400 bad_code` |
| GET | `/users?q=&page=` | | merchant team members | |
| POST | `/users/:id/deactivate`, `/activate`, `/sign-out`, `/reset-2fa`, `/send-password-reset`, `/verify-email` | | the person | `409 not_allowed`, `already_inactive`, `already_active`, `2fa_off`, `not_possible`, `already_verified` |
| PUT | `/users/:id/role` | role | the person | `409 not_allowed` |
| GET | `/customers?q=&mode=&page=`, `/customers/:id` | | buyers / one buyer with plans | `404` |
| PUT | `/customers/:id` | firstName?, lastName?, email?, phone? | buyer | `409 email_taken`, `400 bad_phone` |
| POST | `/customers/:id/sign-out` | | `{ok}` | |
| GET | `/health` | | queue, failed jobs, Paystack events, 7-day email and webhook counts | |
| POST | `/health/jobs/:queue/:id/retry`; DELETE `/health/jobs/:queue/:id` | | `{ok}` | `404` |
| POST | `/health/paystack-events/:id/retry` | | `{ok}` | `409 already_processed` |
| GET | `/emails?status=&q=&page=`, `/emails/:id` | | emails / one email rendered | `404` |
| POST | `/emails/:id/resend` | | `{ok}` | `409 not_failed` |
| POST | `/transactions/:id/refund` | amountKobo, reason (5+), closeReview? | `{refundedKobo, paystackId, paystackStatus, closedReview}` | `409 offline_payment`, `409 card_check`, `409 not_refundable`, `400 refund_too_large`, `409 busy`, `502 paystack_error` |
| GET | `/settlements?mode=&from=&to=` | | `{merchants, totals (one per currency), payouts, payoutsError}` | `400 bad_range`, `400 range_too_long` |
| GET | `/settlements/:merchantId?mode=&from=&to=` | | `{days, payouts, feesOwed}` | `404` |
| POST | `/settlements/:merchantId/fees-collected` | mode, transactionIds?, note | `{payments, kobo}` | `409 nothing_owed` |

## Error codes index

| Code | Status | Meaning |
|---|---|---|
| `invalid_input` | 400 | Validation failed (see `details`) |
| `invalid_json` | 400 | Body is not JSON |
| `json_required` | 415 | Write without `Content-Type: application/json` |
| `unauthorized` | 401 | Not logged in, or wrong credentials |
| `totp_required` | 401 | Login needs the 2FA code |
| `forbidden` | 403 | Role not allowed / suspended / live not enabled / sign-ups paused |
| `not_found` | 404 | Item or endpoint not found |
| `rate_limited` | 429 | Too many attempts |
| `email_taken` | 409 | Sign-up email exists |
| `invalid_token` | 400 | Link expired or used |
| `account_not_found` | 400 | Bank account lookup failed |
| `bank_missing` | 400 | Subaccount needs a bank first |
| `invalid_domains` | 400 | Allowed websites not valid |
| `product_not_enabled` | 400 | Turn the product on first |
| `sku_taken` | 409 | Duplicate SKU |
| `not_from_website` | 400 | Recheck on a typed-in item |
| `import_running` | 400 | An import is in progress |
| `no_plans` | 400 | Agreement preview without plan lengths |
| `invalid_key` | 401 | Widget key unknown or revoked, or the server API's secret key missing, unknown or rolled |
| `too_many_endpoints` | 409 | Already 5 webhook endpoints in this mode |
| `not_ready` | 400 | Submit for review: the Get started list isn't finished (`details.missing`) |
| `wrong_status` | 409 | Review action not allowed from the business's current status |
| `not_in_review` | 409 | Admin: this payment isn't flagged for review |
| `unknown_product` | 422 | Server session: no catalog item with that id or SKU |
| `origin_not_allowed` | 403 | Website not allowed |
| `duplicate_order` | 409 | Affiliates: this order number was already reported (store + mode) |
| `no_affiliate` | 422 | Affiliates: no partner matches the sale's ref, click or coupon |
| `affiliate_not_active` | 422 | Affiliates: the partner is pending, declined or removed |
| `program_paused` | 409 | Affiliates: the program is paused (no applications, no sales credited) |
| `refund_too_large` | 400 | Affiliates: more than what's left on the sale |
| `coupon_taken` | 409 | Affiliates: someone already has this coupon code |
| `not_active` | 400 | Partner portal: bank details before the store approves the person |
| `nothing_to_pay` | 400 | Affiliate payouts: nobody is owed the minimum with bank details |
| `paystack_not_connected` | 400 | Affiliate payouts: no Paystack key for this mode (Settings → Integration) |
| `paystack_key_invalid` | 400 | The store's Paystack secret key was refused by Paystack |
| `balance_too_low` | 400 | The store's Paystack balance is less than the payout |
| `payout_empty` | 400 | Every line was taken out of the payout |
| `payout_in_progress` | 409 | Can't disconnect the Paystack key while a payout is sending |
| `subscription_unpaid` | 402 | Affiliates: the store's subscription is unpaid past its grace days, so live sales aren't credited |
| `not_billed` | 409 | Affiliates billing: Affiliates is free for this store |
| `nothing_due` | 409 | Affiliates billing: "Pay now" while nothing is due |
| `pay_instead` | 409 | Affiliates billing: past due, so pay (which saves the card) instead of a card check |
| `currency_unavailable` | 400 | Staff: a price for a currency PennyVault's Paystack account can't take |
| `currency_mismatch` | 400 | Affiliates: a sale in another currency than the store's |
| `plan_unavailable` | 400 | Tenure no longer offered |
| `agreement_changed` | 409 | Terms changed since the buyer read them |
| `checkout_completed` | 409 | Already paid |
| `not_pending` | 409 | Mock pay: this payment is already finished |
| `no_checkout` | 400 | Mock pay: the payment has no checkout |
| `bad_signature` | 401 | Webhook signature check failed |
| `bad_payload` | 400 | Webhook body is not a Paystack event |
| `checkout_expired` | 410 | Session expired |
| `checkout_locked` | 423 | 5 wrong codes |
| `otp_wait` | 429 | Code resend too soon (`details.retryAfter`) |
| `code_wrong` / `code_expired` | 400 | Code problems |
| `not_started` / `details_changed` / `not_verified` | 409 / 409 / 401 | Checkout steps out of order |
| `store_not_ready` | 409 | Merchant has no subaccount for this mode |
| `paystack_not_configured` | 503 | Missing Paystack key |
| `paystack_unreachable` / `paystack_error` | 502 | Paystack down or refused |
| `plan_closed` | 409 | Plan is finished or cancelled |
| `nothing_due` | 409 | Reminder, pay link, portal or simulator: every payment is made |
| `already_reminded` | 409 | Reminder for this payment already sent today |
| `already_released` | 409 | Item already marked released |
| `busy` | 409 | This plan is already being cancelled |
| `refund_too_large` | 400 | Refund is more than what can be refunded |
| `refund_failed` | 502 | Paystack refused a refund; the plan is still open |
| `bad_range` | 400 | Start date after end date |
| `test_only` | 400 | Sandbox checkout or simulator in live mode |
| `link_expired` | 410 | Pay link older than 30 days, or portal sign-in link older than 7 days |
| `link_invalid` | 400 | Portal sign-in link forged or for an unknown customer |
| `code_locked` | 423 | Portal sign-in: too many wrong codes, ask for a new one |
| `no_card` | 409 | Portal: automatic payments need a card that still works |
| `charge_in_progress` | 409 | Pay link or portal: the saved card is being charged for this payment right now |
| `mock_only` | 400 | Simulator: "decline next charge" needs `PAYSTACK_MOCK=true` |
| `no_autopay` | 409 | Simulator: the plan has no saved card |
| `not_charged` | 409 | Simulator: the charge was skipped (reason in the message) |
| `not_enabled` | 400 | 2FA is not on (disable), or no installment rules yet (sandbox checkout) |
| `bad_sequence` / `already_paid` / `bad_date` | 400 / 409 / 400 | Offline payment: no such installment, already paid, date outside the plan or in the future |
| `not_voidable` / `fee_collected` / `too_old` / `plan_finished` / `plan_changed` | 409 | Undo of an offline payment refused (chapter 24) |
| `offline_payment` / `card_check` / `not_refundable` | 409 | Console refund refused: offline payment, card check, or nothing paid |
| `not_allowed` | 409 | Staff or team-member change refused (own account, last super admin, only owner, same role) |
| `already_set_up` / `inactive` / `bad_code` | 409 / 409 / 400 | Staff setup link problems |
| `range_too_long` | 400 | Settlements: more than 92 days |
| `nothing_owed` | 409 | Settlements: no offline fee left to collect |
| `not_failed` | 409 | Email resend: only failed emails |
| `link_used` | 410 | Portal sign-in link already used once |
| `currency_not_supported` | 400 | Widget, sign-up, currency change or bank: card payments in this currency aren't available here |
| `currency_mismatch` | 400 | Widget: a server session in another currency than the store's |
| `plans_running` | 409 | Currency change: plans still running or payments in progress |
| `live_enabled` | 409 | Currency change after going live: contact support |
| `not_defaulted` | 409 | Collections or write-off on a plan that isn't defaulted |
| `already_sent` | 409 | Plan already sent to collections |
| `no_partner` | 400 | No collections partner email in the store's settings |
| `not_per_store` | 400 | Console: this switch is the same for every store |
| `endpoint_off` | 409 | Console: the store turned this webhook endpoint off |
| `server_error` | 500 | A bug: check the logs |
