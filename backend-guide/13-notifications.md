# 13. Emails and notifications

Full files: [services/notifications.ts](appendix/backend/src/services/notifications.ts.md),
[services/templates.ts](appendix/backend/src/services/templates.ts.md), [lib/email.ts](appendix/backend/src/lib/email.ts.md).

---

## 1. The flow

```
route ──► notify({ mode, channel, to, template, data, dedupeKey })
            │
            ├─ insert a Notification row (status "queued")
            │     └─ dedupeKey already exists? → stop quietly (already queued or sent)
            └─ enqueue('notify.send', { notificationId }, 'notify-<id>')     ← the request returns here

worker (chapter 12) ──► sendNotification(notificationId)
            ├─ row already "sent"? → stop (a retried job never sends twice)
            ├─ render(template, data) → { subject, html, text }
            ├─ sendEmail(...)  (Resend, or printed in the terminal)
            └─ update the row: "sent" + providerId + sentAt,
               or "failed" + error, then THROW so the queue retries (5 tries, 30 s, 60 s, 120 s…)
```

## 2. services/notifications.ts

```ts
export async function notify(n: NotifyInput): Promise<void> {
  let id: string;
  try {
    const row = await db.notification.create({
      data: { mode, channel, to, template, data, dedupeKey, planId: n.planId ?? null },
    });
    id = row.id;
  } catch (e) {
    if (isUniqueError(e)) return;   // the same dedupeKey was queued or sent before
    throw e;
  }
  await enqueue('notify.send', { notificationId: id }, `notify-${id}`);
}

/** The `notify.send` job. Throws on failure so the queue retries; a sent message is never sent again. */
export async function sendNotification(notificationId: string): Promise<void> {
  const n = await db.notification.findUnique({ where: { id: notificationId } });
  if (!n || n.status === 'sent') return;
  const message = render(n.template as Template, n.data as TemplateData);
  try {
    if (n.channel !== 'EMAIL') throw new Error('Only email is wired up so far');
    const providerId = await sendEmail(n.to, message.subject, message.html, message.text);
    await db.notification.update({ where: { id: n.id }, data: { status: 'sent', providerId, sentAt: new Date(), error: null } });
  } catch (err) {
    await db.notification.update({ where: { id: n.id }, data: { status: 'failed', error } });
    logger.warn({ notificationId: n.id, error }, 'Notification failed');
    throw err;
  }
}
```

Key ideas:
- **De-duplication.** `dedupeKey` is unique in the database. Calling `notify` twice with the same
  key sends **one** email. This protects against retries and double clicks, and later against a
  job running twice. Choose keys that describe *this exact message*:

  | Message | dedupeKey |
  |---|---|
  | Verify email | `verify-email:<userId>:<first 12 of token>` |
  | Reset password | `reset:<userId>:<first 12 of token>` |
  | Checkout code | `otp:<sessionId>:<first 16 of sha256(code)>` |
  | New plan (buyer) | `plan-created-<planId>` |
  | Payment receipt | `receipt-<transactionId>` |
  | New plan (store) | `merchant-new-plan-<planId>` |
  | Reminder from the dashboard | `remind-manual-<installmentId>-<YYYY-MM-DD>` (one a day) |
  | Plan cancelled | `plan-cancelled-<planId>` |
  | Automatic reminder | `remind-<installmentId>-<kind>` (kind `before-3`, `today`, `overdue-1`…) |
  | Installment receipt | `receipt-<transactionId>` |
  | Card declined | `charge-failed-<transactionId>` |
  | Plan paid in full | `plan-completed-<planId>`, `merchant-plan-completed-<planId>` |
  | Payment overdue (store) | `merchant-overdue-<installmentId>` |
  | Plan defaulted (store) | `merchant-defaulted-<planId>-<first overdue sequence>` |
  | Card expiring | `card-expiring-<planId>-<authorizationId>` |
  | Portal sign-in code | `portal-code:portal-<first 32 of sha256(email)>:<first 16 of sha256(code)>` |
  | Card changed | `card-changed-<transactionId>` |
  | Refund failed (store) | `refund-failed-<refundId>` |

- **A failed email never fails the request.** The request only queues the message. If the
  provider is down, the job marks the row `failed`, and the queue tries again later. Without
  Redis (tests) the job runs at once, and a failure is logged but not retried.
- **Every message is recorded**, so support can answer "did the customer get the email?".
- **`planId`** (optional) links a message to a plan, so later screens can list the emails sent
  about a plan.

## 3. services/templates.ts

Each template is a function `(data) → { subject, html, text }` built by `email(subject,
paragraphs, cta?, footer?)`.

