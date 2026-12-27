# 07. Merchant accounts (`src/routes/auth.ts`)

At the end of this chapter merchants can sign up, confirm their email, log in and out, reset
their password, turn two-factor login on and off, and accept team invites.

Full files: [routes/auth.ts](appendix/backend/src/routes/auth.ts.md),
[services/views.ts](appendix/backend/src/services/views.ts.md), [services/keys.ts](appendix/backend/src/services/keys.ts.md).

All endpoints are under `/v1/auth`, need `Content-Type: application/json` for writes, and use
the `pv_m` cookie for the session.

---

## 1. Sign up: `POST /v1/auth/signup`

This is called by step 2 of the dashboard's onboarding wizard.

**Body**
```json
{
  "businessName": "Kasa Home & Solar",
  "name": "Ada Owner",
  "email": "ada@kasa.ng",
  "password": "at-least-10-chars",
  "phone": "08031234567",
  "industry": "Electronics",
  "country": "NG",
  "currency": "NGN",
  "products": ["installments", "affiliates"]
}
```
`phone` and `currency` are optional. Without a currency, the country's own currency is used
(`COUNTRY_CURRENCY`). Duplicate products are removed.

**What happens, in order:**

1. Validate the body (zod). Country must be in `COUNTRY_CURRENCY`; currency in `CURRENCIES`;
   at least one product.
2. `rateLimit('signup:<ip>', 5, 3600)`: 5 sign-ups per IP per hour.
3. If the feature flag `signups_enabled` is off → `403`.
4. Email already used → `409 email_taken`.
5. Hash the password with argon2. Make a unique **slug** from the business name
   (`kasa-home-solar`, or `kasa-home-solar-x7k2` if taken).
6. **In one database transaction:**
   - create the `Merchant` (with `pvFeeBps = DEFAULT_PV_FEE_BPS`, the chosen products, and an
     empty `PlanRules` row with the defaults: `rules: { create: {} }`);
   - create the **test API keys** (`issueApiKeys(merchant.id, 'TEST', tx)`);
   - create the `MerchantUser` as `OWNER`.
7. Send the verification email (link valid 3 days).
8. Create the session (sets the `pv_m` cookie), so the user is logged in straight away.
9. Audit `merchant.signup`.
10. Answer `201 { user, merchant }`.

**Why a transaction?** If creating the user failed after the merchant was created, we would have
a business with nobody able to log in. With a transaction, either everything is saved or nothing is.

### Never send raw database rows (services/views.ts)

`publicUser(u)` and `publicMerchant(m)` choose the safe fields. For example, the merchant's bank
appears as `{ bankCode, bankName, accountName, accountNumberLast4 }`, never the full number; the
user shows `twoFactorEnabled: true`, never the secret.

`publicMerchant` also includes **`onboarding`**, which tells the frontend where the sign-up wizard
should resume:
```ts
{
  needsBank,      // true if any product that moves money is on (installments or affiliates)
  bankDone,       // a Paystack test subaccount exists
  setupDone,      // products whose setup step is finished
  pendingSetup,   // products still to set up, in wizard order
  complete,       // (no bank needed, or bank done) and nothing pending
}
```

### API keys at sign-up (services/keys.ts)

```ts
export async function issueApiKeys(merchantId: string, mode: Mode, tx: Tx = db) {
  const publicKey = `pk_${m}_${randomString(24)}`;
  const secretKey = `sk_${m}_${randomString(40)}`;
  await tx.apiKey.updateMany({ where: { merchantId, mode, revokedAt: null }, data: { revokedAt: new Date() } });
  await tx.apiKey.create({ data: { merchantId, mode, publicKey, secretKeyHash: sha256(secretKey), secretLast4: secretKey.slice(-4) } });
  return { publicKey, secretKey };   // the secret is returned ONCE and never stored
}
```
Issuing new keys revokes the old ones for that mode.

## 2. Email verification

- `POST /v1/auth/verify-email { token }`: uses up the link token and sets `emailVerified = true`.
  A bad or used link gives `400 invalid_token`.
- `POST /v1/auth/resend-verification` (logged in): 3 per hour per user. Answers
  `{ ok: true, alreadyVerified: true }` if already done.

The link is `MERCHANT_APP_URL/verify-email?token=...`. Without Resend, copy it from the
terminal log line `📧 [DEV]`.

## 3. Log in: `POST /v1/auth/login`

