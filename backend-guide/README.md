# PennyVault Backend: Build Guide

This guide teaches you to build the PennyVault backend (the API) from an empty folder until it
matches the real code in `project/backend/`, including every outside tool it depends on
(PostgreSQL, Redis, Paystack, Resend).

It is written for a **junior developer**. Every step says what to type, where to type it, what
you should see, and why it is done that way. If you follow the chapters in order you will end
up with a working API that passes the same 461 tests as the real one.

> This folder is **local only** (it is listed in `.gitignore`). It is never pushed to GitHub.

---

## How to use this guide

1. Read chapter 01 once, without typing anything. It gives you the big picture.
2. Do chapters 02 to 04 carefully. They set up your machine, the project and the database.
   Most problems people hit later come from skipping a step here.
3. Chapters 05 to 18 build the code, one area at a time. Each chapter ends with a **Check**
   section: do not move on until the check passes.
4. Chapter 19 shows how to test everything. Chapter 20 is a reference of every endpoint.
5. When something breaks, go to chapter 21 (troubleshooting) first.

The complete source of every backend file is in [appendix/](appendix/), generated straight
from the real code. Chapters explain *why*; the appendix shows *exactly what*. When a chapter
says "create `src/lib/money.ts`", open the matching appendix file and copy it, then read the
chapter's explanation of each part.

## Chapters

| # | Chapter | What you get at the end |
|---|---|---|
| 01 | [Overview and architecture](01-overview.md) | You know what PennyVault does and how the parts fit |
| 02 | [Install the tools](02-install-tools.md) | Node, Git, PostgreSQL, Redis, editor, accounts |
| 03 | [Create the project](03-project-setup.md) | `package.json`, TypeScript, `.env`, config check |
| 04 | [Database with Prisma](04-database.md) | Every table, migrations, seed data |
| 05 | [Core libraries](05-core-libraries.md) | Money, dates, crypto, errors, Redis helpers... |
| 06 | [The Express app](06-app-and-middleware.md) | Server, middleware, error handling, health check |
| 07 | [Merchant accounts](07-auth.md) | Sign up, login, sessions, password reset, 2FA |
| 08 | [Merchant settings](08-merchant-settings.md) | Profile, bank + Paystack subaccount, keys, websites, product setup |
| 09 | [Catalog and website discovery](09-catalog-discovery.md) | Reading products from shop websites safely |
| 10 | [Quotes, plans and the agreement](10-quotes-plans-agreement.md) | The installment maths and the buyer agreement |
| 11 | [Widget and checkout](11-widget-checkout.md) | The button on shop pages, checkout, email code, first payment |
| 12 | [Payments, webhooks and jobs](12-payments-and-jobs.md) | Confirming payments, creating the plan, the ledger, BullMQ worker |
| 13 | [Emails and notifications](13-notifications.md) | Templates, Resend, de-duplication |
| 14 | [Merchant dashboard and plan actions](14-merchant-dashboard.md) | Overview numbers, plans, customers, payments + CSV, reminders, release, cancel with refund, sandbox checkout |
| 15 | [Collections](15-collections.md) | Monthly card charges, retries, reminders, overdue and default, pay link, refund webhooks, plan simulator |
| 16 | [Customer portal](16-customer-portal.md) | Buyer sign-in by code or emailed link, plans with every store, pay early, pay off with discount, change card, automatic payments on/off, receipt and statement PDFs, profile |
| 17 | [Merchant server API and webhooks](17-server-api-webhooks.md) | Secret-key API (server sessions, plans, release), signed webhook events with retries, delivery log, widget `data-session` |
| 18 | [Going live and the staff console](18-going-live-admin.md) | Submit for review, staff sign-in with 2FA, approve / reject / suspend, fee, Test / Live switch, flagged payments, nightly reconciliation and cleanup, checkout framing, Sentry |
| 19 | [Testing](19-testing.md) | Unit + integration tests, the demo shop |
| 20 | [API reference](20-api-reference.md) | Every endpoint, body, answer and error |
| 21 | [Troubleshooting](21-troubleshooting.md) | Fixes for the problems people actually hit |
| 22 | [What comes next](22-roadmap.md) | After M10: open items, decisions and how to add a feature |
| 23 | [Going to production](23-production.md) | Hosting, secrets, live Paystack, checklist |
| 24 | [Offline payments and the full staff console](24-offline-payments-and-staff-tools.md) | Stores record payments made offline (and undo them), staff invite their own team, help merchant users and buyers, system health and email log, console refunds, settlements and payouts, faster reconciliation |
| 25 | [Fees, defaulted plans, currencies, SMS](25-fees-defaults-currencies-sms.md) | The 5% fee staff can change, what happens to defaulted plans (stop charges, collections partner, write-off), NGN/GHS/KES/ZAR/USD with a Paystack account per currency, text messages, per-store switches, webhooks across stores, offline payments and prefill in the server API, refund events, single-use sign-in links, worker health |
| 26 | [Affiliates](26-affiliates.md) | A standalone affiliate product: every table, the commission engine (direct or nested levels, refunds, holds, payout days, the tree), program settings, the join page, tracking and sales, the partner portal, payouts, what staff see, and what stores pay (free or a subscription) |
| -- | [Glossary](glossary.md) | Every word that might be new to you |
| -- | [appendix/](appendix/) | Full source code listing, regenerated from the real files |

## Keeping this guide up to date

This guide must change every time the backend changes. The rule:

1. **Code changed?** Regenerate the appendix:
   ```bash
   cd project
   node backend-guide/tools/build-listings.mjs
   ```
   This rewrites everything in `appendix/` from the real files and updates the file list.
