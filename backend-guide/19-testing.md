# 19. Testing

The backend has **517 tests** in two groups. Every change must keep them all passing, and new
behaviour needs new tests.

Full files: [vitest.config.ts](appendix/backend/vitest.config.ts.md) and everything under
[test/](appendix/README.md).

---

## 1. The two groups

| Group | Folder | Needs | What it tests |
|---|---|---|---|
| **unit** | `test/unit/` | nothing | Pure functions: money, dates, quotes, plan states, agreement, product extraction, discovery helpers |
| **integration** | `test/integration/` | Postgres | The real API over HTTP (supertest), with a real test database, fake Redis, mock Paystack, and the demo shop |

```bash
npm test                       # everything
npm run test:unit              # fast, no database
npm run test:integration       # API tests
npm run test:coverage          # unit tests + coverage report (coverage/index.html)
npx vitest run test/unit/money.test.ts     # one file
npx vitest run -t "locks after 5"          # tests whose name matches
npx vitest                                  # watch mode: re-runs on save
```

## 2. vitest.config.ts explained

```ts
const integrationEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: testDatabaseUrl(),      // <your db>_test, never your dev database
  REDIS_URL: '',                         // in-memory Redis (ioredis-mock)
  PAYSTACK_MOCK: 'true',
  RESEND_API_KEY: '',                    // emails only logged
  DISCOVERY_ALLOW_PRIVATE: 'true',       // the demo shop runs on localhost
  WEBHOOKS_ALLOW_PRIVATE: 'true',        // the tests' webhook receiver runs on localhost
};
```
- **Coverage thresholds**: `money.ts`, `dates.ts`, `quote.ts`, `plan-state.ts` must be **100%**
  lines, functions, branches and statements. A missed branch in money code is a bug waiting to
  happen.
- **unit** project: `test/unit/**/*.test.ts`, `NODE_ENV=test`.
- **integration** project: `globalSetup` prepares the database; `fileParallelism: false` (files
  share one database, so they run one after another); longer timeouts.

## 3. The test database

`test/integration/test-db-url.ts`: uses `TEST_DATABASE_URL` if set, otherwise `DATABASE_URL`
with `_test` added to the database name (`pennyvault` → `pennyvault_test`).

`test/integration/global-setup.ts`:
- **Refuses** to run unless the database name ends in `_test`, so tests can never touch your
  real data.
- Runs `npx prisma migrate deploy` against it, which creates it if needed and applies the
  migrations.
- Deletes nothing. Tests create uniquely named data (`owner<n>.<timestamp>@example.com`), so rows
  left from earlier runs don't matter. To start completely fresh, drop `pennyvault_test` yourself.

The `pv` user needs `CREATEDB` for this (chapter 02).

## 4. Helpers (test/integration/helpers.ts)

```ts
export const app = buildApp();                         // one app for all tests

const m = await signUpMerchant();                      // real sign-up through the API
// → { agent (keeps the cookie), merchantId, email }

await json.post(m.agent, '/v1/merchant/bank', { bankCode: '058', accountNumber: '0123456789' });
await json.put(m.agent, '/v1/merchant/rules', { ... });
```
`signUpMerchant` clears the rate-limit keys first, because every test shares one IP.
`json.post/put/del` set `Content-Type: application/json` (the API refuses other writes).

## 5. The demo shop (project/demo-shop)

A pretend shop, **Kasa Home & Solar**, with no dependencies. Each product page publishes its
product a different way, like real shops do:

| Page | How the product is published | What it tests |
|---|---|---|
| `/products/solar-inverter-5kva` | JSON-LD, **no** button placeholder | Widget places itself after "Add to cart" |
| `/products/smart-tv-55` | JSON-LD + `<div data-pennyvault>` | The normal case |
| `/products/office-chair` | JSON-LD with 2 variants; choosing one sets `?variant=` | Variant prices |
| `/products/deep-freezer-300l` | Only Open Graph price tags | Meta-tag extraction |
| `/products/generator-3-5kva` | No product data; button has `data-product` (SKU) | Catalog lookup |
| `/products/handwoven-rug` | No product data; button has `data-price` | Page price within limits |

