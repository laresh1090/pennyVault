# 08. Merchant settings: profile, bank, Paystack, keys, websites, product setup

At the end of this chapter a logged-in merchant can fill in their profile, add a payout bank
account (which creates their Paystack subaccount), see and roll API keys, list the websites
allowed to show the widget, and set up each product (installments rules, affiliate program,
Harjota).

Full files: [lib/paystack.ts](appendix/backend/src/lib/paystack.ts.md),
[services/subaccounts.ts](appendix/backend/src/services/subaccounts.ts.md),
[routes/merchant/settings.ts](appendix/backend/src/routes/merchant/settings.ts.md),
[routes/merchant/products.ts](appendix/backend/src/routes/merchant/products.ts.md).

Every endpoint here is under `/v1/merchant` and needs the login cookie.

---

## 1. How money moves with Paystack (read this first)

Paystack is the payment company. PennyVault never holds the buyer's money:

```
Buyer pays ₦143,000 ──► Paystack ──┬──► Paystack keeps its fee
                                    ├──► PennyVault gets its fee      (transaction_charge)
                                    └──► the rest goes to the merchant's bank  (subaccount)
```

- Each merchant gets a Paystack **subaccount**, linked to their bank account. Its code looks
  like `ACCT_8f4s1eq7ml6rlzj`.
- When we start a payment we name the subaccount and set `transaction_charge` = PennyVault's
  exact fee for that payment, and `bearer: 'subaccount'` (the merchant's share pays Paystack's fee).
- A merchant has a separate subaccount for **test** and **live** mode.

## 2. lib/paystack.ts: talking to Paystack

### The request helper

