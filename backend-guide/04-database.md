# 04. The database with Prisma

At the end of this chapter every table exists in your Postgres database, you understand what
each one stores, and the seed data is loaded.

Full files: [schema.prisma](appendix/backend/prisma/schema.prisma.md),
[seed.ts](appendix/backend/prisma/seed.ts.md), [migrations](appendix/README.md),
[src/db.ts](appendix/backend/src/db.ts.md).

---

## 1. What Prisma does

Prisma has three parts:

1. **`prisma/schema.prisma`**: one file that describes every table, column and relation.
2. **Migrations**: when you change the schema, `prisma migrate dev` compares it with the
   database, writes the SQL needed (`prisma/migrations/<date>_<name>/migration.sql`), and runs
   it. The SQL files are committed, so every machine (and production) applies the exact same
   changes in the same order.
3. **Prisma Client**: a TypeScript library generated from the schema. You write
   `db.merchant.findUnique({ where: { id } })`, and TypeScript knows every field.

## 2. Create the schema

```bash
npx prisma init --datasource-provider postgresql
```
This creates `prisma/schema.prisma` (and may add a `DATABASE_URL` line to `.env`: keep yours).
Replace the schema with the one in the [appendix](appendix/backend/prisma/schema.prisma.md).

The top of the file:
```prisma
generator client {
  provider = "prisma-client-js"      // generate the TypeScript client
}
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")     // read from .env
}
```

## 3. Schema conventions used everywhere

| Convention | Example | Why |
|---|---|---|
| IDs are `cuid()` strings | `id String @id @default(cuid())` | Unique, not guessable, safe to show in URLs |
| Money is `BigInt` in minor units, name ends in `Kobo` | `priceKobo BigInt` | Exact. Never floats (chapter 01) |
| Rates are `Int` basis points, name ends in `Bps` | `pvFeeBps Int @default(150)` | 150 = 1.5% |
| Calendar dates use `@db.Date` | `dueDate DateTime @db.Date` | A due date is a day, not an instant. Avoids time-zone bugs |
| Timestamps | `createdAt DateTime @default(now())`, `updatedAt DateTime @updatedAt` | Prisma fills them in |
| Every row with payment data has `mode` | `mode Mode` (TEST / LIVE) | Test data never mixes with live data |
| Flexible data uses `Json` | `quote Json?`, `consent Json` | Frozen copies of what was agreed |
| Secrets end in `Enc` (encrypted) or `Hash` (hashed) | `totpSecretEnc`, `secretKeyHash` | You can tell from the name it is protected |
| Lists use Postgres arrays | `allowedDomains String[] @default([])` | Simple lists without an extra table |

## 4. The enums (fixed lists of values)