| Template | Data | Subject |
|---|---|---|
| `merchant_verify_email` | name, email, businessName, link | Confirm your email for PennyVault |
| `merchant_reset_password` | name, link | Reset your PennyVault password |
| `merchant_invite` | inviterName, businessName, name, role, link | `<inviter> invited you to <business> on PennyVault` |
| `customer_otp` | name, store, code | `<code> is your PennyVault code` |
| `customer_payment_reminder` | name, store, item, amount, sequence, tenure, date, when, overdue, card, remaining, contact, link | `Reminder: <amount> due <when> for <item>` (chapters 14, 15). A "Pay" button when there is a link and no card |
| `customer_payment_overdue` | name, store, item, amount, sequence, tenure, date, days, lateFee, remaining, contact, link | `Overdue: <amount> for <item>` (chapter 15) |
| `customer_charge_failed` | name, store, item, amount, sequence, tenure, card, reason, retry, contact, link | `Your payment of <amount> didn't go through` (chapter 15) |
| `customer_plan_completed` | name, store, item, total, release, contact, link, payoff | `Paid in full: <item>` (chapter 15). `payoff` adds the early payoff line (chapter 16) |
| `customer_portal_code` | name, code | `<code> is your PennyVault sign-in code` (chapter 16) |
| `customer_card_changed` | name, store, item, card, contact, link | `Your card for <item> was changed` (chapter 16): says the check payment is refunded |
| `customer_card_expiring` | name, store, item, card, expiry, last, contact, link | `Your card for <item> expires before your plan ends` (chapter 15) |
| `merchant_plan_overdue` | test, store, customer, customerEmail, item, amount, sequence, tenure, date, grace, link | `[TEST] Payment overdue: <customer>, <item>` (chapter 15) |
| `merchant_plan_defaulted` | test, store, customer, customerEmail, item, days, grace, owed, link | `[TEST] Plan defaulted: <customer>, <item>` (chapter 15) |
| `merchant_plan_completed` | test, store, customer, item, total, release, link, payoff | `[TEST] Paid in full: <customer>, <item>` (chapter 15), with "Paid off early" when `payoff` is set |
| `merchant_refund_failed` | test, store, customer, amount, reference, link | `[TEST] A refund of <amount> failed` (chapter 15) |
| `merchant_review_approved` | name, store, link, fee | `<store> is approved for live payments` (chapter 18) |
| `merchant_review_rejected` | name, store, reason, link | `<store> needs a few changes before going live` (chapter 18) |
| `merchant_suspended` | name, store, reason | `<store> has been suspended on PennyVault` (chapter 18) |
| `merchant_reactivated` | name, store, link | `<store> is active again on PennyVault` (chapter 18) |
| `ops_review_request` | store, email, industry, domains, link | `Review request: <store>`, to `OPS_EMAIL` (chapter 18) |
| `ops_alert` | title, summary, lines, link | `[PennyVault alert] <title>`, to `OPS_EMAIL` (reconciliation, chapter 18) |
| `customer_refund` | name, store, item, amount, reference | Buyer: a payment was refunded from the staff console (chapter 24) |
| `merchant_security_notice` | name, what, link | Merchant user: support changed their sign-in (chapter 24) |
| `admin_invite` | name, inviter, role, link | New staff member: set your password and authenticator (chapter 24) |
| `customer_plan_cancelled` | name, store, item, reason, refund, paid, contact | `Your installment plan for <item> was cancelled` (chapter 14) |

Rules for templates:
- **Every value is HTML-escaped** (`esc`). Data such as a business name comes from users, and
  unescaped it could inject HTML into the email.
- Always send a **plain-text version** too: some email apps show only text, and spam filters
  prefer emails that have both.
- Layout uses **tables and inline styles**, because many email apps ignore `<style>` blocks
  and modern CSS.
- Two footers: `MERCHANT_FOOTER` for merchant emails, `BUYER_FOOTER` for buyers ("You received
  this because this email was entered at a checkout").
- Putting the code in the **subject** lets buyers read it from the notification without opening
  the email.

### Adding a template

1. Add a function to `templates` in `templates.ts`.
2. Call `notify({ ..., template: 'your_new_template', data: {...}, dedupeKey: '...' })`.
3. The `Template` type updates by itself, so TypeScript checks the name.
4. Add a test that renders it.

## 4. Resend set-up for real emails

1. Get an API key (chapter 02) and set `RESEND_API_KEY` in `.env`.
2. Verify your sending domain in Resend (DNS records: SPF, DKIM), then set `EMAIL_FROM`.
3. Restart the API. Emails now really send; `Notification.providerId` holds Resend's message id.

Until the domain is verified, Resend only delivers to your own address.

## 5. SMS

`Channel.SMS` and the `sms_enabled` flag exist, but sending is not wired up yet: `notify` marks
SMS as failed with "Only email is wired up so far". An SMS provider (for example Termii) is added
later; reminders are email only. The portal already stores each buyer's choice (`remindSms`,
chapter 16), ready for when SMS is wired up.

## Check

Start a checkout in test mode (chapter 19). The API terminal shows:
```
📧 [DEV] Email not really sent (RESEND_API_KEY is empty)  to: "ada.buyer@example.com" subject: "482913 is your PennyVault code"
```
In Prisma Studio, the `Notification` table has the row with status `sent` and `providerId` null.
