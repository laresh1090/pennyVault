# 21. Troubleshooting

Problems people actually hit while building and running this backend, with the fix.

---

## Start-up

**`❌ Your .env file has problems`**
Read the lines under it: each names the variable and what is wrong. Common ones:
- `ENCRYPTION_KEY must be 32 random bytes encoded as base64`: regenerate it (chapter 03).
- `TOKEN_SECRET must be at least 32 characters`.
- `PAYSTACK_SECRET_KEY_TEST: Must be a Paystack TEST secret key`: set a real `sk_test_` key, or
  `PAYSTACK_MOCK=true`.
- `API_URL: Invalid url`: include `http://`.

**`Error: listen EADDRINUSE: address already in use :::4000`**
Another API is already running. Stop it, or find it:
- Windows: `netstat -ano | findstr :4000`, then `taskkill /PID <pid> /F`
- macOS/Linux: `lsof -i :4000`, then `kill <pid>`

**The dev server exits right after starting, or keeps restarting**
Look at the first red error above the exit. Usually a `.env` problem or a database that isn't
running. After a schema change, run `npx prisma generate` (or `npx prisma migrate dev`) and
start again. On Windows, `prisma generate` can fail with `EPERM ... query_engine` if the API is
running and holds the file: stop the API first, generate, then start it again.

**`Cannot find module '.prisma/client/default'` / Prisma types missing**
Run `npx prisma generate` (it normally runs after `npm install`).

## Database

**`P1001: Can't reach database server at localhost:5432`**
Postgres is not running. Windows: Services → `postgresql-x64-<version>` → Start. macOS:
`brew services start postgresql@16`. Docker: `docker compose up -d`.

**`P1000: Authentication failed`**
Wrong user or password in `DATABASE_URL`. Test it with `psql "<your url>" -c "select 1"`.

**`P3014: Prisma Migrate could not create the shadow database`**
The database user lacks `CREATEDB`. As the `postgres` superuser: `ALTER USER pv CREATEDB;`

**`Drift detected` / Prisma wants to reset the database**
Your database differs from the migration history (someone edited the database by hand, or a
migration file changed). **Do not accept the reset on a database with data you care about:
it deletes everything.** Ask the project owner. On a throwaway local database, reset is fine.

**`health` says `database: true` but queries fail with "table does not exist"**
Migrations are not applied: `npx prisma migrate dev`.

**Integration tests: `Refusing to use "pennyvault"`**
The test database name must end in `_test`. Don't point `TEST_DATABASE_URL` at your dev database.

## Redis

**`[redis] connect ECONNREFUSED 127.0.0.1:6379`**
Redis/Memurai is not running. Windows: Services → Memurai → Start. Or empty `REDIS_URL` to use
the in-memory fake while developing.

**I keep getting logged out**
With `REDIS_URL` empty, sessions live in memory and vanish every time `tsx watch` restarts
(every save). Use real Redis to keep them.

**`429 Too many attempts` while testing**
You hit a rate limit. Wait for the window, or clear the counters:
`redis-cli --scan --pattern "rl:*" | xargs redis-cli del` (Git Bash / macOS / Linux), or restart
the API if Redis is the in-memory fake.

## Merchant / widget / checkout

**Bank resolve: `account_not_found` with a real account**
In Paystack **test** mode only a few lookups a day work. Use `PAYSTACK_MOCK=true` while
developing, or a live key for lookups.

**Widget button doesn't appear on the shop page**
Check in this order (the browser's developer tools → Network tab helps):
1. The script tag has the right `data-key` and `data-api`.
2. The page's origin is in the merchant's allowed websites, exactly, **including the port**
   (`http://localhost:5600`). A `403 origin_not_allowed` means this.
3. Installments is enabled and its setup saved (`GET /v1/widget/config` → `available: true`).
4. `POST /v1/widget/resolve` answer: `pending_review` → approve the item in the catalog;
   `price_changed` → a big price drop is waiting for approval; `no_price` → the page has no
   product data (use `data-product` or a page price).
5. Discovery can't read `localhost` pages unless `DISCOVERY_ALLOW_PRIVATE=true`.
6. The widget is built: `cd project/widget && npm run build`.

**Checkout stuck on "Loading your plan"**
Usually an old frontend bundle after a hot reload: hard-reload the page (Ctrl+Shift+R). Check
the API is up (`/health`).

**No code email arrives**
Without `RESEND_API_KEY`, emails are only printed in the API terminal (`📧 [DEV]`). In test mode,
the code is also shown on the checkout page. With Resend: check the domain is verified, and look
at the `Notification` row's `status` and `error`.

**`409 agreement_changed`**
The store changed its rules (or the plan) after the page loaded. The buyer must reload and read
the agreement again. This is intended.

**`409 store_not_ready`**
The merchant has no Paystack subaccount for this mode: they must save a bank account.

**Checkout stays on "Confirming your payment"**
- Mock mode: did the mock pay page's **Pay** call succeed? The API log should show
  `POST /v1/sandbox/mock-pay/...` with 200, then `✅ plan created`.
- Real Paystack test mode: the page asks Paystack every 5 seconds. Check the API log for
  `checkout status: confirming the payment failed`. A wrong `PAYSTACK_SECRET_KEY_TEST` is the
  usual cause.
- Look at the transaction: `needsReview = true` means a check failed (amount, currency,
  subaccount). `reviewNote` says which. See chapter 12, section 4.5.

**Mock pay page says "PennyVault is not reachable" (proxy `ECONNRESET` in the frontend log)**
The Next.js `/api` proxy reused a connection the API had just closed. `server.ts` sets
`keepAliveTimeout = 65_000` to prevent this (chapter 06). If you see it, check that line is
there, then press the button again.

**Webhook answers 401 `bad_signature`**
- The event was sent to the wrong mode (`/test` vs `/live`).
- `PAYSTACK_SECRET_KEY_TEST` in `.env` is not the key of the Paystack account sending events.
- Something between Paystack and the API changed the body (a proxy that re-formats JSON).
- The route was moved after `express.json()` in `app.ts`. It must come before.

**Jobs never run (emails stay `queued`, events have no `processedAt`)**
With `REDIS_URL` set, someone must run the workers: either `WORKER_IN_API=true` (log line
`Job worker running inside the API`), or `npm run worker:dev` in a second terminal. Look at
stuck jobs with `redis-cli -n 2 --scan --pattern 'pvq:*'`.

**Worker exits at once with "REDIS_URL is empty"**
The worker needs Redis. Without Redis, jobs run inside the API and no worker is needed.

**Start-up error `WORKER_IN_API: Run the worker as its own process in production`**
Remove `WORKER_IN_API` from the production environment and run `npm run worker` as a separate
service.

## Tests

**`SyntaxError: Invalid or unexpected token` importing `demo-shop/server.mjs`**
A `#!/usr/bin/env node` first line breaks Vitest's import. The file must not start with a shebang.

**Integration tests time out on the first run**
The first run creates the test database and applies migrations, which is slow. Run again.

**Coverage below 100%**
A branch in `money.ts`, `dates.ts`, `quote.ts` or `plan-state.ts` has no test. Open
`coverage/index.html` and look for red lines.

## Getting more information

- API logs: the terminal running `npm run dev`. Every request line has a request id.
- Database: `npx prisma studio`.
- Redis: `redis-cli` (or `memurai-cli`), then `KEYS *` (development only; never on production).
