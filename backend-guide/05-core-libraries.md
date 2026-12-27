# 05. Core libraries (`src/logger.ts`, `src/redis.ts`, `src/lib/`)

These are the small tools everything else is built on. Build them in the order below, because
later files import earlier ones. Copy each file from the appendix, then read its section here.

| Order | File | One-line purpose |
|---|---|---|
| 1 | `src/logger.ts` | Logging that hides secrets |
| 2 | `src/redis.ts` | Redis client, or an in-memory fake |
| 3 | `lib/errors.ts` | Errors with an HTTP status and a code |
| 4 | `lib/crypto.ts` | Encryption, hashing, random tokens, references |
| 5 | `lib/money.ts` | Exact money maths |
| 6 | `lib/dates.ts` | Calendar days and due dates |
| 7 | `lib/format.ts` | Money and dates as words |
| 8 | `lib/geo.ts` | Countries and currencies |
| 9 | `lib/validate.ts` | Shared zod rules, phone numbers, websites |
| 10 | `lib/ratelimit.ts` | Limit how often something can be done |
| 11 | `lib/sessions.ts` | Logins stored in Redis |
| 12 | `lib/tokens.ts` | One-time links (verify email, reset password, invite) |
| 13 | `lib/flags.ts` | Feature on/off switches |
| 14 | `lib/audit.ts` | Write to the audit log |
| 15 | `lib/email.ts` | Send email through Resend |
| 16 | `lib/page-url.ts` | One canonical form for product page URLs |

`lib/paystack.ts` is in chapter 08 and `lib/safe-fetch.ts` in chapter 09.

---

## 1. src/logger.ts

```ts
export const logger = pino({
  level: config.NODE_ENV === 'test' ? 'silent' : 'info',
  redact: {
    paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]',
            '*.password', '*.code', '*.secretKey'],
    censor: '[hidden]',
  },
  transport: config.NODE_ENV === 'development' ? { target: 'pino-pretty', options: { colorize: true } } : undefined,
});
```

- Tests are silent, so test output stays readable.
- **`redact`** replaces those fields with `[hidden]` before anything is written. Passwords,
  login cookies and codes must never appear in logs, because logs are often copied into
  support tickets and chat.
- In development, `pino-pretty` prints readable coloured lines. In production, logs are JSON
  (one object per line), which log services can search.

Use it like this. Put the data object first and the message second:
```ts
logger.info({ merchantId, url }, 'discovery: page not read');
logger.error({ err }, 'Audit log write failed');
```

## 2. src/redis.ts

```ts
export function createRedis(): Redis {
  if (!config.REDIS_URL) {
    const RedisMock = require('ioredis-mock') as typeof Redis;
    return new RedisMock();                       // in-memory imitation
  }
  const client = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  client.on('error', (err) => console.error('[redis]', err.message));
  return client;
}
export const redis = createRedis();
```

- With `REDIS_URL` empty (allowed only outside production, see `config.ts`) we use `ioredis-mock`,
  which behaves like Redis but lives in memory. The integration tests always use it.
- `maxRetriesPerRequest: null` is required by **BullMQ** (the job queue, chapter 12). BullMQ makes its own connections with this setting.
- The `error` listener stops a lost Redis connection from crashing the process. ioredis
  reconnects by itself.

**What we keep in Redis** (key patterns, useful when debugging with `redis-cli`):

| Key | Holds | Expires |
|---|---|---|
| `sess:<sha256(token)>` | A login session | 7 days (merchant), 8 h (admin), 1 day (customer) |
| `sess-owner:<kind>:<id>` | Set of a person's session hashes (for "log out everywhere") | with the sessions |
| `rl:<name>:<who>` | Rate-limit counter | the limit's window |
| `tok:<purpose>:<code>` | One-time link data | 1 h to 7 days |
| `totp-setup:<userId>` | 2FA secret during setup | 10 min |
| `paystack:banks` | Cached bank list | 24 h |
| `otp:co:<sessionId>` / `otp:co:cool:<sessionId>` | Checkout code (HMAC) / resend cooldown | 10 min / 30 s |
| `disc:lock:*`, `disc:none:*`, `disc:import:*` | Website discovery locks, "no product here", import progress | 20 s / 10 min / 1 h |

## 3. lib/errors.ts

