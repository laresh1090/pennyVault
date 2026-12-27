# 18. Going live and the staff console

At the end of this chapter:

- A business finishes its **Get started** list (profile, bank, website, one test plan) and
  **submits itself for review**. The PennyVault team gets an email.
- PennyVault staff sign in to the **staff console** (`/admin`) with password **and** authenticator
  code every time, and can **approve** (live mode on, live Paystack subaccount created),
  **ask for changes**, **suspend**, **reactivate**, and **change the fee**.
- The merchant dashboard gets a **Test / Live switch**; an approved business creates its own
  **live keys**.
- Payments **flagged for review** get a screen: staff fix them in Paystack, then close them
  with a note.
- Every night at 02:00 Lagos time, **reconciliation** compares our payments with Paystack's,
  applies payments whose webhook we missed, closes abandoned ones and emails problems to
  `OPS_EMAIL`. At 03:00 a **cleanup** job deletes old webhook deliveries and codes.
- The checkout page can only be framed by the store's own websites (`frame-ancestors`).
- Unexpected errors go to **Sentry** when `SENTRY_DSN` is set.

This is milestone **M10** (the code part; the deploy itself is chapter 23).

Full files: [services/review.ts](appendix/backend/src/services/review.ts.md),
[services/review-rules.ts](appendix/backend/src/services/review-rules.ts.md),
[routes/admin/admin.ts](appendix/backend/src/routes/admin/admin.ts.md),
[middleware/admin.ts](appendix/backend/src/middleware/admin.ts.md),
[services/reconciliation.ts](appendix/backend/src/services/reconciliation.ts.md),
[services/reconcile-rules.ts](appendix/backend/src/services/reconcile-rules.ts.md),
[lib/totp.ts](appendix/backend/src/lib/totp.ts.md),
[lib/monitoring.ts](appendix/backend/src/lib/monitoring.ts.md).

---

## 1. The road to live

`Merchant.status` (chapter 04) had its values from the start; M10 is what moves it. The moves
live in one pure function, like plan statuses do in `plan-state.ts`:

```
ONBOARDING / REJECTED  --submit-->     PENDING_REVIEW
PENDING_REVIEW         --approve-->    ACTIVE (liveEnabled = true)
PENDING_REVIEW         --reject-->     REJECTED (reviewNote says what to fix)
anything but SUSPENDED --suspend-->    SUSPENDED
SUSPENDED              --reactivate--> ACTIVE if approved before, else ONBOARDING
```

```ts
// services/review-rules.ts
export function nextMerchantStatus(status: MerchantStatus, action: ReviewAction, opts: { approvedBefore: boolean }): MerchantStatus | null {
  switch (action) {
    case 'submit':
      return status === 'ONBOARDING' || status === 'REJECTED' ? 'PENDING_REVIEW' : null;
    case 'approve':
      return status === 'PENDING_REVIEW' ? 'ACTIVE' : null;
    ...
  }
}
```

`null` means "not allowed"; `reviewRefusal()` turns that into a sentence, and the service
answers `409 wrong_status` with it.

What each status blocks:

| Status | Dashboard | Widget, checkout, server API | Live mode |
|---|---|---|---|
| ONBOARDING, PENDING_REVIEW | yes | test only | no |
| REJECTED | yes | test only (they keep testing while they fix things) | no |
| ACTIVE | yes | test and live | yes |
| SUSPENDED | **no** (everyone signed out) | **no** | no |

Before M10 a REJECTED business was blocked like a suspended one. That was wrong (they are told to
fix and resubmit), so `storeUnavailable()` and `requireSecretKey` now only refuse SUSPENDED.
Existing plans of a suspended business keep collecting: the buyers owe the money either way.

## 2. Submit for review

`POST /v1/merchant/review/submit` (owner or admin). It re-checks the same list the dashboard
shows (`merchantChecklist()`, chapter 08):