```ts
const BASE_URL = 'https://api.paystack.co';

async function request<T>(mode, method, path, body?) {
  res = await fetch(BASE_URL + path, {
    method,
    headers: { Authorization: `Bearer ${paystackSecret(mode)}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),          // never wait more than 30 s
  });
  ...
  // Paystack always answers { status: true|false, message, data }
  if (!res.ok || !json || json.status !== true) {
    if (path.startsWith('/bank/resolve')) throw badRequest('account_not_found', 'We could not find that account...');
    throw new AppError(502, 'paystack_error', json?.message || ..., { path, httpStatus: res.status });
  }
  return json;
}
```

- `paystackSecret(mode)` picks the test or live key, or throws `503 paystack_not_configured`.
- Network failure → `502 paystack_unreachable`. Paystack error → `502 paystack_error`.
- A failed **account lookup** is the user's input, not our fault, so it becomes
  `400 account_not_found`.
- Node 22 has `fetch` built in, so no extra HTTP library is needed.

### The calls we use

| Function | Paystack endpoint | Used for |
|---|---|---|
| `listBanks(mode)` | `GET /bank?country=nigeria&perPage=100` | Bank drop-down |
| `resolveAccount(mode, number, bankCode)` | `GET /bank/resolve?...` | Show the account name before saving |
| `createSubaccount(mode, input)` | `POST /subaccount` | First bank save |
| `updateSubaccount(mode, code, input)` | `PUT /subaccount/:code` | Bank changed |
| `initialize(mode, input)` | `POST /transaction/initialize` | Start the first payment (chapter 11) |

### Mock mode (`PAYSTACK_MOCK=true`)

`export const paystack = config.PAYSTACK_MOCK ? mock : real;`

The `mock` object has **the same functions** (`typeof real`), so the rest of the code never knows
the difference:
- `listBanks` → 13 common Nigerian banks.
- `resolveAccount` → any 10-digit number resolves to `"ADEOLA MOTORS LTD (MOCK)"`, **except
  `0000000000`**, which fails on purpose, so you can see the error message.
- `createSubaccount` → a fake `ACCT_mock...` code.
- `initialize` → a link to our own test payment page `CHECKOUT_URL/sandbox/mock-pay/<reference>`
  (chapter 11).

This is the "swap the implementation behind one interface" pattern. Use it for every outside
service: it keeps development and tests free of network calls.

## 3. Profile

- `GET /v1/merchant/profile` (read): `publicMerchant`.
- `PUT /v1/merchant/profile` (settings): any of `businessName`, `industry`, `phone`, `rcNumber`,
  `logoUrl`, `supportEmail`. `.partial()` in the zod schema means every field is optional, so the
  dashboard can save one field at a time. Audited with `before` and `after`.

## 4. Bank account and subaccount

```
GET  /v1/merchant/banks            → [{ name, code }]          (cached 24 h in Redis)
POST /v1/merchant/bank/resolve     { bankCode, accountNumber } → { accountName, accountNumber }
POST /v1/merchant/bank             { bankCode, accountNumber, bankName? } → publicMerchant
```

The bank list, the account number rules and the name lookup live in `lib/banks.ts`
(`bankList`, `bankSchema`, `canResolve`, `lookupTarget`), shared with the partner portal's bank
details (chapter 26 §9).

- Account numbers in Nigeria (NUBAN) are exactly **10 digits**: `/^\d{10}$/`.
- `resolve` is limited to 20 per hour and `bank` to 10 per hour per merchant (Paystack limits
  lookups, and each one costs).
- **Only the OWNER** may change the bank (`can('bank')`), because this decides where money goes.
- `lookupMode()` uses the live key for lookups once it exists: Paystack's test mode only
  resolves a few accounts a day.

Saving the bank (`POST /bank`):
1. Resolve the account again on the server. **Never trust an account name sent by the browser.**
2. Save bank code, bank name, account number and the resolved name.
3. `upsertSubaccount(merchant, 'TEST')`, and `'LIVE'` too if live is enabled.
4. Audit, with **only the last 4 digits** of the old and new account numbers.

### services/subaccounts.ts

```ts
export async function upsertSubaccount(merchant: Merchant, mode: Mode): Promise<string> {
  if (!merchant.settlementBankCode || !merchant.settlementAccountNo) throw badRequest('bank_missing', ...);
  const input = {
    business_name: merchant.businessName,
    settlement_bank: merchant.settlementBankCode,
    account_number: merchant.settlementAccountNo,
    percentage_charge: merchant.pvFeeBps / 100,      // backup share; the real fee is set per payment
    description: `PennyVault merchant ${merchant.id}`,
    primary_contact_email: merchant.email,
  };
  const existing = subaccountFor(merchant, mode);
  const result = existing ? await paystack.updateSubaccount(mode, existing, input)
                          : await paystack.createSubaccount(mode, input);
  // save the code on paystackSubaccountTest / paystackSubaccountLive
}
```
Once a test subaccount exists, `onboarding.bankDone` is true.

## 5. API keys

- `GET /v1/merchant/keys`: active keys:
  `[{ mode: 'test', publicKey: 'pk_test_...', secretKeyHint: 'sk_test_••••ab12', createdAt }]`.
  The secret can never be shown again; only a hint.
- `POST /v1/merchant/keys/roll { mode }` (developer): new pair; the **old pair stops working at
  once**. Answers the new **secret key once**. Live keys need `liveEnabled`.

## 6. Allowed websites (domains)

The widget only works on websites the merchant lists. This stops someone copying a merchant's
public key onto a fake shop.

- `GET /v1/merchant/domains` → `{ domains: [...] }`
- `PUT /v1/merchant/domains { domains: ["shop.com", "http://localhost:5600"] }` (developer)
  - Up to **10** websites.
  - Each is normalised with `normalizeOrigin` (chapter 05): `shop.com` → `https://shop.com`.
  - Invalid entries give `400 invalid_domains` with `details` by position, for example
    `{ "1": "Use https:// (plain http only works for localhost)" }`.
  - Duplicates removed. Answers `{ domains, localOnly, merchant }`. `localOnly` lists localhost
    entries, so the dashboard can warn that they only work for testing.

`www.` is ignored when matching (`www.shop.com` = `shop.com`), but the **port must match**.

## 7. Product setup (routes/merchant/products.ts)

Each product has a setup step in the onboarding wizard. Saving its settings **marks the setup
done** (`markSetupDone` adds the product to `merchant.setupDone`). Every `PUT` answers
`{ settings, merchant }` so the frontend gets the new onboarding status in the same call.