```ts
export class AppError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); }
}
export const badRequest   = (code, message, details?) => new AppError(400, code, message, details);
export const unauthorized = (message = 'Please sign in.') => new AppError(401, 'unauthorized', message);
export const forbidden    = (message = 'You do not have permission to do this.') => new AppError(403, 'forbidden', message);
export const notFound     = (what = 'Item') => new AppError(404, 'not_found', `${what} not found.`);
export const conflict     = (code, message) => new AppError(409, code, message);
export const tooMany      = (message = 'Too many attempts...') => new AppError(429, 'rate_limited', message);
```

In a route you simply `throw`:
```ts
if (!item) throw notFound('Catalog item');        // → 404 {"error":{"code":"not_found","message":"Catalog item not found."}}
```
The error handler (chapter 06) turns it into JSON. **Messages are shown to users**, so write
them as plain, polite sentences that say what to do next.

## 4. lib/crypto.ts

| Function | What it does | Used for |
|---|---|---|
| `encrypt(plain)` / `decrypt(payload)` | AES-256-GCM with `ENCRYPTION_KEY`. Output `"iv.tag.ciphertext"` in base64 | 2FA secrets, saved card tokens |
| `sha256(value)` | Hex SHA-256 | Session tokens, API secret keys, checkout tokens |
| `hmacSha256(secret, value)` | Hex HMAC-SHA256 | Checkout codes (with `TOKEN_SECRET`) |
| `safeEqual(a, b)` | Compare in constant time | Comparing hashes (stops timing attacks) |
| `randomToken(bytes=32)` | Random base64url text | Session tokens, checkout tokens |
| `randomString(n)` | Random letters + digits | API keys, link tokens |
| `randomDigits(n)` | Random digits | 6-digit codes |
| `newReference(kind)` | `pv_<kind>_<time36><10 random>` | Payment references |

Why each choice:
- **AES-256-GCM** both hides the data and detects tampering. Decrypting a modified value
  throws. A new random **IV** (12 bytes) is used every time, so encrypting the same text twice
  gives different results.
- **Why hash tokens before storing them?** If someone copied the Redis or Postgres data, they
  would only have hashes. They could not log in as anyone.
- **`safeEqual`**: a normal `===` stops at the first different character, and the time that
  takes can leak information. `timingSafeEqual` always takes the same time.
- **`crypto.randomInt`**, not `Math.random()`: `Math.random` is predictable and must never be
  used for anything secret.
- **References start with `pv_`** so reconciliation can tell PennyVault payments apart from
  anything else on the Paystack account. Kinds: `fi` first installment, `in` installment, `po`
  payoff, `cc` card check, `sb` (reserved).

## 5. lib/money.ts (100% test coverage required)

The money rules: amounts are `bigint` minor units, rates are basis points, and **splitting never
loses or invents a kobo**.

```ts
export const BPS = 10_000n;

// amount × bps / 10,000, rounded half up
percentOf(100_000n, 150)       // 1_500n  (1.5% of ₦1,000 = ₦15)

// rounded UP: used for minimums, so we never ask for less than the rule
percentOfCeil(1_001n, 2_000)   // 201n  (20% of 1,001 = 200.2 → 201)

// split into near-equal parts; extra kobo go to the EARLIEST parts
splitEvenly(1_000n, 3)         // [334n, 333n, 333n]   sum = 1,000 exactly

// schedule with an optional bigger first payment
buildSchedule(1_000n, 3)         // [334n, 333n, 333n]
buildSchedule(1_000n, 3, 500n)   // [500n, 250n, 250n]
```

How rounding half up works with integers: `(amount * bps + 5_000) / 10_000`. BigInt division
throws away the remainder, so adding half the divisor first rounds to the nearest whole number.

**Fees:**
```ts
pvFee(amount, { pvFeeBps: 150, pvFeeCapKobo: 2_000_00n })  // 1.5%, at most ₦2,000
estimatePaystackFee(amount, 'NGN')                         // 1.5% + ₦100 (no ₦100 under ₦2,500), max ₦2,000
feeIsAffordable(amount, fee, 'NGN')                        // fee <= amount − Paystack's fee?
```
`estimatePaystackFee` is **only an estimate** for display and safety checks. The real fee comes
from Paystack's answer when a payment succeeds (M5). Check https://paystack.com/pricing before
launch: if Paystack changes its prices, update `PAYSTACK_PRICING`. Currencies without an entry
use a deliberately high estimate (3.9%), so the checks stay safe.