| Enum | Values | Used for |
|---|---|---|
| `Mode` | TEST, LIVE | Which set of keys/data |
| `MerchantStatus` | ONBOARDING, PENDING_REVIEW, ACTIVE, SUSPENDED, REJECTED | Merchant account life cycle |
| `MerchantRole` | OWNER, ADMIN, FINANCE, SUPPORT, DEVELOPER | Team member permissions |
| `FeePaidBy` | MERCHANT, CUSTOMER | Who pays PennyVault's fee |
| `ReleasePolicy` | ON_FIRST_PAYMENT, ON_FULL_PAYMENT, MERCHANT_DECIDES | When the buyer gets the item |
| `PriceSource` | CATALOG_ONLY, PAGE_PRICE_WITH_LIMITS, SERVER_SESSION | Where prices may come from |
| `Discovery` | OFF, REVIEW, AUTO | What happens to items found on the shop website |
| `CheckoutStatus` | OPEN, VERIFIED, PAYMENT_PENDING, COMPLETED, EXPIRED | Checkout progress |
| `PlanStatus` | ACTIVE, OVERDUE, COMPLETED, PAID_OFF, DEFAULTED, CANCELLED | Installment plan state |
| `ReleaseStatus` | NOT_RELEASED, RELEASED | Has the merchant handed over the item |
| `InstallmentStatus` | UPCOMING, DUE, FAILED, OVERDUE, PAID, WAIVED, CANCELLED | One monthly payment |
| `TxnKind` | FIRST_INSTALLMENT, INSTALLMENT, PAYOFF, CARD_CHECK | What a payment was for |
| `TxnStatus` | PENDING, SUCCESS, FAILED, REFUNDED, PARTIALLY_REFUNDED | Payment result |
| `Channel` | EMAIL, SMS | Notification channel |
| `ActorType` | SYSTEM, ADMIN, MERCHANT_USER, CUSTOMER, API_KEY | Who did an audited action |
| `AdminRole` | SUPER_ADMIN, OPS, FINANCE, SUPPORT | PennyVault staff roles |
| `CommissionType`, `AffiliateApproval`, `PayoutSchedule` | | Affiliate program settings |
| `AffiliateStructure`, `Attribution` | DIRECT, NESTED; LAST_CLICK, FIRST_CLICK | Direct or nested program; which link gets a sale (chapter 26) |
| `AffiliateStatus`, `ReferralSource`, `ReferralStatus`, `CommissionStatus` | | Affiliates, referred sales and commissions (chapter 26) |
| `PayoutMethod`, `PayoutStatus`, `PayoutItemStatus` | | Affiliate payout batches (chapter 26) |
| `SubscriptionStatus`, `InvoiceStatus` | | Product subscriptions billed by PennyVault (chapter 26) |
| `OutletKind` | SHOP, WEBSITE, SOCIAL, MARKETPLACE, PENNYVAULT, OTHER | Harjota sales outlets |

## 5. Every table, explained

### Merchants and their team

**`Merchant`**: one business.
- `businessName`, `slug` (unique, URL-friendly name), `industry`, `country` (default `NG`),
  `currency` (default `NGN`), `email`, `phone`, `rcNumber` (company registration),
  `logoUrl`, `supportEmail`.