```ts
// services/review.ts
export async function submitForReview(m: Merchant, user: MerchantUser, ip?: string): Promise<Merchant> {
  const to = next(m, 'submit');
  const missing = missingForReview(await merchantChecklist(m));
  if (missing.length) throw badRequest('not_ready', `Finish these first: ${missing.join('; ')}.`, { missing });

  // updateMany with the old status: two clicks at once submit once
  const moved = await db.merchant.updateMany({ where: { id: m.id, status: m.status }, data: { status: to, submittedAt: new Date(), reviewNote: null } });
  ...
  await notify({ mode: 'LIVE', channel: 'EMAIL', to: config.OPS_EMAIL, template: 'ops_review_request', ... });
}
```

The `updateMany ... where status = old status` trick is the same as elsewhere: if two requests
race, only one finds the old status, the other gets a 409.

On the dashboard (frontend `components/dashboard/views.tsx`) the Get started list now ticks
from `checklist` in `/v1/auth/me`, and ends with **Submit for review** and **Go live**.

## 3. Staff accounts and sign-in

Staff are `AdminUser` rows, separate from merchants. The first one comes from the seed
(chapter 04):

```bash
# in .env: SEED_ADMIN_EMAIL=you@yourcompany.com and SEED_ADMIN_PASSWORD=(12+ characters)
npm run db:seed
```

It prints an `otpauth://` link and the secret: add it to an authenticator app (Google
Authenticator, 1Password...). Everyone else is invited from the console (**Admin team →
Invite admin**, chapter 24).

Sign-in is one request with all three parts:

```ts
// routes/admin/admin.ts
const admin = await db.adminUser.findUnique({ where: { email: body.email } });
const passwordOk = await argon2.verify(admin?.passwordHash ?? (await dummyHash), body.password);
const codeOk = Boolean(admin && passwordOk && totpValid(body.totp, admin.totpSecretEnc));
if (!admin || !admin.active || !codeOk) throw unauthorized('Email, password or authenticator code is incorrect.');
// A code works once: someone who saw it can't sign in with it while it is still valid.
if ((await redis.set(`admin-totp:${admin.id}:${body.totp}`, '1', 'EX', 120, 'NX')) !== 'OK') {
  throw unauthorized('That code was already used. Wait for the next one.');
}
await createSession({ kind: 'admin', adminId: admin.id, twoFactorPassed: true }, res);
```

- One answer for every wrong part, so nobody learns which part was right.
- Rate limits: 5 tries per email and 20 per IP in 15 minutes.
- The session is the `admin` kind from chapter 07 (cookie `pv_a`, 8 hours).
- `lib/totp.ts` accepts the code before and after the current one (`window: 1`), so a code typed
  in its last second still works. Merchant 2FA uses the same check now.

`/v1/admin` is mounted like this (chapter 06):

```ts
app.use('/v1/admin', adminIpAllowlist, cors({ origin: config.ADMIN_APP_URL, credentials: true }), requireJson, adminRouter);
```

`ADMIN_IP_ALLOWLIST` (comma-separated, empty = any IP) runs before anything else. Set it in
production to your office or VPN addresses.

### 3.1 Roles

`middleware/admin.ts` checks a permission per route:

| Permission | SUPER_ADMIN | OPS | FINANCE | SUPPORT |
|---|---|---|---|---|
| read (everything) | ✓ | ✓ | ✓ | ✓ |
| review (approve, ask for changes, suspend, reactivate) | ✓ | ✓ | | |
| fee | ✓ | | ✓ | |
| payments (close a flagged payment, run reconciliation) | ✓ | ✓ | ✓ | |
| flags | ✓ | | | |
| staff, users, ops | see chapter 24 | | | |

`GET /v1/admin/auth/me` returns the admin's `permissions`, and the console hides buttons the
person can't use. The server still checks every request. Approving with a changed fee needs
`fee` as well.

## 4. Staff decisions

All in `services/review.ts`. Each one audits (`actorType: 'ADMIN'`) and emails the business's
owners and admins.

**Approve.** The live Paystack subaccount comes first, so if Paystack refuses (or
`PAYSTACK_SECRET_KEY_LIVE` is empty: `503 paystack_not_configured`), nothing changes:

