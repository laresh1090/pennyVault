# 03. Create the project

At the end of this chapter you have a TypeScript project with every package installed, a
`.env` file with your settings, and `src/config.ts`, which refuses to start if a setting is wrong.

Full files: [package.json](appendix/backend/package.json.md),
[tsconfig.json](appendix/backend/tsconfig.json.md), [.env.example](appendix/backend/.env.example.md),
[src/config.ts](appendix/backend/src/config.ts.md).

---

## 1. Create the folder and package.json

```bash
cd project
mkdir backend
cd backend
npm init -y
```

Open `package.json` and make it look like this (the scripts matter; versions are what the
project uses today):

```json
{
  "name": "pennyvault-api",
  "version": "0.1.0",
  "private": true,
  "description": "PennyVault backend (Express API).",
  "scripts": {
    "dev": "tsx watch src/server.ts",
    "build": "tsc -p tsconfig.json",
    "start": "node dist/server.js",
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "test:unit": "vitest run --project unit",
    "test:integration": "vitest run --project integration",
    "test:coverage": "vitest run --project unit --coverage",
    "db:migrate": "prisma migrate dev",
    "db:deploy": "prisma migrate deploy",
    "db:seed": "tsx prisma/seed.ts",
    "db:studio": "prisma studio",
    "postinstall": "prisma generate"
  }
}
```

`"private": true` stops it from ever being published to npm by mistake.

### What each script does

| Script | Command | When you use it |
|---|---|---|
| `npm run dev` | `tsx watch src/server.ts` | Every day. Runs TypeScript directly and restarts on every save |
| `npm run build` | `tsc` | Before production: compiles `src/` to plain JavaScript in `dist/` |
| `npm start` | `node dist/server.js` | Production: runs the compiled code |
| `npm run typecheck` | `tsc --noEmit` | Checks types without producing files. Run before every commit |
| `npm test` | all tests | Before every commit |
| `npm run test:unit` | pure function tests only | Fast, no database needed |
| `npm run test:integration` | API tests against a test database | Needs Postgres |
| `npm run test:coverage` | unit tests + coverage report | Money/date/quote/state code must stay at 100% |
| `npm run db:migrate` | `prisma migrate dev` | After you change `schema.prisma` |
| `npm run db:deploy` | `prisma migrate deploy` | Production: applies existing migrations only |
| `npm run db:seed` | `tsx prisma/seed.ts` | Once after the first migration |
| `npm run db:studio` | `prisma studio` | Opens a web page to browse the tables |
| `postinstall` | `prisma generate` | Runs automatically after `npm install`; builds the typed Prisma client |

## 2. Install the packages

Runtime packages (needed when the API runs):

```bash
npm install @prisma/client@^6.19.0 argon2@^0.41.1 cookie-parser@^1.4.7 cors@^2.8.5 dotenv@^16.6.1 express@^5.1.0 helmet@^8.1.0 ioredis@^5.7.0 otplib@^12.0.1 pino@^9.9.0 pino-http@^10.5.0 resend@^4.8.0 zod@^3.25.76
```

Development packages (only needed to build and test):

```bash
npm install -D prisma@^6.19.0 typescript@~5.9.2 tsx@^4.20.5 vitest@^3.2.4 @vitest/coverage-v8@^3.2.7 supertest@^7.1.4 ioredis-mock@^8.9.0 pino-pretty@^13.1.1 @types/node@^22.18.0 @types/express@^5.0.3 @types/cookie-parser@^1.4.9 @types/cors@^2.8.19 @types/supertest@^6.0.3
```

> **Important versions.** Use **zod 3** (not 4) and **Prisma 6** (not 7): the code is written for
> them. **Express 5** is required: it passes errors thrown in `async` route handlers to the error
> handler by itself, which Express 4 does not do.

What each package is for:

| Package | Purpose |
|---|---|
| `express` | The web framework |
| `@prisma/client` / `prisma` | Database client (runtime) / command-line tool (dev) |
| `zod` | Validates request bodies, query strings and `.env` |
| `argon2` | Hashes passwords |
| `otplib` | Authenticator-app (TOTP) codes for 2FA |
| `ioredis` | Talks to Redis |
| `ioredis-mock` | In-memory fake Redis for development and tests |
| `cookie-parser` | Reads the login cookie |
| `cors` | Allows the dashboard's origin to call the API |
| `helmet` | Security headers |
| `pino`, `pino-http`, `pino-pretty` | Logging (pretty colours in development) |
| `dotenv` | Loads `.env` into `process.env` |
| `resend` | Sends email |
| `typescript`, `tsx` | Compiler / runs `.ts` files directly in development |
| `vitest`, `@vitest/coverage-v8`, `supertest` | Tests, coverage, HTTP calls in tests |
| `@types/*` | Type information for packages written in plain JavaScript |

> **argon2 on Windows.** argon2 ships ready-built binaries for common platforms. If `npm install`
> fails with a `node-gyp` error, install the "Desktop development with C++" workload of
> Visual Studio Build Tools, then run `npm install` again.

