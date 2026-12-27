# 11. Widget and checkout

At the end of this chapter a shop page with the PennyVault script shows an installment button,
and a buyer can open the checkout, choose a plan, enter their details, confirm their email with a
6-digit code, accept the agreement, and be sent to pay the first installment.

Full files: [services/widget-resolve.ts](appendix/backend/src/services/widget-resolve.ts.md),
[routes/public/widget.ts](appendix/backend/src/routes/public/widget.ts.md),
[routes/public/checkout-flow.ts](appendix/backend/src/routes/public/checkout-flow.ts.md),
[services/otp.ts](appendix/backend/src/services/otp.ts.md), [lib/paystack.ts](appendix/backend/src/lib/paystack.ts.md).

---

## 1. The whole journey

```
Shop page (pv.js)                     API                                  Checkout page (frontend)
─────────────────                     ───                                  ────────────────────────
GET  /v1/widget/config?key=pk_…  ──►  store, plan lengths, limits
POST /v1/widget/resolve?key=…    ──►  item + price + plans  → button "from ₦X/month"
  (buyer clicks)
POST /v1/checkout/sessions?key=… ──►  creates CheckoutSession (30 min) → checkoutUrl
  opens overlay with checkoutUrl ─────────────────────────────────────►  GET /v1/checkout/sessions/:id
                                                                          Step 1: choose plan
                                                                          Step 2: details + consent
                                      ◄── POST /sessions/:id/start  {tenure, name, email, phone, agreementHash}
                                          emails a 6-digit code
                                      ◄── POST /sessions/:id/verify {code}  → checkout token
                                      ◄── POST /sessions/:id/pay  (X-Checkout-Token) → Paystack link
                                                                          Buyer pays on Paystack
                                                                          (or the mock pay page)
                                                                          returns ?reference=…
                                      ◄── GET  /sessions/:id/status?reference=…  (polled)
                                          (the webhook or this poll confirms the payment and
                                           creates the plan: chapter 12)
```

## 2. How the widget is identified and protected

The widget uses the merchant's **public key** (`pk_test_...` / `pk_live_...`). It is safe to
put on a website, but on its own it proves nothing, so every widget call is also checked against
the merchant's **allowed websites**.

`widgetAccess` middleware (in `routes/public/widget.ts`):
1. Reads `?key=` from the **query string**. It is in the URL, not the body, because the
   browser's CORS **preflight** (`OPTIONS`) request has no body, and we must know the merchant to
   answer it.
2. `loadWidgetKey(key)`: format must be `pk_(test|live)_[A-Za-z0-9]{10,64}`; the key must exist,
   not be revoked, and the merchant must have plan rules. Otherwise `401 invalid_key`.
3. The browser's `Origin` header must be one of the merchant's allowed websites. Otherwise
   `403 origin_not_allowed` **without CORS headers**, so the browser hides the answer from the
   page (the developer still sees the reason in the network tab).
4. Sets `Access-Control-Allow-Origin: <that origin>`, `Vary: Origin`,
   `Cross-Origin-Resource-Policy: cross-origin`. Answers `OPTIONS` with `204` (allowed methods
   GET and POST, header `Content-Type`, cached 10 minutes).
5. Stores the result in `res.locals.widget`.

## 3. services/widget-resolve.ts: what is being sold, and for how much

This is used **twice**: when the button loads (to show "from ₦X/month") and again when the
checkout session is created. **The checkout never reuses numbers from the browser.**

### Store-level checks (`storeUnavailable`)