```ts
export async function approveMerchant(merchantId: string, d: Decision & { pvFeeBps?: number; note?: string }) {
  let m = await load(merchantId);
  const to = next(m, 'approve');
  if (d.pvFeeBps !== undefined && d.pvFeeBps !== m.pvFeeBps) m = await db.merchant.update({ ... pvFeeBps });
  const subaccount = await upsertSubaccount(m, 'LIVE');
  const moved = await db.merchant.updateMany({
    where: { id: m.id, status: m.status },
    data: { status: to, liveEnabled: true, approvedAt: new Date(), reviewNote: d.note?.trim() || null },
  });
  ...
}
```

Approval does **not** make live keys. The business makes them in Settings → Integration while
the dashboard is on Live (`POST /v1/merchant/keys/roll {mode:"live"}`, chapter 08), so the
secret key is shown once to them and never to staff.

**Ask for changes** (`reject`) needs a reason (5+ characters). It is stored in `reviewNote`,
shown as a red banner in the business's dashboard, and emailed.

**Suspend** needs a reason, then signs out every team member (`destroyAllSessionsFor`).
**Reactivate** goes back to ACTIVE if `approvedAt` is set, else ONBOARDING.

**Fee** (`PUT /merchants/:id/fee {pvFeeBps, pvFeeCapKobo}`): at most 1000 (10%). New payments
use it at once (each payment sends its own `transaction_charge`); the subaccounts' backup
`percentage_charge` is updated to match.

## 5. Live mode in the dashboard

The API side existed since chapter 07: `requireMerchant` reads `X-PV-Mode: live` and refuses it
unless `liveEnabled`. M10 adds the browser side (`frontend/lib/api.ts`):

```ts
export function dashboardMode(): DashboardMode {
  if (typeof window === "undefined") return "test";
  return window.localStorage.getItem(MODE_KEY) === "live" ? "live" : "test";
}
const usesMode = (path: string) => path.startsWith("/v1/merchant") || path.startsWith("/v1/auth/me");
```

Every dashboard call carries the header when Live is picked. The switch sits in the top bar once
the business is approved; switching reloads the page so no screen keeps the other mode's
numbers. If Live was picked but isn't allowed any more (say, a suspension was lifted as
ONBOARDING), `/v1/auth/me` answers 403, and the shell falls back to Test.

The sandbox banner (yellow) only shows in Test; the Sandbox page stays test-only.

## 6. Payments flagged for review

Chapter 12 flags a payment (`needsReview`) when money arrived that we can't apply safely
(wrong amount, already paid, plan changed during a payoff...). The console's **Payments** page
lists them (`GET /v1/admin/transactions?review=true`). Staff refund or adjust in the Paystack
dashboard, then close the payment with a note:

```ts
const reviewNote = `${t.reviewNote ?? ''}\nResolved by ${admin.name} on ${today}: ${note}`.trim();
await db.transaction.update({ where: { id: t.id }, data: { needsReview: false, reviewNote } });
```

Closing doesn't move money. The note keeps the history on the payment.

## 7. Reconciliation

Job `reconcile.daily`, 02:00 Lagos (after the 00:30 overdue run, before the 07:00 charges). It
runs once per mode we can check: test always; live when `PAYSTACK_SECRET_KEY_LIVE` is set.

```ts
// services/reconciliation.ts (shortened)
// 1. unfinished payments older than 2 hours
for await (const t of pages(...PENDING, createdAt < now - 2h...)) {
  const r = await confirmPayment(mode, t.paystackRef);   // chapter 12: asks Paystack, applies the answer
  if (r.outcome === 'completed') add(t, 'missed_webhook', 'Paid at Paystack; applied by reconciliation');
  else if (r.outcome === 'review') add(t, 'needs_review', r.reason);
  else if (r.outcome === 'pending' && isAbandoned(t.createdAt, now)) {
    if (automatic monthly charge) add(t, 'charge_stuck', ...);
    else mark FAILED 'Not completed (abandoned)';
  }
}
// 2. payments marked SUCCESS in the last 24 hours: Paystack must agree
for await (const t of pages(...SUCCESS, paidAt in the last 24h...)) {
  for (const p of compareSuccess({ amountKobo: t.amountKobo, currency }, await paystack.verify(mode, ref))) add(t, p.kind, p.detail);
}
// 3. still flagged for review
```