## 3. TypeScript settings: tsconfig.json

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "commonjs",
    "moduleResolution": "node",
    "lib": ["ES2022"],
    "rootDir": "src",
    "outDir": "dist",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "forceConsistentCasingInFileNames": true,
    "sourceMap": true,
    "types": ["node"]
  },
  "include": ["src"]
}
```

- `target: ES2022` gives modern JavaScript, including **BigInt literals** such as `100n`, which
  the money code relies on.
- `module: commonjs` makes the compiled output use `require()`, which runs in Node without extra
  set-up.
- `strict: true` turns on every safety check. **Never turn it off.**
- `esModuleInterop` lets you write `import express from 'express'`.
- `rootDir: src` / `outDir: dist`: `src/server.ts` compiles to `dist/server.js`.
- `include: ["src"]`: tests and the seed script are not compiled into `dist` (Vitest and `tsx`
  run them directly).

## 4. .gitignore for the backend

Create `backend/.gitignore`:
```
node_modules
dist
.env
*.log
coverage
```
**`.env` must never be committed.** It holds your secrets.

## 5. Settings: .env and .env.example

Settings are **environment variables**. In development they come from a file called `.env`.
We commit `.env.example` (safe example values, so others know what to set) and never commit `.env`.

Create `.env.example` by copying it from the [appendix](appendix/backend/.env.example.md), then:

```bash
cp .env.example .env          # Windows PowerShell: Copy-Item .env.example .env
```

### Generate your two secrets

`ENCRYPTION_KEY` must be exactly 32 random bytes written in base64:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```
`TOKEN_SECRET` must be a random string of at least 32 characters:
```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```
Paste each result into `.env`.

> **Never change `ENCRYPTION_KEY` once real data exists.** Encrypted values (2FA secrets, and
> later saved cards) can only be decrypted with the key that encrypted them. Back it up safely.

### Every setting explained

| Variable | Example | Required | What it does |
|---|---|---|---|
| `NODE_ENV` | `development` | no (default `development`) | `development`, `test` or `production`. Production turns on strict checks and secure cookies |
| `PORT` | `4000` | no | Port the API listens on |
| `API_URL` | `http://localhost:4000` | yes | Public address of the API (shown in the start-up log) |
| `CHECKOUT_URL` | `http://localhost:3000` | yes | Where the checkout page lives. Used to build checkout links and Paystack's return address |
| `MERCHANT_APP_URL` | `http://localhost:3000` | yes | The dashboard. Used in email links and as the allowed CORS origin |
| `ADMIN_APP_URL` | `http://localhost:3000` | yes | The admin app (later) |
| `COOKIE_DOMAIN` | *(empty)* | no | Leave empty locally. In production `.pennyvault.com` so subdomains share the login |
| `DATABASE_URL` | `postgresql://pv:pv@localhost:5432/pennyvault` | yes | Postgres connection |
| `REDIS_URL` | `redis://localhost:6379` | production only | Empty = in-memory fake (development and tests only), and background jobs run inside the API without retries (chapter 12) |
| `WORKER_IN_API` | `true` | no | Development only: the API process also runs the background job workers, so you need one terminal. Needs `REDIS_URL`. Refused in production (run `npm run worker` instead). See chapter 12 |
| `PAYSTACK_MOCK` | `true` | no | `true` = fake Paystack: static bank list, every 10-digit account resolves (except `0000000000`), fake subaccounts, local fake payment page. Refused in production |
| `PAYSTACK_SECRET_KEY_TEST` | `sk_test_...` | yes unless mock | Paystack test secret key. Must start with `sk_test_` |
| `PAYSTACK_SECRET_KEY_LIVE` | *(empty)* | no | Live key, only after Paystack approval |
| `ENCRYPTION_KEY` | 44 base64 characters | yes | AES-256 key for encrypting secrets in the database |
| `TOKEN_SECRET` | 32+ characters | yes | Secret for HMACs (one-time codes) |
| `RESEND_API_KEY` | *(empty)* or `re_...` | no | Empty = emails are printed in the terminal |
| `EMAIL_FROM` | `PennyVault <noreply@pennyvault.com>` | no | Sender shown on emails |
| `OPS_EMAIL` | `ops@pennyvault.com` | no | Where review requests and alerts (reconciliation problems) go (chapter 18) |
| `ADMIN_IP_ALLOWLIST` | empty | no | Comma-separated IPs allowed to use `/v1/admin`; empty = any. Set it in production (chapter 18) |
| `SENTRY_DSN` | empty | no | Error reporting to Sentry; empty = off (chapter 18) |
| `DEFAULT_PV_FEE_BPS` | `150` | no | PennyVault's fee for new merchants, in basis points (150 = 1.5%) |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` | | no | Used once by `npm run db:seed` to create the first admin |
| `DISCOVERY_ALLOW_PRIVATE` | `true` | no | Development only: lets our server read pages on `localhost` (the demo shop). Refused in production |
| `WEBHOOKS_ALLOW_PRIVATE` | `true` | no | Development only: lets test-mode merchant webhooks go to `http://localhost` (your own receiver). Live endpoints are always public https. Refused in production (chapter 17) |
| `TEST_DATABASE_URL` | | no | Database for integration tests. Default: `DATABASE_URL` with `_test` added to the name |

