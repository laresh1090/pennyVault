# PennyVault API (backend)

Express 5 + TypeScript + Prisma (PostgreSQL) + Redis.

## What's in here so far

| Area | Endpoints |
|---|---|
| Health | `GET /health` |
| Merchant accounts (`src/routes/auth.ts`) | `POST /v1/auth/signup`, `/login`, `/logout`, `GET /v1/auth/me`, `/verify-email`, `/resend-verification`, `/forgot-password`, `/reset-password`, `/2fa/setup|enable|disable`, `/invite/accept` |
| Onboarding settings (`src/routes/merchant/settings.ts`) | `GET|PUT /v1/merchant/profile`, `GET /v1/merchant/banks`, `POST /v1/merchant/bank/resolve`, `POST /v1/merchant/bank`, `GET /v1/merchant/keys` |

Notes:

- **Signup takes the onboarding fields** (products, phone, industry, country, currency). Products are stored in `Merchant.enabledProducts`.
- **`publicMerchant().onboarding`** tells the frontend which wizard step to resume (`needsBank`, `bankDone`, `complete`).
- **`REDIS_URL` may be empty in development**: sessions, rate limits and link tokens then live in memory (lost on restart). Required in production.
- **`PAYSTACK_MOCK=true`** fakes Paystack (bank list, account lookup, subaccounts) until you have a test key. Account number `0000000000` fails on purpose. Not allowed in production.
- **Emails are sent straight away** (no queue yet). When the job queue and worker are added, `services/notifications.ts` is where to switch.

## Run it locally

1. Postgres: either `docker compose up -d` (Docker Desktop), or any Postgres 16 (a free [Neon](https://neon.tech) database works too). Put its URL in `DATABASE_URL`.
2. Settings: `cp .env.example .env`, then generate `ENCRYPTION_KEY` (`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`) and `TOKEN_SECRET` (any random string of 32+ characters). For a quick start set `PAYSTACK_MOCK=true` and leave `REDIS_URL` empty.
3. ```bash
   npm install
   npx prisma migrate dev     # creates the tables
   npm run db:seed            # feature flags (+ first admin if SEED_ADMIN_* is set)
   npm run dev                # http://localhost:4000/health
   ```
4. Start the frontend (`../frontend`, `npm run dev`). It forwards `/api/*` to this server, so open http://localhost:3000.

Emails (verification, password reset) are printed in this terminal until `RESEND_API_KEY` is set: copy the link from there.