`MoneyError` is thrown for programming mistakes (negative amount, zero parts). It is never shown
to customers.

## 6. lib/dates.ts (100% test coverage required)

A due date is a **calendar day**, not a moment in time. We represent a day as a `Date` at
00:00 UTC, which is exactly how Prisma reads and writes `@db.Date` columns.

```ts
day(2027, 1, 31)                         // 2027-01-31
parseDay('2027-02-30')                   // throws: Not a real date
formatDay(day(2027, 1, 31))              // "2027-01-31"
today()                                  // today's date IN LAGOS (Africa/Lagos)
addDays(d, 3)
daysBetween(a, b)                        // whole days, negative if b is earlier
addMonthsClamped(day(2027,1,31), 1)      // 2027-02-28  (clamped to the month's last day)
addMonthsClamped(day(2027,1,31), 2)      // 2027-03-31  (back to the 31st)
dueDates(day(2027,1,31), 4)              // Jan 31, Feb 28, Mar 31, Apr 30
```

Why these choices:
- **"Today" is worked out in Lagos time.** A payment at 00:30 in Lagos is still 23:30 the day
  before in UTC. Using UTC would put it on the wrong day.
- **Months are always counted from the original date**, not from the previous result.
  Otherwise Jan 31 → Feb 28 → Mar 28 → Apr 28, and the customer would drift away from the 31st.
- Installment 1 is due on the start day (paid at checkout). Installment *k* is due *k−1*
  months later.

## 7. lib/format.ts

Turns numbers into words for customers (agreement text, emails). Pure functions.

```ts
formatMoney(125000050n, 'NGN')     // "₦1,250,000.50"
formatMoney(125000000n, 'NGN')     // "₦1,250,000"   (".00" dropped)
formatBps(250)                     // "2.5%"
formatLongDate('2027-01-13')       // "13 January 2027"
listDays([1, 3])                   // "3 days and 1 day"
```

## 8. lib/geo.ts

Two generated lists: `COUNTRY_CURRENCY` (every country code → its default currency) and
`CURRENCIES` (every ISO 4217 currency a merchant can pick). Sign-up uses them to validate the
country and currency. The frontend has a copy at `frontend/lib/geo.ts`. **Keep the two in step.**

## 9. lib/validate.ts

Shared zod rules, so every route validates the same way:

```ts
emailSchema     // trimmed, lower-cased, valid email, max 200
passwordSchema  // 10 to 200 characters
nameSchema      // trimmed, 1 to 100 characters
modeParam       // 'test' | 'live' → 'TEST' | 'LIVE'
PRODUCTS        // ['installments', 'affiliates', 'harjota']
minorUnits      // money from a request: "35000000" or 35000000 → 35000000n (BigInt)
```

**`normalizeNgPhone(input)`** turns Nigerian numbers into one format, `234XXXXXXXXXX` (13
digits, no `+`):

| Input | Output |
|---|---|
| `08031234567` | `2348031234567` |
| `+234 803 123 4567` | `2348031234567` |
| `8031234567` | `2348031234567` |
| `12345` | `null` (invalid) |

**`normalizeOrigin(input)`** turns what a merchant types as their website into a browser
**origin** (scheme + host + port), the exact form browsers send in the `Origin` header:

| Input | Output |
|---|---|
| `shop.com` | `https://shop.com` |
| `www.shop.com/products/tv` | `https://www.shop.com` |
| `http://localhost:5600` | `http://localhost:5600` |
| `http://shop.com` | `null` (plain http only allowed for localhost) |
| `not a site` | `null` |

`isLocalOrigin(origin)` is true for localhost addresses (the dashboard warns that those only
work for testing).

## 10. lib/ratelimit.ts

```ts
export async function rateLimit(key: string, limit: number, windowSeconds: number) {
  const k = `rl:${key}`;
  const count = await redis.incr(k);                 // add 1 (creates the key at 1)
  if (count === 1) await redis.expire(k, windowSeconds);  // start the window on first use
  if (count > limit) throw tooMany();                // 429
}
```

This is a **fixed window** counter: the first call starts a timer, and after `limit` calls
everything is refused until the timer runs out. Use it in a route:
```ts
await rateLimit(`login:${body.email}`, 10, 15 * 60);   // 10 tries per email per 15 minutes
```
Limit by **who is attacked** (the email) **and** by **who attacks** (the IP), as login does.
`resetRateLimit(key)` clears a counter (after a successful login). `limitByIp(name, limit,
window)` is the middleware version.

