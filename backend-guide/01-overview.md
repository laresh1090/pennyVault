# 01. Overview and architecture

Read this chapter once before you type anything. It explains what you are building and why
the pieces are arranged the way they are.

## 1. What PennyVault does

PennyVault lets online shops (we call them **merchants**) offer **installment payments**
("pay ₦1,250,000 in 6 monthly payments") to their shoppers (we call them **buyers** or
**customers**).

The journey, start to finish:

1. A merchant **signs up** on the PennyVault dashboard, adds the **bank account** they want to be
   paid into, and sets their **plan rules** (which plan lengths they offer, how much extra they
   charge for paying over time, and so on).
2. The merchant adds one `<script>` tag (the **widget**, `pv.js`) to their shop website.
3. On a product page the widget shows a button: *"Pay in installments, from ₦215,000/month"*.
   To know the item and price, our **server reads the shop's product page itself**. We never
   trust a price that comes from the shopper's browser, because a shopper can edit the page.
4. The buyer clicks the button. A **checkout** opens in an overlay. They pick a plan, type their
   name, email and phone, read the **installment agreement**, and confirm their email with a
   **6-digit code**.
5. They pay the **first installment** with their card through **Paystack** (a Nigerian payment
   company). Paystack sends the money straight to the merchant's bank account, minus Paystack's
   fee and PennyVault's fee.
6. PennyVault confirms the payment with Paystack, creates the **plan**, saves the card
   (encrypted), and emails the buyer and the store (M5, chapter 12).
7. It **charges the remaining installments automatically** each month with the saved card,
   sends reminders, retries failed payments, marks late plans overdue, and shows the merchant
   everything in the dashboard (M6 chapter 14, M7 chapter 15).
8. The buyer manages their plans in the **customer portal** (`/account`): pay early, pay off,
   change card, receipts (M8, chapter 16).
9. The store's **own server** can create checkouts and read plans with its secret key, and
   PennyVault sends it **signed webhook events** when plans change (M9, chapter 17).

PennyVault also has two other products that merchants can switch on: **Affiliates** (people who
promote the shop earn commission) and **Harjota** (a profit-and-loss workspace). Only their
settings exist so far.

## 2. Milestones

The work is split into milestones. This guide covers everything built so far.

| Milestone | What it is | Status |
|---|---|---|
| Base | Merchant accounts, onboarding, dashboard API | Built |
| M1 | Money core: amounts, dates, quotes, status rules | Built |
| M2 | Merchant setup: catalog, plan rules, websites, keys | Built |
| M3 | Product discovery from shop websites, per-item plans, buyer agreement, demo shop | Built |
| M4 | Checkout: buyer details, emailed code, consent, first payment start | Built |
| M5 | Payment processing: Paystack webhook, job queue and worker, create the plan | Built |
| M6 | Merchant dashboard with real data | Built (chapter 14) |
| M7 | Collections: monthly charges, automatic reminders, retries | Built (chapter 15) |
| M8 | Customer portal | Built (chapter 16) |
| M9 | Merchant server API and webhooks | Built (chapter 17) |
| M10 | Going live: review, staff console, live mode, reconciliation | Built (chapter 18); deploy and pilot: chapter 23 |

See chapter 22 for what comes next.

## 3. The parts of the system

```
                       ┌─────────────────────────────┐
  Shop website ──────► │ pv.js widget (in the shop)  │
  (merchant's)         └──────────────┬──────────────┘
                                      │ HTTPS (public key)
  Merchant's browser ─┐               ▼
  (dashboard)         │      ┌──────────────────┐      ┌──────────────┐
                      ├────► │  Next.js frontend │────► │ Express API  │ ◄── this guide
  Buyer's browser ────┘      │  localhost:3000   │ /api │ localhost:4000│
  (checkout page)            └──────────────────┘      └──────┬───────┘
                                                             │
                     ┌───────────────┬───────────────┬───────┴───────┬──────────────┐
                     ▼               ▼               ▼               ▼              ▼
               PostgreSQL         Redis          Paystack         Resend      Shop websites
             (permanent data) (sessions, codes, (payments,      (emails)    (read product
                               rate limits)     bank lookups)                  pages safely)
```

- **Express API** (`project/backend`). This guide builds it. It holds all the business rules
  and is the only part that talks to the database, Paystack and the email provider.
- **Next.js frontend** (`project/frontend`). It contains the merchant dashboard, the checkout
  page and the test payment page. It calls the API through `/api/*`, which Next.js forwards to
  `http://localhost:4000`. That way the browser sees one website, and the login cookie works
  without CORS set-up.
- **Widget** (`project/widget`). A small script that shops embed. It talks to
  `/v1/widget/*` and `/v1/checkout/sessions` using the merchant's **public key**.
- **Demo shop** (`project/demo-shop`). A pretend shop ("Kasa Home & Solar") on port 5600,
  used to try the widget and used by the integration tests.

## 4. The technology, and why each piece