- Reusing `confirmPayment` means a payment found late is applied exactly as if the webhook had
  come: plan created, emails, merchant webhook events.
- `pages()` reads 200 rows at a time by id (`id > last`), so a busy day is checked in full and a
  row changed on the way is never read twice.
- A pending payment younger than 2 hours is left alone (the buyer may still be on Paystack's
  page); after 24 hours it is abandoned. An automatic charge is never marked failed here: that
  would skip the retry logic of chapter 15, so it is flagged instead.
- The result is one `ReconciliationRun` per mode and day (`@@unique([mode, date])`); running again
  the same day replaces it. Problems are emailed once per mode and day (`ops_alert`, dedupe key
  `reconcile:MODE:DATE`).

| Problem (`kind`) | Meaning |
|---|---|
| `missed_webhook` | Paid at Paystack, we had it pending. Now applied. |
| `amount_mismatch`, `currency_mismatch` | Paystack's numbers differ from what we recorded |
| `not_paid_at_paystack` | We show SUCCESS, Paystack doesn't |
| `needs_review` | Waiting for a person (section 6) |
| `charge_stuck` | Automatic charge still pending after a day |
| `verify_error` | Paystack couldn't be asked (it is tried again tomorrow) |

Staff can also press **Run now** in the console (`POST /v1/admin/reconciliation/run`, 6 per
hour per mode).

## 8. Cleanup

Job `cleanup.daily`, 03:00 Lagos (`runCleanup()` in the same file):

- delivered merchant webhooks older than 30 days, failed ones older than 90 days;
- sign-in and checkout codes (`Otp`) expired more than a day ago.

This closes the "delivery log retention" item left from M9.

## 9. Framing the checkout

Spec §14.10: only the store's own websites may show its checkout inside a frame. The checkout
page is served by Next.js, so the frontend's `proxy.ts` asks the API before the page renders:

```ts
// frontend/proxy.ts
const res = await fetch(`${API_ORIGIN}/v1/checkout/sessions/${sessionId}/frame`, { signal: AbortSignal.timeout(2000), cache: "no-store" });
if (res.ok) ancestors = (await res.json()).frameAncestors ?? [];
response.headers.set("Content-Security-Policy", `frame-ancestors 'self' ${ancestors.join(" ")}`.trim());
```

The API answers with `frameAncestors()` (`lib/validate.ts`): the store's allowed websites plus the
origin of the page the checkout started from (server sessions may start on a page the store
gave), with `localhost` dropped in live mode. An unknown session (or the API being down) gets
`frame-ancestors 'self'`. Opening the checkout in its own tab is never affected.

The customer portal (`/account`) is still frameable by any site: its embedded mode is opened from
any store's widget and shows only that store's plans after the buyer signs in.

## 10. Error reporting

`lib/monitoring.ts` loads the Sentry SDK only when `SENTRY_DSN` is set (the API and the worker
call `initMonitoring()` on start). It reports:

- unhandled errors and `AppError`s with status ≥ 500 (`middleware/error.ts`), with the path only;
- a job that failed its **last** try (`jobs/queue.ts`), with the job name and id.

`sendDefaultPii: false`: no bodies, cookies or IPs are sent. Uptime monitoring (an external
service calling `/health`) is set up at deploy time (chapter 23).

## 11. Admin routes

All under `/v1/admin`, JSON, cookie `pv_a`.