Also `/admin` (set the PennyVault key and API address, change prices to test price drops) and
`/sitemap.xml` (for import). Settings are saved in `demo-shop/state.json` (not in git, since it
holds a key).

Tests start it on a random port: `const shop = await startDemoShop({ port: 0 })`, then use
`shop.origin`.

### Walkthrough in the browser (the full manual test)

You need four terminals:
```bash
# 1. API
cd project/backend && npm run dev
# 2. Frontend (dashboard + checkout)
cd project/frontend && npm run dev            # http://localhost:3000
# 3. Widget (build once, or after changes)
cd project/widget && npm run build             # writes frontend/public/v1/pv.js
# 4. Demo shop
cd project/demo-shop && node server.mjs        # http://localhost:5600
```
Then:
1. Sign up at http://localhost:3000. Add any bank (mock mode). Set plan rules.
2. **Settings → Integration**: add `http://localhost:5600` as an allowed website; copy the
   **test public key**.
3. Open http://localhost:5600/admin, paste the key, save.
4. Open a product page, for example the Smart TV. The button appears (with discovery REVIEW, first
   approve the item in the dashboard's catalog "Needs review" tab).
5. Click it. Step 1: choose a plan. Step 2: details (any email; phone like `08031234567`), tick
   the agreement, **Agree and pay**.
6. The code pop-up shows the **test code** (test mode). Enter it.
7. The mock pay page opens. **Decline card** returns to step 2 with "Your payment didn't go
   through". Tick the agreement and pay again. **Pay** returns to "Confirming your payment",
   then "You're all set" a moment later: the plan exists (chapter 12, Check). **Cancel** returns
   with your details kept.
8. Try a wrong code 5 times: the checkout locks.
9. In `/admin`, drop the TV's price by more than 25%: the button becomes unavailable
   ("price just changed") until you approve it in the dashboard.

## 6. What each test file covers

| File | Covers |
|---|---|
| `unit/money.test.ts` | Rounding, splitting (seeded random cases always add up), fees, caps |
| `unit/dates.test.ts` | Lagos "today", month clamping (31st, leap years), due dates |
| `unit/quote.test.ts` | Every quote rule and error, first-payment limits, fee paid by customer, JSON round trip, random sums |
| `unit/plan-state.test.ts` | Every allowed and refused status change, `settlePlanStatus` |
| `unit/agreement.test.ts` | Sections present/absent per rules, hash changes when text changes |
| `unit/product-extract.test.ts` | JSON-LD, meta, microdata, prices in many formats, variants |
| `unit/payments-pure.test.ts` | Payment split, ledger lines, removing the card secret, payment checks, webhook signatures |
| `unit/dashboard-pure.test.ts` | Refund spreading, refund ledger, refundable amount, CSV cells and money |
| `unit/discovery-pure.test.ts` | URL normalising, `knownPrice` |
| `integration/merchant-setup.test.ts` | Sign-up, bank, keys, domains, rules, catalog, agreement preview |
| `integration/safe-fetch.test.ts` | Private addresses refused, redirects re-checked, limits |
| `integration/widget.test.ts` | Origin checks, resolve paths, review/hidden/price drop, sessions |
| `integration/checkout.test.ts` | Code email and testCode, agreement mismatch, validation, cooldown, per-email limit, lock after 5, customer + token, token required, autopay required, consent + pending transaction + retry, store not ready |
| `integration/payments.test.ts` | Webhook, status poll, plan creation, ledger, duplicates, declined and flagged payments (chapter 12) |
| `integration/dashboard.test.ts` | Overview numbers, scoping, plans, actions, cancel and refunds, roles, customers, payments, CSV, sandbox (chapter 14) |
| `unit/collections-rules.test.ts` | Frozen terms, charge amounts, retry days, reminder kinds, grace, card expiry, pay links (chapter 15) |
| `integration/collections.test.ts` | Monthly charge, completion, decline and retry, jobs run twice, overdue and default, pay link, double payment, refund webhooks, simulator (chapter 15) |
| `unit/portal-rules.test.ts` | Payoff discount and fee, card usable, sign-in links, PDF text, widths and file offsets (chapter 16) |
| `integration/portal.test.ts` | Sign-in by code and link, two stores and the store filter, plan detail scoping, pay early with saveCard, payoff and payoff review, charge in progress, card check, autopay, PDFs, profile (chapter 16) |
| `unit/webhook-rules.test.ts` | Event list, event ids, retry times and giving up, signatures (wrong secret, changed body, old, broken), endpoint URLs, `postJson` refusing private addresses and http (chapter 17) |
| `unit/review-rules.test.ts` | Merchant status moves from every status, refusals, what is missing before review, reconciliation comparisons, abandoned payments, checkout `frameAncestors` (chapter 18) |
| `integration/admin.test.ts` | Staff sign-in (password + code, code used once), submit for review, approve with live subaccount and live keys, reject and resubmit, suspend and reactivate, roles, fee, flagged payments, reconciliation, cleanup, flags, checkout frame answer (chapter 18) |
| `unit/offline-admin-rules.test.ts` | Offline payment ledgers, methods, reopened status, paid dates, undo window, staff and team-member refusals, settlement rows and days, `eachLimit` (chapter 24) |
| `integration/admin-ops.test.ts` | Offline payments (record, complete, undo, roles), settlements and fees collected, staff invite and setup, merchant team members, buyers, console refunds, health and email resend (chapter 24) |
| `integration/defaults-and-api.test.ts` | Default actions (automatic and by hand) and refusals, API offline payments and undo, checkout prefill, single-use sign-in link, `/health/worker`, fee settings, per-store switches, webhooks across stores, currency change, sign-up currency (chapter 25) |
| `unit/currency-sms-defaults.test.ts` | Phone numbers per country and calling codes, SMS texts, default-action wording (chapter 25) |
| `unit/affiliate-math.test.ts` | Commission per level (direct, nested, fixed, own rates, inactive uplines), cost per sale, rate checks, refunds, holds, payout totals and days, the tree, link codes (chapter 26) |
| `integration/affiliates.test.ts` | An Affiliates-only store's program settings: defaults, nested levels, fixed amounts, refusals (chapter 26) |
| `integration/merchant-api.test.ts` | Secret key, server sessions (item, SKU, bad input, server-only store, widget `data-session`), plans by `merchantRef`, release, pages; endpoints CRUD, send test and send again with a local receiver; every event once; retries, giving up, turning off; other stores and modes get nothing (chapter 17) |

## 7. Writing a new test

**Unit test** (pure function):
```ts
import { describe, expect, it } from 'vitest';
import { splitEvenly } from '../../src/lib/money';

describe('splitEvenly', () => {
  it('never loses a kobo', () => {
    const parts = splitEvenly(1_000n, 3);
    expect(parts).toEqual([334n, 333n, 333n]);
    expect(parts.reduce((a, b) => a + b, 0n)).toBe(1_000n);
  });
});
```

**Integration test** (through the API):
```ts
import { beforeAll, describe, expect, it } from 'vitest';
import { json, signUpMerchant, type TestMerchant } from './helpers';

let m: TestMerchant;
beforeAll(async () => { m = await signUpMerchant(); });

describe('profile', () => {
  it('saves the RC number', async () => {
    const res = await json.put(m.agent, '/v1/merchant/profile', { rcNumber: 'RC123456' });
    expect(res.status).toBe(200);
    expect(res.body.rcNumber).toBe('RC123456');
  });
});
```

Good habits:
- Test the **error cases** too (wrong input, wrong role, wrong merchant's data).
- Money assertions use BigInt (`1_000n`) in unit tests; API answers carry strings (`"1000"`).
- Don't depend on other test files' data; create what you need.

## 8. Before every commit

```bash
npm run typecheck && npm test
```
Both must pass with zero errors.