### A good development .env to start with

```bash
NODE_ENV=development
PORT=4000
API_URL=http://localhost:4000
CHECKOUT_URL=http://localhost:3000
MERCHANT_APP_URL=http://localhost:3000
ADMIN_APP_URL=http://localhost:3000
COOKIE_DOMAIN=

DATABASE_URL=postgresql://pv:pv@localhost:5432/pennyvault
REDIS_URL=redis://localhost:6379        # or leave empty
WORKER_IN_API=true                      # run the job worker inside the API (development only)

PAYSTACK_MOCK=true
PAYSTACK_SECRET_KEY_TEST=sk_test_replace_me
PAYSTACK_SECRET_KEY_LIVE=

ENCRYPTION_KEY=<paste generated value>
TOKEN_SECRET=<paste generated value>

RESEND_API_KEY=
EMAIL_FROM=PennyVault <noreply@pennyvault.com>
OPS_EMAIL=ops@pennyvault.com
ADMIN_IP_ALLOWLIST=
SENTRY_DSN=

DEFAULT_PV_FEE_BPS=150
SEED_ADMIN_EMAIL=
SEED_ADMIN_PASSWORD=
DISCOVERY_ALLOW_PRIVATE=true
WEBHOOKS_ALLOW_PRIVATE=true
```

## 6. src/config.ts: check the settings at start-up

**Why:** a typo in `.env` should stop the server immediately with a clear message, not cause a
strange error an hour later. `config.ts` reads `process.env`, checks every value with zod, and
exports a typed `config` object. **The rest of the code never reads `process.env` directly.**

Copy it from the [appendix](appendix/backend/src/config.ts.md). How it works:

```ts
import 'dotenv/config';   // loads .env into process.env. Must be the first import
import { z } from 'zod';

const optional = z.string().optional().default('');
const bool = z.enum(['true', 'false', '']).optional().transform((v) => v === 'true');
```

- `optional`: a missing value becomes `''`, so the code can write `if (!config.REDIS_URL)`.
- `bool`: environment variables are always text. Only the exact text `"true"` becomes `true`.
  Anything else (empty, missing, `"false"`) becomes `false`, and a typo like `"ture"` fails the
  check.

The schema lists every variable. Some notable rules:

```ts
PORT: z.coerce.number().int().default(4000),          // "4000" (text) → 4000 (number)
API_URL: z.string().url(),                             // must be a real URL
ENCRYPTION_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, {...}),
TOKEN_SECRET: z.string().min(32, ...),
DEFAULT_PV_FEE_BPS: z.coerce.number().int().min(0).max(1000).default(150),  // at most 10%
```

Then `superRefine` checks rules that involve **more than one** variable:

```ts
.superRefine((c, ctx) => {
  // Without mock mode you must have a real TEST key
  if (!c.PAYSTACK_MOCK && !c.PAYSTACK_SECRET_KEY_TEST.startsWith('sk_test_')) { ...addIssue }
  if (c.NODE_ENV === 'production') {
    // Development shortcuts are refused in production
    if (c.PAYSTACK_MOCK) ...           'Not allowed in production'
    if (c.DISCOVERY_ALLOW_PRIVATE) ... 'Not allowed in production'
    if (c.WEBHOOKS_ALLOW_PRIVATE) ...  'Not allowed in production'
    if (!c.REDIS_URL) ...              'Required in production'
    if (c.WORKER_IN_API) ...           'Run the worker as its own process in production'
  }
});
```

Finally, on failure it prints each problem and exits:

```ts
const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('\n❌ Your .env file has problems:\n');
  for (const [key, problems] of Object.entries(parsed.error.flatten().fieldErrors)) {
    console.error(`  ${key}: ${(problems ?? []).join(', ')}`);
  }
  process.exit(1);
}
export const config = parsed.data;
export const isProd = config.NODE_ENV === 'production';
export const isTest = config.NODE_ENV === 'test';
```

**Rule for later:** every new environment variable goes in three places: this schema,
`.env.example`, and the table in this chapter.

## Check

Create a temporary `src/server.ts` containing just:
```ts
import { config } from './config';
console.log('Config OK, port', config.PORT);
```
Run `npx tsx src/server.ts`. You should see `Config OK, port 4000`.

Now break something on purpose: set `ENCRYPTION_KEY=abc` and run it again. You should see:
```
❌ Your .env file has problems:
  ENCRYPTION_KEY: ENCRYPTION_KEY must be 32 random bytes encoded as base64 (see README.md)
```
Put the right value back. You will replace `server.ts` in chapter 06.