2. **New feature?** Add or update the chapter that explains it (or add a new chapter and link it
   in the table above), and add its endpoints to chapter 20.
3. **New environment variable?** Add it to the table in chapter 03 and to `.env.example`.
4. **New table or column?** Explain it in chapter 04.
5. Write one line in the change log below.

## Change log

| Date | Milestone | What changed in the guide |
|---|---|---|
| 2026-12-14 | M1-M4 | First full version: setup, database, accounts, settings, catalog and discovery, quotes and agreement, widget, checkout with emailed code and first payment start (Paystack initialize, mock pay page). 287 tests. |
| 2026-12-14 | M5 | New chapter 12 (payments, webhooks, BullMQ worker, ledger, mock pay); chapters 12-17 renumbered to 13-18. Updated 01, 03 (`WORKER_IN_API`), 04, 05, 06 (webhook mount, keep-alive), 11 (status `?reference`, Decline card), 13 (queued sends), 14, 15 (sandbox and webhook endpoints), 16, 17, 18, glossary. 306 tests. |
| 2026-12-14 | M6 | New chapter 14 (merchant dashboard: scoped reads, activity feed, remind, release, notes, cancel with Paystack refund, CSV export, dashboard sandbox); chapters 14-18 renumbered to 15-19. Updated 01, 13 (two templates, dedupe keys), 15 (test files, 332 tests), 16 (dashboard and sandbox endpoints, error codes), 18 (M6 built, open items). 332 tests. |
| 2026-12-14 | M7 | New chapter 15 (collections: repeatable jobs in Lagos time, monthly charges, retries, reminders, overdue and default, completion, pay link, refund webhooks, plan simulator); chapters 15-19 renumbered to 16-20. Updated 01, 10, 12 (queues, INSTALLMENT routing), 13 (eight templates, dedupe keys), 14, 16 (test files, 361 tests), 17 (pay link and simulate endpoints, webhook events, error codes), 19 (M7 built, open items). 361 tests. |
| 2026-12-15 | M8 | New chapter 16 (customer portal: customer sessions with Bearer tokens, sign-in by code and 7-day link, plans across stores and the store filter, pay early with saveCard, payoff quote and `completePayoff`, card check and `completeCardCheck`, autopay, hand-written PDFs, profile); chapters 16-20 renumbered to 17-21. Updated 01, 11 (widget slug, portal link), 13 (two templates, payoff and link changes, dedupe keys, SMS choice), 14 (`STORE_KINDS`, new audit actions), 15 (PAYOFF and CARD_CHECK routing, portal links), 17 (test files, 387 tests), 18 (portal endpoints, error codes), 20 (M8 built, open items). 387 tests. |
| 2026-12-15 | M9 | New chapter 17 (merchant server API with secret keys: server sessions, plans, release; webhook endpoints, signed events, delivery with retries kept in the database, delivery log, widget `data-session`); chapters 17-21 renumbered to 18-22. Updated 01, 03 (`WEBHOOKS_ALLOW_PRIVATE`), 04 (webhook columns, migration), 11 (session widget endpoint, `returnUrl`/`pageUrl`), 12 (`webhook.deliver` queue), 14 (API key actor), 15 (`webhooks.retry` schedule), 18 (test files, 412 tests), 19 (server API, webhook endpoints, error codes), 21 (M9 built, open items), glossary. 412 tests. |
| 2026-12-15 | M10 | New chapter 18 (going live: review statuses, submit for review, staff console API with password + authenticator code, roles, approve with the live subaccount, reject, suspend, reactivate, fee, live keys, Test / Live switch, flagged payments, reconciliation, cleanup, `frame-ancestors`, Sentry); chapters 18-22 renumbered to 19-23. Updated 01, 03 (`ADMIN_IP_ALLOWLIST`, `SENTRY_DSN`), 07 (shared TOTP check), 12 (queues, flagged payments), 13 (templates), 15 (schedules), 19 (test files, 437 tests), 20 (review submit, frame, admin routes, error codes), 22 (M10 built, open items), 23 (go-live steps), glossary. 437 tests. |
| 2026-12-15 | Ops | New chapter 24 (offline payments recorded by the store with undo and fees owed, staff invites with a setup link, merchant team members and buyers in the console, system health with failed jobs and the email log, console refunds, settlements and Paystack payouts, reconciliation through Paystack's transaction list, 5 at a time). Updated 04 (columns, migration), 13 (three templates), 17 (`payment.voided`), 18 (staff script replaced, roles, routes), 19 (test files, 461 tests), 20 (endpoints, error codes), 22 (open items), glossary. 461 tests. |
| 2026-12-16 | Fees, defaults, currencies | New chapter 25 (fee in `PlatformSetting` with staff control and `applyTo`, default actions per store and by hand, `WRITTEN_OFF`, Paystack targets and accounts per currency, currency change, non-Nigerian bank accounts, Termii SMS, per-store switches, console Settings and Webhooks, server API offline payments and default actions, checkout prefill, four new webhook events and `payment.failed` for abandoned payments, single-use portal links, worker heartbeat). Updated 04 (migrations), 19 (test files, 484 tests), 20 (endpoints, error codes), 22 (open items), 23 (variables, uptime monitor), glossary. 484 tests. |
| 2026-12-16 | Affiliates A1 | New chapter 26 (Affiliates as its own product; tables for affiliates, clicks, coupons, referrals, commissions, payouts, the store's Paystack key, subscriptions; `services/affiliate-math.ts`; program settings with direct or nested levels). Updated 04 (enums, tables, migrations including three that were missing), 19 (517 tests), 20 (program fields), 22 (Affiliates milestones, decisions), glossary. 517 tests. |