| Reason | When |
|---|---|
| `not_enabled` | Installments not on or not set up; merchant suspended or rejected |
| `live_not_approved` | Live key but the merchant isn't approved for live |
| `server_sessions_only` | Store chose SERVER_SESSION (sessions come from their server: chapter 17, and the widget's `data-session`) |

### Where the price comes from, in order

1. **`product` given** (`data-product="<id or SKU>"` on the button) → the catalog item.
   Not found → `unknown_product`; archived → `hidden`; waiting → see below.
2. **Discovery** (if not OFF) → `discoverProduct` for this page (chapter 09). Its failures map
   to `hidden`, `busy`, `currency_mismatch`, `page_not_allowed`. "No product data" falls through
   to step 3.
3. **A page price** (`data-price` on the button). Allowed **only** if the store chose
   `PAGE_PRICE_WITH_LIMITS`, and the hint has both a name and a price. Marked
   `priceFromPage: true`. The store's max price limits the damage of an edited price.
4. Otherwise `unknown_product` (discovery off) or `no_price`.

### Items still waiting for the merchant (`waiting`)

- `needsReview` with reason `new` → **`pending_review`**.
- A held big price drop (`pendingPriceKobo` set) → **`price_changed`**: *"This item's price just
  changed. Installments will be back once the store confirms it."* We can't quote either price:
  the old one overcharges the buyer, the new one may be a typo.

### Variants

`fromProduct` uses `pickVariant` with the page's `?variant=` ref, the hint's SKU and the hint's
price, to choose the right size/colour price. The item name becomes `"Office Chair (Leather,
brown)"` in the checkout.

### Quotes

`priceQuotes` applies the item's own plan options (`rulesForItem`) and runs `quoteAll`. Price
outside the limits → `price_below_minimum` / `price_above_maximum`; no plan possible → `no_plans`.

Every reason has a friendly message in `MESSAGES`.

`touchSeen` records `lastSeenAt` at most once an hour (to avoid a database write on every page view).

## 4. Widget endpoints

**`GET /v1/widget/config?key=`** →
```json
{ "store": { "name": "Kasa Home & Solar", "slug": "kasa-home-solar", "logoUrl": null }, "mode": "test", "currency": "NGN",
  "available": true, "reason": null, "tenures": [3, 6], "minPriceKobo": "0", "maxPriceKobo": null,
  "discovery": "review", "checkoutOrigin": "http://localhost:3000" }
```
The widget uses `checkoutOrigin` to accept `postMessage` events only from the real checkout page.
`store.slug` builds the link for `data-pennyvault-portal` ("My installments"): the customer portal
with only this store's plans, `/account?store=<slug>`, in the overlay (`&embed=1`), or a new tab
on small screens (chapter 16).

**`POST /v1/widget/resolve?key=`**, 120 per minute per key and IP. Body:
```json
{ "product": "KS-GEN-35", "pageUrl": "https://shop.com/products/tv",
  "hint": { "name": "Smart TV", "priceKobo": "65000000", "sku": "KS-TV-55", "imageUrl": "https://..." },
  "merchantRef": "order-123" }
```
All fields except `pageUrl` are optional. Answer when available:
```json
{ "available": true,
  "item": { "name": "...", "variantName": null, "imageUrl": "...", "priceKobo": "65000000", "currency": "NGN", "source": "website" },
  "from": { "tenure": 6, "monthlyChargeKobo": "11916667" },
  "plans": [ { "tenure": 3, "markupBps": 500, "firstChargeKobo": "...", "monthlyChargeKobo": "...",
               "customerTotalKobo": "...", "convenienceFeeKobo": "0",
               "schedule": [ { "sequence": 1, "dueDate": "2026-12-14", "chargeKobo": "..." } ] } ] }
```
When not available: `{ "available": false, "reason": "pending_review", "message": "..." }` (status
200; the widget simply doesn't show the button).

**`POST /v1/widget/session/:id?key=`** `{ pageUrl }`: the button for a session the store's server
made (`data-session="<id>"`, chapter 17, section 2.1). Same answer as resolve plus `checkoutUrl`;
`{ available: false }` with `unknown_session`, `session_closed` or `no_plans`. It is the one
widget call a "server sessions only" store answers.

`publicQuote(q)` decides what the browser sees: never `pvFeeKobo` or internal fields.

## 5. Checkout sessions

**`POST /v1/checkout/sessions?key=`** (same body as resolve, 20 per minute per IP):
1. Resolve **again** on the server. Not available → `422 <reason>`.
2. Create the `CheckoutSession`: item name (with variant), image, price, currency, source,
   `priceFromPage`, `pageUrl`, `merchantRef`, `expiresAt = now + 30 min`.
3. Answer `201 { sessionId, checkoutUrl: CHECKOUT_URL/checkout/<id>, expiresAt }`.

**`GET /v1/checkout/sessions/:id?tenure=`** (120 per minute per IP): everything the checkout
page shows:
- `session`: id, status (EXPIRED if OPEN/VERIFIED and past `expiresAt`), mode, item, price,
  currency, `priceFromPage`, `expiresAt`, `returnUrl` (the server session's `returnUrl`, else the
  page), `pageUrl`. The checkout posts its messages to the page's origin and uses `returnUrl` only
  for the "back to the store" link, which may be an app link (`myapp://...`).
- `store`: name, logo, `releasePolicy`, `contact` (support email, or the main email).
- `terms`: late fee, grace days, early payoff discount, reminder days, retry days,
  `hasStoreTerms`. These are the "key points" lines on step 2.
- `plans`: re-quoted **now** from the current rules (none if expired).
- `tenure`: `?tenure` if given, else the one the buyer already picked, else the shortest.
- `agreement`: `{ version, title, sections, consent, hash }` for that tenure.

## 6. The buyer's steps (routes/public/checkout-flow.ts)

### Step A: `POST /v1/checkout/sessions/:id/start`

Body: `{ tenure, firstName, lastName, email, phone, agreementHash }`. 20 per 15 minutes per IP.

1. Load the session; `assertOpen`: COMPLETED → `409 checkout_completed`; expired →
   `410 checkout_expired`. PAYMENT_PENDING **may** start again (payment page closed, or another
   device).
2. Re-quote; the tenure must still exist → else `400 plan_unavailable`.
3. Rebuild the agreement; its hash must equal `agreementHash` → else `409 agreement_changed`.
4. Phone normalised to `234XXXXXXXXXX` (invalid → field error "Enter a valid phone number").
5. Save: status **OPEN**, `tenure`, **frozen `quote`** (`quoteToJson`), `customerDraft` (details
   + agreement hash), clear `customerId` and the token, and extend `expiresAt` to at least now +
   30 minutes.
6. Send the code (below). Answer:
```json
{ "sentTo": "ad•••@example.com", "resendAfter": 30, "testCode": "123456" }
```
**`testCode` is included only in TEST mode**, so merchants can try their own checkout quickly.
Never in live mode.

### Step B: `POST /v1/checkout/sessions/:id/resend`

Another code for the saved draft. `409 not_started` if no details yet.

### The code itself (services/otp.ts)

| Rule | Value |
|---|---|
| Length | 6 digits (`randomDigits`, crypto-secure) |
| Stored as | **HMAC-SHA256** with `TOKEN_SECRET` over `checkout:<sessionId>:<code>`. Never the code itself |
| Where | Redis `otp:co:<sessionId>` with `{ hash, email, attempts }` |
| Valid for | 10 minutes |
| Wrong tries | 5 → the code is deleted and the checkout **locked** |
| Resend cooldown | 30 seconds (`otp:co:cool:<id>`) → `429 otp_wait` with `details.retryAfter` |
| Send limits (15 min) | 3 per email, 5 per checkout, 10 per IP |
| One use | A correct code is deleted at once |

Why an HMAC with a secret, and not a plain hash? There are only a million 6-digit codes. A plain
SHA-256 of a code could be reversed by trying them all. Without `TOKEN_SECRET`, an HMAC cannot.

The email uses the `customer_otp` template (chapter 13), with dedupe key
`otp:<sessionId>:<first 16 of sha256(code)>`.

### Step C: `POST /v1/checkout/sessions/:id/verify { code }`

30 per 15 minutes per IP. Spaces in the code are removed.

| Result | Answer |
|---|---|
| Expired / missing | `400 code_expired` |
| Wrong | `400 code_wrong`, `details.attemptsLeft` ("That code isn't right. 4 tries left.") |
| 5th wrong | Session set **EXPIRED**; `423 checkout_locked` ("go back to the store and start again") |
| Code was sent to a different email than the draft | `409 details_changed` |
| Correct | see below |

On success:
1. **Upsert the `Customer`** by `(mode, email)`: name, phone, `emailVerifiedAt = now`.
2. Make a random **checkout token** (32 bytes). Store only its **SHA-256** in
   `checkoutTokenHash`; status **VERIFIED**.
3. Answer `{ "token": "..." }`. The frontend keeps it (sessionStorage) and sends it as
   `X-Checkout-Token`.

**Why a token?** The session id is in the URL, and the store's page knows it. The token proves
the person paying is the one who proved the email.

### Step D: `POST /v1/checkout/sessions/:id/pay`

Header `X-Checkout-Token`, body `{ "agreementHash": "...", "autopay": true }`. 20 per 15 min per IP.

1. `assertOpen`; token checked with `safeEqual(sha256(token), checkoutTokenHash)` → else
   `401 not_verified`.
2. Status must be VERIFIED or PAYMENT_PENDING; not past `expiresAt` (`410`); must have
   customer, quote and tenure.
3. **Use the frozen quote** (`quoteFromJson`), rebuild the agreement, compare hashes →
   `409 agreement_changed`.
4. `autopay` must be literally `true` ("Allow the automatic monthly payments to continue.").
5. The store needs a subaccount for this mode → else `409 store_not_ready`.
6. Build the **consent** record:
   ```json
   { "agreementVersion": "2026-12-13.2", "agreementHash": "…", "text": "I agree to this installment plan…",
     "autopay": true, "tenure": 6, "acceptedAt": "…", "ip": "…", "userAgent": "…" }
   ```
7. In **one transaction**: create a `Transaction` (`FIRST_INSTALLMENT`, **PENDING**, reference
   `newReference('fi')`, amount = first charge, `meta { tenure, sequence: 1 }`) and set the
   session to **PAYMENT_PENDING** with the consent and `paystackRef`.
8. `paystack.initialize(...)`:
   ```ts
   { email, amount: first.chargeKobo, currency, reference,
     callback_url: `${CHECKOUT_URL}/checkout/${id}`,
     cancel_url:   `${CHECKOUT_URL}/checkout/${id}?payment=cancelled`,
     subaccount, transaction_charge: first.pvFeeKobo,
     metadata: { checkoutId, merchantId, kind: 'FIRST_INSTALLMENT', tenure } }
   ```
   The real call adds `bearer: 'subaccount'`, `channels: ['card']` (card only, so the card can be
   reused for the monthly payments), and `metadata.cancel_action` = the cancel URL.
9. Answer `{ reference, authorizationUrl, accessCode, mock }`. The frontend opens Paystack's
   inline popup with `accessCode` (`resumeTransaction`), or redirects to `authorizationUrl`.

**Retries:** every `/pay` makes a **new reference** and a new PENDING transaction. Paystack
refuses to reuse a reference, and the old one may still be open somewhere. Old PENDING rows are
left for reconciliation to close later.

### Step E: `GET /v1/checkout/sessions/:id/status`

Answer: `{ status, planId, payment }` (120 per minute per IP).

Without `?reference=` it only reads the session, and `payment` is `null`.

With `?reference=pv_…` (the buyer just came back from paying), it also asks Paystack about that
payment, at most once every 5 seconds per reference (Redis key `confirm:<reference>`, set with
`NX`). This matters because the webhook can be slow, and **can never reach your laptop** in
development. Confirming is safe to repeat (chapter 12), so racing the webhook is fine.

`payment` is then `{ reference, status, message }`, where `status` is one of:

| `payment.status` | Meaning | What the checkout page does |
|---|---|---|
| `PENDING` | Paystack doesn't show it as paid yet | Keeps polling (every 2 s, then every 5 s) |
| `SUCCESS` | Paid; the session is `COMPLETED` and `planId` is set | Shows "You're all set" |
| `FAILED` | Declined; `message` says so and that no money was taken | Back to step 2 with the message |
| `REVIEW` | Paid, but something didn't match; a person must look | Shows a "we're checking" note |

The reference must match `^pv_[a-z]{2}_[A-Za-z0-9]{6,40}$`, and must belong to this checkout.
Otherwise it is ignored.

## 7. The mock payment page

With `PAYSTACK_MOCK=true`, `initialize` returns:
```
CHECKOUT_URL/sandbox/mock-pay/<reference>?amount=…&currency=NGN&email=…&back=<callback>&cancel=<cancel>
```
That frontend page (`frontend/app/(CHECKOUT)/sandbox/mock-pay/[ref]`) has three buttons:

- **Pay** calls `POST /v1/sandbox/mock-pay/<ref>` with `{ "outcome": "success" }`, then goes to
  `back?trxref=<ref>&reference=<ref>`. The API records the payment and sends itself a **signed
  `charge.success` webhook**, so the whole real path runs locally (chapter 12).
- **Decline card** does the same with `{ "outcome": "failed" }`. The checkout shows "Your
  payment didn't go through (Declined)" and the buyer can try again.
- **Cancel** goes to `cancel`.

The `back` and `cancel` addresses must be on the same origin as the page, so the page can't be
used to redirect elsewhere.

## 8. Checkout status life cycle

```
OPEN ──start──► OPEN (draft + code sent) ──verify──► VERIFIED ──pay──► PAYMENT_PENDING ──(payment confirmed)──► COMPLETED
  │                     │                                                    │
  │                     └── 5 wrong codes ──► EXPIRED                       └── start again allowed (new code)
  └── 30 min without activity ──► treated as EXPIRED
```

## Check

The integration test `test/integration/checkout.test.ts` covers this whole chapter against the
demo shop. Run it:
```bash
npm run test:integration -- checkout
```
By hand, in the browser: chapter 19, section 5 (demo shop walkthrough).
