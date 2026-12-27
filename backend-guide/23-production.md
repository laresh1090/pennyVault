# 23. Going to production

What changes when the API runs for real customers. Not needed for local development.

---

## 1. Build and run

```bash
npm ci                    # exact versions from package-lock.json
npx prisma migrate deploy # apply migrations (never "migrate dev" in production)
npm run build             # src/ → dist/
npm start                 # node dist/server.js
```
Run `migrate deploy` as a release step **before** the new code starts.

## 2. Hosting

Any Node host works (Render, Railway, Fly.io, a VPS with a process manager). You need:
- **Node 22+** runtime.
- **Managed PostgreSQL** with daily backups and point-in-time recovery.
- **Managed Redis** (persistence on: sessions and rate limits live there).
- HTTPS in front (the platform's load balancer). `trust proxy` is already set to 1. If there is
  more than one proxy hop, adjust it so `req.ip` is the real visitor.
- A health check pointing at `GET /health`.
- A **second process** for the worker: `npm run worker` (`node dist/worker.js`). Same code, same
  environment variables, no port. Run two copies for safety: BullMQ gives each job to one of them.
  On deploy it gets SIGTERM, finishes its current jobs (up to 30 s) and exits.

## 3. Production environment variables

| Variable | Production value |
|---|---|
| `NODE_ENV` | `production` |
| `API_URL`, `CHECKOUT_URL`, `MERCHANT_APP_URL`, `ADMIN_APP_URL` | Real https addresses |
| `COOKIE_DOMAIN` | `.pennyvault.com` |
| `DATABASE_URL` | Managed Postgres, strong password, SSL (`?sslmode=require`) |
| `REDIS_URL` | Managed Redis (**required**: start-up refuses without it) |
| `PAYSTACK_MOCK` | `false` (**refused** if true) |
| `WORKER_IN_API` | unset or `false` (**refused** if true) |
| `PAYSTACK_SECRET_KEY_TEST` / `_LIVE` | From the Paystack dashboard |
| `PAYSTACK_CURRENCIES` | What the main account takes (e.g. `NGN`) |
| `PAYSTACK_ACCOUNTS_TEST` / `_LIVE` | Extra accounts per currency: `GHS=sk_live_...,KES=sk_live_...` (chapter 25) |
| `TERMII_API_KEY`, `TERMII_SENDER_ID`, `TERMII_CHANNEL` | Termii key, approved sender ID, `dnd` once approved (chapter 25) |
| `ENCRYPTION_KEY` | **New** random value, stored in the host's secret manager and backed up separately. Never the development one |
| `TOKEN_SECRET` | New random value |
| `RESEND_API_KEY`, `EMAIL_FROM` | Real key; a verified domain |
| `DISCOVERY_ALLOW_PRIVATE` | `false` (**refused** if true) |
| `DEFAULT_PV_FEE_BPS` | Fallback only (500). The fee staff set in the console wins |
| `OPS_EMAIL` | A mailbox someone reads: review requests and reconciliation alerts go there |
| `ADMIN_IP_ALLOWLIST` | Your office / VPN addresses (the staff console refuses others) |
| `SENTRY_DSN` | Your Sentry project DSN (unexpected errors and jobs that failed their last try) |
| `ADMIN_APP_URL` | The staff console's own address (e.g. `https://admin.pennyvault.com`) |

In production, cookies get `secure: true` automatically (`isProd`).

Uptime: point a monitor at `GET /health` (API, database, Redis) and `GET /health/worker`
(503 when the worker hasn't been heard from for 2 minutes).

## 4. Paystack go-live

1. Complete Paystack's business verification to get live keys.
2. Set the webhook URLs in Paystack (Settings → API Keys & Webhooks):
   `https://<api>/webhooks/paystack/test` for test and `https://<api>/webhooks/paystack/live`
   for live (chapter 12).
3. Approve a merchant in the staff console (chapter 18): the live subaccount is created and live
   mode turns on. The merchant then creates their live keys in Settings → Integration.
4. Check Paystack's current prices against `PAYSTACK_PRICING` in `lib/money.ts`.

## 5. Checklist before the first live payment

- [ ] All tests pass on the release commit (`npm run typecheck && npm test`).
- [ ] `ENCRYPTION_KEY` backed up somewhere other than the host.
- [ ] Database backups on and a restore **tested**.
- [ ] `SENTRY_DSN` set and an alert rule on new issues; a test error seen in Sentry.
- [ ] At least two staff accounts with authenticator apps, `ADMIN_IP_ALLOWLIST` set.
- [ ] Reconciliation alert email arrives (run it once from the console with a known problem in test).
- [ ] Uptime monitor on `/health`.
- [ ] Agreement text reviewed by a lawyer; `AGREEMENT_VERSION` bumped if the wording changed.
- [ ] Privacy policy published (the agreement refers to it).
- [ ] Rate limits reviewed for real traffic.
- [ ] Webhook signature check tested with a real Paystack test event.
- [ ] `KEYS *` and other debug commands never run against production Redis.
- [ ] Only migrations committed to Git are deployed; no manual database edits.

## 6. Secrets hygiene

- Secrets live only in `.env` locally and in the host's secret manager in production.
- Never in Git, chat, tickets, screenshots or logs (the logger already hides passwords, cookies
  and codes).
- If a secret leaks: rotate it at the provider straight away (Paystack, Resend), then update the
  host. `ENCRYPTION_KEY` can't simply be rotated without re-encrypting stored data: plan that as
  a migration.