## 11. lib/sessions.ts: logins

A session is a random token. The browser (or app) holds the token; Redis holds
`sess:<sha256(token)>` → `{ kind, userId }`.

| Kind | How the token travels | Lifetime |
|---|---|---|
| `merchant` | Cookie `pv_m` | 7 days |
| `admin` | Cookie `pv_a` | 8 hours |
| `customer` | Header `Authorization: Bearer <token>` | 1 day |

Cookie settings and why:
```ts
{ httpOnly: true,          // JavaScript in the page can't read it (stops theft through XSS)
  secure: isProd,          // HTTPS only in production
  sameSite: 'lax',         // not sent on cross-site POSTs (CSRF protection)
  domain: config.COOKIE_DOMAIN || undefined,
  path: '/', maxAge: ... }
```

Functions:
- `createSession(data, res?)`: makes a token, stores the hash, adds it to the owner's set,
  sets the cookie. Returns the token.
- `getSession(req, kind)`: reads the token, looks up its hash, checks the kind matches.
- `updateSession(token, data)`: changes the data but keeps the expiry.
- `destroySession(token, kind, res?)`: logs out one session.
- `destroyAllSessionsFor(kind, id)`: logs a person out **everywhere** (used after a password
  reset). It works because of the `sess-owner:` set.

## 12. lib/tokens.ts: one-time links

```ts
const code = await createLinkToken('reset_password', { userId }, 3600);   // 1 hour
// email the link .../reset-password?token=<code>
const data = await readLinkToken<{ userId: string }>('reset_password', code, true);  // true = use it up
```

- Purposes: `verify_email` (3 days), `reset_password` (1 hour), `invite` (7 days).
- **Consuming** reads and deletes in one Redis `MULTI` (an atomic step), so the same link can
  never be used twice, even by two clicks at the same moment.
- Codes that do not look like a token (`/^[A-Za-z0-9]{8,64}$/`) are refused without even
  asking Redis.

## 13. lib/flags.ts

```ts
if (!(await flag('signups_enabled', true))) throw forbidden('New sign-ups are paused.');
```
Reads the `FeatureFlag` table and caches each answer for 1 minute. The second argument is the
answer when the flag does not exist. `clearFlagCache()` is for tests.

## 14. lib/audit.ts

```ts
await audit({
  actorType: 'MERCHANT_USER', actorId: user.id, merchantId: merchant.id,
  action: 'merchant.bank.update',
  before: { accountLast4: '1234' }, after: { accountLast4: '9876' },
  ip: req.ip,
});
```
**`audit` never throws**: if writing the log fails, the error is logged but the user's action
still succeeds. Name actions `area.thing.verb` (`merchant.catalog.archive`). Never put secrets
or full account numbers in `before`/`after`. Store the last 4 digits only.

## 15. lib/email.ts

```ts
export async function sendEmail(to, subject, html, text): Promise<string | null> {
  if (!client) {   // no RESEND_API_KEY
    logger.info({ to, subject, text }, '📧 [DEV] Email not really sent (RESEND_API_KEY is empty)');
    return null;
  }
  const { data, error } = await client.emails.send({ from: config.EMAIL_FROM, to, subject, html, text });
  if (error) throw new Error(`Email to ${to} failed: ${error.message}`);
  return data?.id ?? null;
}
```
In development, look in the API terminal for `📧 [DEV]`: the text holds the link or code.
Routes do not call this directly. They call `notify()` (chapter 13).

## 16. lib/page-url.ts

`normalizePageUrl(raw)` gives one product page one URL, however the shopper arrived:

```
https://shop.com/products/tv?utm_source=ig&variant=42&b=2&a=1#reviews
→ url: https://shop.com/products/tv?a=1&b=2     variantRef: "42"
```
It removes the `#hash`, tracking parameters (`utm_*`, `fbclid`, `gclid`, ...) and variant
parameters, sorts the rest, and returns the variant (Shopify's `?variant=`) separately. It
refuses non-http(s) URLs, URLs with a username/password, and URLs over 1,000 characters.
Without this step, every Instagram link would create a new catalog item.

## Check

```bash
npm run typecheck     # no errors
```
When you copy the unit tests (chapter 19), `npm run test:unit` should pass for `money` and
`dates`, and `npm run test:coverage` should show 100% for `money.ts` and `dates.ts`.