- `status` and `liveEnabled`: an admin approves a merchant before live payments are allowed.
- `pvFeeBps` (PennyVault's fee for this merchant) and optional `pvFeeCapKobo` (fee ceiling per payment).
- `settlement*`: the payout bank account. Only the bank code, account number and the name
  returned by Paystack are kept.
- `paystackSubaccountTest` / `Live`: the merchant's Paystack **subaccount** code (`ACCT_xxx`).
  Paystack splits each payment between PennyVault and this subaccount.
- `allowedDomains`: websites allowed to show the widget, stored as origins
  (`https://shop.com`).
- `enabledProducts`: which of `installments`, `affiliates`, `harjota` the merchant switched on.
- `setupDone`: which of those have finished their setup step.

**`MerchantUser`**: a person who can log in to a merchant's dashboard.
- `email` is unique across all merchants (one login = one business for now).
- `passwordHash` (argon2). It is `null` for an invited user who has not accepted yet.
- `totpSecretEnc`: encrypted 2FA secret; `null` means 2FA is off.
- `role`, `active`, `emailVerified`, `lastLoginAt`.

**`ApiKey`**: a key pair for one mode.
- `publicKey` (`pk_test_...`): safe to put on websites (the widget uses it).
- `secretKeyHash`: SHA-256 of the secret key (`sk_test_...`). The secret itself is **never
  stored**. It is shown once, when created. `secretLast4` helps the merchant recognise it.
- `revokedAt`: set when the key is rolled. Old keys stop working at once.

**`PlanRules`**: one row per merchant: how installments work for this store.

| Column | Default | Meaning |
|---|---|---|
| `allowedTenures` | `[3,4,5,6]` | Plan lengths offered, in months |
| `markupBpsByTenure` | `{}` | Extra charged per plan length. `{"3":500,"6":1000}` = 5% for 3 months, 10% for 6 |
| `minFirstPaymentBps` | `0` | First payment must be at least this % of the total |
| `minPriceKobo` / `maxPriceKobo` | `0` / none | Price range that can go on installments |
| `feePaidBy` | MERCHANT | Who pays PennyVault's fee |
| `earlyPayoffDiscountBps` | `0` | Discount for paying everything early |
| `graceDays` | `14` | Days overdue before a plan is in default |
| `lateFeeKobo` | `0` | Late fee per installment |
| `releasePolicy` | ON_FULL_PAYMENT | When the buyer gets the item |
| `priceSource` | CATALOG_ONLY | Where prices may come from |
| `discovery` | REVIEW | Items found on the site wait for approval |
| `reminderDaysBefore` | `[3,1]` | Reminder emails 3 days and 1 day before each due date |
| `retryDays` | `[1,3]` | Retry a failed charge 1 and 3 days after the due date |
| `termsText` | none | The store's own extra terms, shown in the agreement |

**`Product`**: an item in the merchant's catalog (both typed in and found on the website).
- `name`, `sku`, `priceKobo`, `currency` (only for website items), `imageUrl`, `active`.
- `source`: `manual` (typed in the dashboard) or `website` (read from the shop's page).
- `pageUrl`: the normalised product page URL (website items).
- `needsReview` + `reviewReason` (`new` | `price_drop` | `out_of_limits`): waiting for the merchant.
- `pendingPriceKobo`: a large price drop held until the merchant approves it.
- `planOptions`: per-item plan settings (JSON). `null` = use the store's rules.
- `variants`: sizes/colours with their own prices (JSON list).
- `lastCheckedAt` (our server last read the page), `lastSeenAt` (the widget last showed it).
- Unique: `(merchantId, sku)` and `(merchantId, pageUrl)`. Two items in one store cannot share
  a SKU or a page.

### Buyers

**`Customer`**: a buyer, per mode. Unique on `(mode, email)`: the same email in test and live
mode is two different customers. `emailVerifiedAt` is set when they enter the emailed code.

**`PaymentAuthorization`**: a saved card (filled in when a payment succeeds, chapter 12). `authorizationCodeEnc` is
Paystack's reusable card token, **encrypted**. `signature` is Paystack's card fingerprint (same
card = same signature). `last4`, `expMonth`, `expYear`, `bank`, `reusable`.

### Checkout and plans

**`CheckoutSession`**: one attempt to buy one item. Lives 30 minutes.
- What is being bought: `source` (`catalog` | `website` | `page`), `productId`, `itemName`,
  `itemImageUrl`, `priceKobo`, `currency`, `priceFromPage`, `pageUrl`, `merchantRef`.
- Progress: `status`, `tenure` (plan length chosen), `quote` (the **frozen** numbers the buyer
  agreed to), `customerDraft` (name/email/phone before the code is verified), `customerId`.
- `checkoutTokenHash`: SHA-256 of the token given after the code is verified. Paying needs it.
- `consent`: exactly what was agreed (agreement version and hash, wording, autopay, time, IP,
  browser).
- `paystackRef`: the latest payment reference. `expiresAt`.

**`Plan`**: an installment plan (created after the first payment succeeds, chapter 12).
`checkoutId` is unique (one plan per checkout). It stores copies of `priceKobo`, `markupKobo`,
`totalKobo`, `tenure`, `terms` (the store's rules at purchase time) and `consent`, so later
rule changes never alter an existing plan. Also `status`, `releaseStatus`, `amountPaidKobo`,
`nextDueDate`, `autopay`, `authorizationId`.

**`Installment`**: one payment in a plan. Unique `(planId, sequence)`. `dueDate` (a calendar
day), `amountKobo`, `lateFeeKobo`, `status`, `paidAt`, `attemptCount`, `nextAttemptAt`.

### Money

**`Transaction`**: one payment attempt with Paystack.
- `kind`, `status`, `paystackRef` (**unique**: our reference, always starting `pv_`),
  `amountKobo`, `channel`.
- Fees: `paystackFeeKobo`, `pvFeeKobo`, `merchantNetKobo`, `refundedKobo`.
- `needsReview` + `reviewNote` (for anything odd), `meta` (our extra data), `raw` (Paystack's
  answer with card tokens removed), `paidAt`.
- `manual` (recorded by the store for a payment made offline, `paystackRef` starts `pv_off_`),
  `recordedById`, `feeCollectedAt` (PennyVault was paid its fee on it). Chapter 24.

**`LedgerEntry`**: double-entry bookkeeping (chapter 12). Each payment becomes several entries
(`CUSTOMER_PAYMENT`, `PAYSTACK_FEE`, `PV_REVENUE`, `MERCHANT_SETTLEMENT`, `REFUND`) that
**add up to zero**. If they do not, something is wrong.

### Messages, webhooks, admin

| Table | Purpose |
|---|---|
| `Notification` | Every email/SMS sent. `dedupeKey` is unique, so the same message can never be sent twice. `status` queued → sent or failed. `planId` links it to a plan |
| `Otp` | Reserved for database-stored codes (checkout codes currently live in Redis, chapter 11) |
| `WebhookEventIn` | Events received from Paystack (chapter 12). `processedAt` set when handled, `error` holds the last failure. `dedupeKey` unique: the same event is processed once |
| `WebhookEndpoint` | An address a store wants events sent to, per mode: `url`, `description`, `events` (empty = all), `secretEnc` (signing secret, encrypted), `active` (chapter 17) |
| `WebhookDelivery` | One event to one endpoint: `eventId` (same for every endpoint and try), `payload`, `status` pending → delivered or failed, `attempt`, `responseCode`, `lastError`, `durationMs`, `nextAttemptAt`, `deliveredAt`. Unique `(endpointId, eventId)`; deleted with its endpoint |
| `AdminUser` | PennyVault staff. `passwordHash` and `totpSecretEnc` stay empty until the person finishes their setup link; sign-in needs both. `invitedById` (chapter 24) |
| `AuditLog` | Who did what: `actorType`, `actorId`, `merchantId`, `action`, `before`, `after`, `ip` |
| `FeatureFlag` | On/off switches, such as `signups_enabled` |
| `ReconciliationRun` | Daily check that our records match Paystack's (M5+) |
| `AffiliateProgram` | One per merchant: commission type and rate, approval, payouts, hold and cookie days; direct or nested, levels and their rates, attribution, minimum payout, terms, landing page, pause (chapter 26) |
| `Affiliate`, `AffiliateClick`, `AffiliateCoupon` | People promoting a store (with their upline in `parentId` / `ancestorIds`), link clicks, coupon codes (chapter 26) |
| `Referral`, `Commission` | Referred sales, and what each level earns from them; refunds add negative rows (chapter 26) |
| `AffiliatePayout`, `AffiliatePayoutItem`, `MerchantPaystackLink` | Payout batches and lines; the store's own encrypted Paystack key (chapter 26) |
| `Subscription`, `SubscriptionInvoice` | A store's subscription to a product and its monthly charges (chapter 26) |
| `HarjotaWorkspace` / `HarjotaOutlet` | Profit-and-loss settings and the places a merchant sells |

### Indexes

`@@index([...])` makes lookups on those columns fast. Each one matches a real query, for example
`@@index([status, expiresAt])` on `CheckoutSession` for "find expired checkouts", and
`@@index([status, dueDate])` on `Installment` for "find installments due today". When you add a
query that filters on new columns in a big table, add an index for it.

## 6. Run the migrations

The project's migration history, in order:

| Migration | What it added |
|---|---|
| `20261213085658_init` | All the base tables and enums |
| `20261213090414_product_onboarding` | `enabledProducts`, `setupDone`, AffiliateProgram, Harjota tables |
| `20261213120648_catalog_discovery_and_agreement` | `Discovery` enum, product discovery columns, `termsText` |
| `20261213120919_product_variants` | `Product.variants` |
| `20261215015332_admin_users_offline_payments` | `AdminUser.invitedById`, password and 2FA filled in at setup; `Transaction.manual`, `recordedById`, `feeCollectedAt` (chapter 24) |
| `20261215090000_merchant_webhooks` | `WebhookEndpoint.description`/`updatedAt`; `WebhookDelivery.eventId`, `durationMs`, `nextAttemptAt`, `deliveredAt`, unique `(endpointId, eventId)`, cascade delete (chapter 17) |
| `20261216003918_default_actions_currency_flags_settings` | `DefaultAction`, `WRITTEN_OFF`, plan default fields, `PlanRules.defaultAction`/`collectionsEmail`, `Transaction.currency`, `MerchantFlag`, `PlatformSetting`, fee default 500 (chapter 25) |
| `20261216005921_checkout_prefill` | `CheckoutSession.prefill` (chapter 25) |
| `20261216075510_affiliates` | Every Affiliates table: affiliates, clicks, referrals, commissions, payouts, the store's Paystack key, subscriptions; program levels and extras (chapter 26) |
| `20261216080500_affiliate_structure_coupons` | `AffiliateStructure` (direct or nested), `landingUrl`, `AffiliateCoupon`, `Referral.couponCode` (chapter 26) |

**If you cloned the repository** (migrations already exist), apply them:
```bash
npx prisma migrate dev
```

**If you are building from scratch**, Prisma creates the first migration from your schema:
```bash
npx prisma migrate dev --name init
```

What `migrate dev` does:
1. Creates a temporary **shadow database** to check the migrations replay cleanly (this is why
   the `pv` user needs `CREATEDB`).
2. Applies any migration not yet in your database.
3. If the schema has changes with no migration yet, it writes a new migration and applies it.
4. Runs `prisma generate` so the TypeScript client matches.

### Changing the schema later (the routine)

1. Edit `schema.prisma`.
2. `npx prisma migrate dev --name short_description_of_change`
3. Read the generated `migration.sql`. Make sure it does what you meant. Watch for `DROP`.
4. Commit the schema **and** the new migration folder together.

**Rules:**
- **Never edit a migration that is already committed or applied.** Make a new one.
- **`npx prisma migrate reset` deletes all data** in the database. Never run it on a database
  you care about, and never without the project owner agreeing first.
- Adding a required column to a table that has rows needs a `@default(...)`, or the migration
  fails.
- In production, only `npx prisma migrate deploy` is used (it applies, never creates).

## 7. src/db.ts: the shared client

```ts
import { Prisma, PrismaClient } from '@prisma/client';

export const db = new PrismaClient();          // ONE client (connection pool) for the whole app
export type Tx = Prisma.TransactionClient;     // the type of `tx` in db.$transaction(async (tx) => ...)

/** True when a unique constraint stopped a duplicate insert (Prisma error P2002). */
export function isUniqueError(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

/** Prisma JSON columns can't hold BigInt, so convert BigInt -> string first. */
export function toJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
}
```

- **Only one `PrismaClient`.** Each one opens its own connection pool. Creating one per request
  quickly exhausts the database's connections.
- **`isUniqueError`** is how we turn "duplicate" into a friendly answer (for example
  `sku_taken`), or quietly skip a notification that was already sent.
- **`toJson`** is needed whenever an object containing BigInt goes into a `Json` column.

### Transactions

When several writes must all succeed or all fail, use a transaction:
```ts
await db.$transaction(async (tx) => {
  const merchant = await tx.merchant.create({ ... });
  await tx.merchantUser.create({ ... });
});            // if anything throws, nothing is saved
```
Inside, always use `tx`, never `db`. A function that may run inside a transaction takes an
optional `tx: Tx = db` parameter (see `services/keys.ts`).

## 8. Seed data: prisma/seed.ts

The seed script creates the **feature flags** and, if configured, the **first admin user**. It
is safe to run more than once: it uses `upsert` and checks before creating.

```ts
const FLAGS = [
  { key: 'sms_enabled',     enabled: true, description: 'Send SMS (OTP, receipts, reminders) as well as email' },
  { key: 'autopay_enabled', enabled: true, description: 'Allow automatic card charges on due dates' },
  { key: 'signups_enabled', enabled: true, description: 'Allow new merchants to sign up' },
];
```

For the admin, set `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` (12+ characters) in `.env`.
The script hashes the password, generates a 2FA secret, stores it encrypted, and prints an
`otpauth://` link and the secret **once**. Add it to an authenticator app straight away.

```bash
npm run db:seed
```
Expected output:
```
Feature flags ready (3)
Skipping admin: set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD (12+ chars) in .env
```

## Check

```bash
npx prisma migrate status     # "Database schema is up to date!"
npm run db:seed               # "Feature flags ready (3)"
npx prisma studio             # opens http://localhost:5555 — you should see every table
```
In Prisma Studio, open `FeatureFlag`: you should see the three flags.