### Turn a product on later: `POST /v1/merchant/products/:key/enable`

Adds it to `enabledProducts`. Its setup is then pending, and the frontend sends the merchant back
into the wizard at that step.

### Installments plan rules: `GET/PUT /v1/merchant/rules`

Every field is optional (`.partial()`):

| Field | Rule |
|---|---|
| `allowedTenures` | 1 to 12 entries, each 2 to 24 months. Sorted, duplicates removed |
| `markupBpsByTenure` | `{"3":500}`. Each 0 to 5,000 bps (0 to 50%). Entries for lengths not offered are dropped |
| `minFirstPaymentBps` | 0 to 9,000 (0 to 90%) |
| `feePaidBy` | MERCHANT or CUSTOMER |
| `releasePolicy` | ON_FIRST_PAYMENT, ON_FULL_PAYMENT, MERCHANT_DECIDES |
| `graceDays` | 0 to 90 |
| `minPriceKobo`, `maxPriceKobo` | Money as strings. Max must be above 0 or `null` (no limit) |
| `earlyPayoffDiscountBps` | 0 to 5,000 |
| `lateFeeKobo` | Money |
| `priceSource` | CATALOG_ONLY, PAGE_PRICE_WITH_LIMITS, SERVER_SESSION |
| `discovery` | OFF, REVIEW, AUTO |
| `termsText` | Up to 5,000 characters. Empty becomes `null` |

Cross-field rules, checked against the saved values when a field is not sent:
- Max price must be **at least** the min price.
- `PAGE_PRICE_WITH_LIMITS` **requires a max price**, because shoppers can edit page prices, so
  there must be a ceiling.

Needs Installments to be enabled (`400 product_not_enabled` otherwise). Audited with before/after.

### Affiliates program: `GET/PUT /v1/merchant/affiliates/program`

Body: `programName`, `commissionType` (PERCENT | FIXED | PER_INSTALLMENT), `commissionBps`
(up to 50%), `commissionKobo` (up to ₦10m), `approval` (MANUAL | AUTO), `payoutSchedule`
(WEEKLY | MONTHLY), `holdDays` (0 to 90), `cookieDays` (1 to 365).
FIXED needs `commissionKobo > 0`; the other types need `commissionBps > 0`. Only the field that
applies to the type is kept. `upsert` creates or updates the single row.

### Harjota: `GET/PUT /v1/merchant/harjota/setup`

Body: `outlets` (1 to 30, each `{ name, kind }`), `costCategories` (up to 30), `weekStartsOn`
(0 = Sunday to 6), `reportEmail`. In one transaction: upsert the workspace, **switch off** the old
outlets (never delete them, because old reports still refer to them), and create the new list.

## Check

Logged in with the cookie file from chapter 07, and `PAYSTACK_MOCK=true`:

```bash
curl -b cj.txt http://localhost:4000/v1/merchant/banks
# [{"name":"Access Bank","code":"044"}, ...]

curl -b cj.txt -H "Content-Type: application/json" -d '{"bankCode":"058","accountNumber":"0123456789"}' \
  http://localhost:4000/v1/merchant/bank/resolve
# {"accountName":"ADEOLA MOTORS LTD (MOCK)","accountNumber":"0123456789"}

curl -b cj.txt -H "Content-Type: application/json" -d '{"bankCode":"058","accountNumber":"0123456789","bankName":"Guaranty Trust Bank"}' \
  http://localhost:4000/v1/merchant/bank
# merchant.onboarding.bankDone is now true

curl -b cj.txt -X PUT -H "Content-Type: application/json" -d '{"domains":["http://localhost:5600"]}' \
  http://localhost:4000/v1/merchant/domains
# {"domains":["http://localhost:5600"],"localOnly":["http://localhost:5600"],...}

curl -b cj.txt -X PUT -H "Content-Type: application/json" \
  -d '{"allowedTenures":[3,6],"markupBpsByTenure":{"3":500,"6":1000},"discovery":"REVIEW"}' \
  http://localhost:4000/v1/merchant/rules
# merchant.setupDone now contains "installments"
```
With account number `0000000000`, `resolve` must answer `400 account_not_found`.