| Piece | What it is | Why we use it |
|---|---|---|
| **Node.js 22+** | Runs JavaScript on a server | One language for frontend and backend |
| **TypeScript** | JavaScript with types | Catches mistakes before the code runs. Money code must not have typos |
| **Express 5** | Web framework: routes, middleware | Simple and well known. Version 5 catches errors in `async` handlers by itself |
| **PostgreSQL** | Relational database | Money needs transactions, constraints and exact numbers |
| **Prisma** | Database toolkit (schema, migrations, typed queries) | One schema file, safe migrations, queries checked by TypeScript |
| **Redis** | Very fast in-memory key/value store | Login sessions, rate limits, one-time codes, short caches |
| **zod** | Validates input | Every request body is checked before we use it |
| **argon2** | Password hashing | The current best choice for storing passwords |
| **otplib** | Authenticator-app codes (2FA) | Merchants can turn on two-factor login |
| **pino** | Logging | Fast JSON logs, hides secrets automatically |
| **helmet** | Security headers | Sensible browser security headers by default |
| **Paystack** | Payment provider | Takes card payments in Nigeria, splits money to merchants (subaccounts) |
| **Resend** | Email provider | Sends emails. Without a key, emails are printed in the terminal |
| **Vitest + supertest** | Testing | Fast tests; supertest calls the API without starting a real server |

## 5. Rules that shape the whole codebase

You will see these everywhere. Learn them now.

1. **Money is never a decimal number.** All amounts are whole **minor units** (kobo: ₦1 = 100
   kobo) stored as `BigInt`. `0.1 + 0.2` is not `0.3` in JavaScript, and that is unacceptable
   for money. In JSON we send money as **strings** (`"125000000"`), because JSON cannot carry
   BigInt.
2. **Percentages are basis points (bps).** 100 bps = 1%. 150 bps = 1.5%. Always whole numbers.
3. **Never trust the browser for prices.** Prices come from the merchant's catalog or from
   pages our server reads itself.
4. **Every input is validated with zod** before it is used. Invalid input returns
   `400 invalid_input` with a message per field.
5. **Errors have a code and a human message.** Example:
   `{ "error": { "code": "email_taken", "message": "An account with this email already exists." } }`.
   The frontend uses the `code` to decide what to do, and shows the `message`.
6. **Secrets are never stored in plain text.** Passwords are hashed (argon2), API secret keys
   are hashed (SHA-256), 2FA secrets and card tokens are encrypted (AES-256-GCM), and one-time
   codes are kept only as an HMAC.
7. **Test mode and live mode are separate.** Every merchant gets test keys at sign-up. Data
   created with test keys (customers, checkouts, payments) is marked `mode = TEST` and never
   mixes with live data.
8. **Status changes follow rules.** Plans and installments change status only through one
   function (`services/plan-state.ts`), which refuses impossible changes.
9. **Important actions are written to the audit log** (who did what, when, from which IP).
10. **Pure functions for maths.** Money, dates, quotes and agreement text have no database or
    network calls, so they can be tested completely (100% coverage is enforced).

## 6. Folder layout you will build

```
project/backend/
├── package.json            scripts and dependencies
├── tsconfig.json           TypeScript settings
├── vitest.config.ts        test settings (unit + integration)
├── docker-compose.yml      optional: Postgres + Redis in Docker
├── .env.example            every setting, with safe example values (committed)
├── .env                    your real settings (NEVER committed)
├── prisma/
│   ├── schema.prisma       every table
│   ├── seed.ts             feature flags + first admin
│   └── migrations/         SQL generated by Prisma, applied in order
├── src/
│   ├── server.ts           starts the HTTP server
│   ├── app.ts              builds the Express app (routes + middleware)
│   ├── config.ts           reads and checks .env
│   ├── db.ts               Prisma client
│   ├── redis.ts            Redis client (or in-memory fake)
│   ├── logger.ts           pino logger
│   ├── lib/                small reusable tools (money, dates, crypto, errors...)
│   ├── middleware/         auth, csrf, error handler
│   ├── routes/             HTTP endpoints
│   │   ├── auth.ts
│   │   ├── health.ts
│   │   ├── merchant/       dashboard endpoints (need login)
│   │   └── public/         widget + checkout (no login)
│   └── services/           business logic (quotes, discovery, agreement, OTP...)
└── test/
    ├── unit/               pure function tests
    └── integration/        full API tests against a real test database
```

**Where does code go?**

- `lib/`: general tools that know nothing about PennyVault's business (money maths, dates,
  encryption, safe web fetching).
- `services/`: PennyVault business logic (how a quote is made, how discovery works).
- `routes/`: only HTTP concerns: read the request, validate it, call services, send the answer.
  Keep business logic out of routes when it can be reused.

## 7. How a request flows through the API

Take `POST /v1/merchant/catalog` (a merchant adds an item):

1. **helmet** adds security headers.
2. **pino-http** gives the request an id and logs it.
3. **express.json()** reads the JSON body (100 KB max).
4. **cookieParser** reads cookies.
5. **merchantCors** allows the dashboard's origin.
6. **requireJson** refuses writes that are not JSON (protects against CSRF).
7. **requireMerchant** reads the `pv_m` cookie, finds the session in Redis, loads the user and
   merchant, and works out the mode (test/live).
8. **can('settings')** checks the user's role is allowed to change settings.
9. The **route handler** validates the body with zod, writes to the database with Prisma, writes
   an audit entry, and answers `201` with the new item.
10. If anything throws, the **errorHandler** turns it into the standard error JSON.

## Check

You are ready for chapter 02 when you can answer these:

- Why is money stored as BigInt kobo and sent as a string?
- Why does our server read the shop page instead of trusting the price in the widget?
- What is the difference between `lib/`, `services/` and `routes/`?
- What is the difference between test mode and live mode?