| Method and path | Permission | What |
|---|---|---|
| `POST /auth/login` `{email,password,totp}` | - | Sign in (all three, every time) |
| `POST /auth/logout`, `GET /auth/me` | - / signed in | |
| `GET /overview` | read | Merchants by status, live volume and our fees, flagged payments, failed webhooks and emails (7 days), last runs |
| `GET /merchants?status=&q=&page=` | read | 50 per page; waiting for review first, oldest submission first |
| `GET /merchants/:id` | read | Profile, bank (last 4), subaccounts, checklist with `missing`, rules, team (2FA on?), plans and paid totals per mode, last 20 audit entries |
| `POST /merchants/:id/approve` `{pvFeeBps?, note?}` | review (+fee to change the fee) | |
| `POST /merchants/:id/reject` `{reason}` | review | |
| `POST /merchants/:id/suspend` `{reason}` | review | |
| `POST /merchants/:id/reactivate` | review | |
| `PUT /merchants/:id/fee` `{pvFeeBps, pvFeeCapKobo\|null}` | fee | |
| `GET /transactions?review=&mode=&status=&merchantId=&q=&page=` | read | |
| `POST /transactions/:id/resolve` `{note}` | payments | |
| `GET /reconciliation?mode=` | read | Last 60 runs |
| `POST /reconciliation/run` `{mode}` | payments | |
| `GET /audit?merchantId=&action=&actorType=&before=` | read | 50 per page, newest first, with names; `next` is the `before` of the next page |
| `GET /flags`, `PUT /flags/:key` `{enabled}` | read / flags | Clears this process's flag cache; others pick it up within a minute |

More routes (staff team, merchant team members, buyers, health, emails, refunds, settlements)
are in chapter 24.

## 12. The console pages

Frontend route group `app/(ADMIN)/admin/*`, built from `residem/admin.html`, in
`components/admin/`: Overview, Merchants (+ one merchant with the decision buttons), Payments,
Reconciliation, Feature flags, Audit log, and `/admin/login`. Users, Settlements, System health,
Admin team and `/admin/setup` came later (chapter 24). `proxy.ts` sends visitors without a
`pv_a` cookie to `/admin/login`. In production it runs on its own subdomain (`ADMIN_APP_URL`) from
the same build.

## 13. Tests

- `test/unit/review-rules.test.ts`: every status move from every status, refusals, the missing
  list, `compareSuccess`, `isAbandoned`, `frameAncestors`.
- `test/integration/admin.test.ts`:
  - sign-in needs password and a fresh code, a code works once, logout, merchants and
    disabled admins are refused;
  - submit lists what's missing, then submits once and emails `OPS_EMAIL`;
  - approve opens live mode with a live subaccount, live keys work with the server API, emails and
    audit; reject needs a reason and the business can test and resubmit; suspend closes dashboard
    and API, reactivate restores them;
  - roles: SUPPORT can't decide, FINANCE sets the fee but can't approve, OPS can't change the fee;
  - a flagged payment is listed and closed with a note;
  - reconciliation applies a missed payment, abandons a 2-day-old one, leaves a 1-hour-old one,
    flags an amount difference, alerts once, and replaces the same day's run;
  - cleanup deletes only old delivered webhooks;
  - flags (super admin only, audited) and the checkout's frame answer.

## Check

1. `npm test`: all pass (437 at M10; 461 with chapter 24).
2. Make yourself a staff account: `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` in `.env`, then
   `npm run db:seed`; add the printed secret to your authenticator app.
3. In the merchant dashboard (test mode), finish Get started and click **Submit**. The API
   terminal prints the `ops_review_request` email.
4. Open `http://localhost:3000/admin`, sign in, open the business under **Merchants** and
   **Approve**. With `PAYSTACK_MOCK=true` the live subaccount is a mock one.
5. Back in the dashboard (reload): the top bar has **Test | Live**. Pick Live, open
   Settings → Integration and **Create live keys**.
6. In the console, **Reconciliation → Run now** (test): a run appears with the number checked.
7. Checkout framing: `curl -sI http://localhost:3000/checkout/<a session id> | grep -i content-security`
   shows `frame-ancestors 'self' http://localhost:5600 ...`.