Body: `{ "email", "password", "totp"? }`.

1. Rate limits: 30 per IP and 10 per email, per 15 minutes.
2. Find the user. **Always run `argon2.verify`**, even when the email does not exist (against a
   throwaway hash). Otherwise "unknown email" would answer faster than "wrong password", and an
   attacker could find out which emails have accounts by timing the answers.
3. Wrong email, wrong password, invite not accepted, or user deactivated → the **same** answer:
   `401 "Email or password is incorrect."`
4. If 2FA is on: no `totp` → `401 totp_required` (the frontend then shows the code box); a wrong
   code → `401`.
5. Success: reset the per-email limit, create the session, record `lastLoginAt`, audit
   `merchant.login`, answer `{ user, merchant }`.

## 4. Log out and "who am I"

- `POST /v1/auth/logout`: destroys the session and clears the cookie. Always `{ ok: true }`.
- `GET /v1/auth/me` (logged in): `{ user, merchant, mode, checklist }`. The **checklist** drives
  the dashboard's "Get started" card:
  ```ts
  { profile, bank, domain, testPlan, submitted, live, readyToSubmit }
  ```
  `readyToSubmit` = profile + bank + domain + at least one test plan.

## 5. Password reset

- `POST /v1/auth/forgot-password { email }`: 5 per IP per hour. If the account exists, emails a
  link valid **1 hour**. **The answer is always the same**
  (`"If that email has an account, we sent a reset link."`), so nobody can use this form to
  find out which emails have accounts.
- `POST /v1/auth/reset-password { token, password }`: uses up the token, saves the new hash,
  marks the email verified (they proved they own it), **logs out every session**
  (`destroyAllSessionsFor`), clears the login rate limit, and audits it.

## 6. Two-factor login (TOTP, authenticator apps)

1. `POST /v1/auth/2fa/setup`: makes a secret, keeps it **encrypted in Redis for 10 minutes**
   (`totp-setup:<userId>`), and returns `{ otpauthUrl, secret }`. The frontend shows
   `otpauthUrl` as a QR code.
2. `POST /v1/auth/2fa/enable { code }`: checks the 6-digit code against the pending secret, then
   saves it (still encrypted) on the user. Audited.
3. `POST /v1/auth/2fa/disable { password, code }`: needs **both** the password and a current
   code. Audited.

Every code check goes through `totpValid(code, secretEnc)` in `lib/totp.ts` (since M10). It
accepts the code before and after the current one (`window: 1`), so a code typed in its last
second, or a phone clock a little off, still works. Staff sign-in uses the same check
(chapter 18).

Why keep the secret in Redis first? So 2FA is only switched on once the user has proved their
app works. Otherwise a mis-scanned QR code would lock them out.

## 7. Team invites: `POST /v1/auth/invite/accept`

Body `{ token, name, password }`. The invite link (valid 7 days) points at a `MerchantUser` with
no password yet. Accepting sets the name and password, marks the email verified, logs them in,
and audits `team.invite_accepted`. *(Sending invites from the dashboard comes with the team page.)*

## 8. Security summary

| Threat | Defence |
|---|---|
| Stolen database | Passwords argon2, sessions stored only as hashes, 2FA secrets encrypted |
| Password guessing | Rate limits per email and per IP; same error for every failure |
| Finding which emails exist | Constant-time login, identical forgot-password answer |
| Stolen session after reset | Every session destroyed on password reset |
| CSRF | SameSite cookie + JSON-only writes + strict CORS |
| XSS stealing the cookie | `httpOnly` cookie |

## Check

With the API running (`npm run dev`), using curl (Git Bash):

```bash
# Sign up (saves the cookie in a file)
curl -i -c cj.txt -H "Content-Type: application/json" \
  -d '{"businessName":"Test Shop","name":"Ada","email":"ada@example.com","password":"Test-Pass-2026!","industry":"Retail","country":"NG","products":["installments"]}' \
  http://localhost:4000/v1/auth/signup
# → HTTP/1.1 201, Set-Cookie: pv_m=...

# Who am I
curl -b cj.txt http://localhost:4000/v1/auth/me
# → {"user":{...},"merchant":{...,"onboarding":{"needsBank":true,"bankDone":false,...}},"mode":"test","checklist":{...}}

# Same email again
# → 409 {"error":{"code":"email_taken",...}}
```
The API terminal shows `📧 [DEV] Email not really sent` with the verification link.
