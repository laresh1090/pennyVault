# 06. The Express app, middleware and health check

At the end of this chapter the API starts, answers `GET /health`, and every error comes back in
the standard JSON format.

Full files: [src/app.ts](appendix/backend/src/app.ts.md), [src/server.ts](appendix/backend/src/server.ts.md),
[middleware/error.ts](appendix/backend/src/middleware/error.ts.md), [middleware/csrf.ts](appendix/backend/src/middleware/csrf.ts.md),
[middleware/auth.ts](appendix/backend/src/middleware/auth.ts.md), [routes/health.ts](appendix/backend/src/routes/health.ts.md).

---

## 1. Why app.ts and server.ts are separate

- **`app.ts`** exports `buildApp()`, which builds and returns the Express app **without**
  starting it.
- **`server.ts`** calls `buildApp()` and `app.listen(...)`.

Tests import `buildApp()` and send requests with supertest. No port is opened, so many test
files can run without clashing.

## 2. src/app.ts, line by line

```ts
export function buildApp() {
  const app = express();

  app.set('trust proxy', 1);
```
In production the API sits behind a load balancer, and locally behind the Next.js `/api`
rewrite. Both forward the visitor's real IP in `X-Forwarded-For`. `trust proxy 1` makes
`req.ip` read it, so rate limits and audit logs see the real visitor, not the proxy.

```ts
  app.disable('x-powered-by');
```
Do not announce "Express" to attackers.

```ts
  app.set('json replacer', (_key, value) => (typeof value === 'bigint' ? value.toString() : value));
```
`res.json()` cannot handle BigInt by default (it throws). This sends every BigInt as a
**string**, which is our API money format: `"priceKobo": "125000000"`.

```ts
  app.use(helmet());
  app.use(pinoHttp({
    logger,
    genReqId: (req) => (req.headers['x-request-id'] as string) || randomUUID(),
    autoLogging: { ignore: (req) => req.url === '/health' },
  }));
```
Security headers; one log line per request with a request id (reused if a proxy sent one).
Health checks are not logged, because uptime monitors call them every few seconds.

```ts
  // ⚠️ The Paystack webhook MUST stay HERE, before express.json(): its signature is checked
  // against the raw, unparsed body.
  app.use('/webhooks/paystack', paystackWebhookRouter);

  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
```
Remember the warning: Paystack signs the **exact bytes** it sends. After `express.json()` has
parsed them, those bytes are gone (chapter 12).

```ts
  app.use('/health', healthRouter);

  const merchantCors = cors({ origin: config.MERCHANT_APP_URL, credentials: true });
  app.use('/v1/auth', merchantCors, requireJson, authRouter);
  app.use('/v1/merchant', merchantCors, requireJson, requireMerchant,
          merchantSettingsRouter, merchantProductsRouter, merchantCatalogRouter);

  // since M10 (chapter 18): the staff console, its own cookie and optional IP allowlist
  app.use('/v1/admin', adminIpAllowlist, cors({ origin: config.ADMIN_APP_URL, credentials: true }), requireJson, adminRouter);

  app.use('/v1/widget', widgetRouter);
  app.use('/v1/checkout', checkoutRouter);
  app.use('/v1/checkout', checkoutFlowRouter);
  // Development only: the mock pay page (answers 404 unless PAYSTACK_MOCK=true).
  app.use('/v1/sandbox', sandboxRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
```

| Prefix | Who calls it | Protection |
|---|---|---|
| `/health` | Hosting platform, uptime monitor | none |
| `/v1/auth/*` | Dashboard (login, sign-up...) | CORS for the dashboard, JSON only |
| `/v1/merchant/*` | Dashboard, logged in | CORS, JSON only, **login required** (`requireMerchant`), role checks per route |
| `/v1/widget/*` | `pv.js` on shop websites | Public key + the shop's allowed websites only (own CORS) |
| `/v1/checkout/*` | Widget and the checkout page | Session id, then the emailed code and checkout token |
| `/v1/sandbox/*` | The mock pay page (development) | Only exists when `PAYSTACK_MOCK=true`; 404 otherwise |
| `/webhooks/paystack/:mode` | Paystack's servers | HMAC-SHA512 signature over the raw body (chapter 12) |

One more line at the top of `app.ts` matters: `import './jobs/handlers';`. It registers the
job handlers, so that when there is no Redis the jobs can run inside the API (chapter 12).

**Order matters.** Middleware runs top to bottom. `notFoundHandler` must come after all routes,
and `errorHandler` must be **last**.

Every route is versioned under `/v1/`. If we ever need to break an endpoint, we add `/v2/`
and keep `/v1/` working for shops that have not updated.

## 3. src/server.ts

```ts
const app = buildApp();
const server = app.listen(config.PORT, () => {
  logger.info(`PennyVault API running at ${config.API_URL} (${config.NODE_ENV})`);
  if (!config.REDIS_URL) logger.warn('REDIS_URL is empty: sessions are kept in memory ...');
  if (config.PAYSTACK_MOCK) logger.warn('PAYSTACK_MOCK=true: bank lookups, subaccounts and payments are fake');
  if (!config.REDIS_URL) logger.warn('No Redis: background jobs run inside the API, without retries');
});

server.keepAliveTimeout = 65_000;   // see below
server.headersTimeout = 66_000;

// Development convenience: run the job worker in this process (production runs `npm run worker`).
const workers = config.WORKER_IN_API && config.REDIS_URL ? startWorkers() : [];

async function shutdown(signal: string) {
  logger.info(`${signal} received, shutting down`);
  server.close(async () => {          // stop taking new requests, finish current ones
    await Promise.all(workers.map((w) => w.close()));   // let running jobs finish
    await closeQueues();
    await db.$disconnect();
    redis.disconnect();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();   // give up after 10 s
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));   // sent by hosting platforms on deploy
process.on('SIGINT', () => void shutdown('SIGINT'));     // Ctrl+C
```
A **graceful shutdown** means a deploy never cuts a payment request in half.

**Why `keepAliveTimeout = 65_000`?** The API always sits behind a proxy (the Next.js `/api`
rewrite locally, a load balancer in production). Proxies keep idle connections open and reuse
them. Node closes an idle connection after **5 seconds** by default. If the proxy reuses a
connection at the exact moment Node closes it, the request fails with `ECONNRESET` and the
browser sees "PennyVault is not reachable". Load balancers usually keep idle connections for
60 seconds, so we keep ours a little longer (65 s). `headersTimeout` must be larger than
`keepAliveTimeout`, so it is 66 s.

## 4. middleware/error.ts: one error format everywhere

```ts
export const notFoundHandler = (_req, res) => {
  res.status(404).json({ error: { code: 'not_found', message: 'This endpoint does not exist.' } });
};

export const errorHandler = (err, req, res, _next) => {
  if (err instanceof ZodError) {          // validation failed
    res.status(400).json({ error: { code: 'invalid_input', message: 'Some fields are missing or invalid.',
                                    details: err.flatten().fieldErrors } });
    return;
  }
  if (err instanceof AppError) {          // an error we threw on purpose
    if (err.status >= 500) logger.error({ err, path: req.path }, err.message);
    res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    return;
  }
  if (err?.type === 'entity.parse.failed') {   // body is not valid JSON
    res.status(400).json({ error: { code: 'invalid_json', message: 'The request body is not valid JSON.' } });
    return;
  }
  logger.error({ err, path: req.path }, 'Unhandled error');   // a bug
  res.status(500).json({ error: { code: 'server_error', message: 'Something went wrong on our side. Please try again.' } });
};
```

- A zod failure gives the frontend `details` per field, for example
  `{ "email": ["Enter a valid email address"] }`, so it can show each message next to its field.
- **Unknown errors never leak details** (stack traces, SQL) to the client. They are logged
  instead.
- Because this is **Express 5**, a route can simply `throw` (or let an `await` reject), and the
  error arrives here. You never write `try/catch` just to call `next(err)`.

Every error the API sends looks like:
```json
{ "error": { "code": "email_taken", "message": "An account with this email already exists. Try signing in.", "details": null } }
```

## 5. middleware/csrf.ts: requireJson

```ts
export const requireJson = (req, _res, next) => {
  if (WRITE_METHODS.has(req.method) && !req.is('application/json')) {
    throw new AppError(415, 'json_required', 'Send requests with Content-Type: application/json.');
  }
  next();
};
```

**The danger (CSRF):** if you are logged in to PennyVault and visit an evil site, that site can
submit a hidden HTML form to our API, and your browser attaches your cookie.

**The defence, in three layers:**
1. Cookies are `SameSite=Lax`: browsers do not send them on cross-site POSTs.
2. Writes must be JSON. An HTML form **cannot** send `Content-Type: application/json`.
3. A script on another site *can* try to send JSON, but that triggers a CORS **preflight**,
   and CORS only allows `MERCHANT_APP_URL`.

## 6. middleware/auth.ts: requireMerchant and roles

```ts
export const requireMerchant = async (req, _res, next) => {
  const session = await getSession(req, 'merchant');           // pv_m cookie → Redis
  if (!session) throw unauthorized();
  const user = await db.merchantUser.findUnique({ where: { id: session.userId }, include: { merchant: true } });
  if (!user || !user.active) throw unauthorized();
  if (user.merchant.status === 'SUSPENDED') throw forbidden('This business account is suspended...');

  // Which mode is the dashboard looking at? Header "X-PV-Mode: live" or ?mode=live. Default test.
  const requested = String(req.header('x-pv-mode') ?? req.query.mode ?? 'test').toLowerCase();
  const mode = requested === 'live' ? 'LIVE' : 'TEST';
  if (mode === 'LIVE' && !user.merchant.liveEnabled) throw forbidden('Live mode is not enabled...');

  req.user = plainUser; req.merchant = merchant; req.mode = mode; req.sessionToken = session.token;
  next();
};
```

The file also tells TypeScript about these extra fields with `declare global { namespace
Express { interface Request { user?; merchant?; mode?; sessionToken? } } }`.

**Roles.** `can(permission)` checks the user's role:

| Permission | Roles allowed | Used for |
|---|---|---|
| `read` | everyone | Viewing anything |
| `settings` | OWNER, ADMIN | Profile, rules, catalog |
| `bank` | OWNER | Payout account (money goes there, so owner only) |
| `developer` | OWNER, ADMIN, DEVELOPER | Keys, allowed websites |
| `team` | OWNER, ADMIN | Team members (later) |
| `plans_write` | OWNER, ADMIN, SUPPORT | Remind, release the item, notes (chapter 14) |
| `plans_cancel` | OWNER, ADMIN, FINANCE | Cancel a plan, with a refund (chapter 14) |
| `finance` | OWNER, ADMIN, FINANCE | Payouts, reports (later) |

In a route:
```ts
r.put('/profile', can('settings'), async (req, res) => {
  const { merchant, user, mode } = merchantCtx(req);   // typed, never undefined
  ...
});
```
`merchantCtx(req)` saves you from writing `req.merchant!` everywhere.

**Always scope queries to the merchant.** A merchant must never see another merchant's data:
```ts
db.product.findFirst({ where: { id, merchantId: merchant.id } })   // ✅
db.product.findUnique({ where: { id } })                           // ❌ any merchant's item
```

For data that also belongs to a mode (plans, payments), `scope(req)` returns
`{ merchantId, mode }` and the query filters by both (chapter 14, section 1).

## 7. routes/health.ts

```ts
healthRouter.get('/', async (_req, res) => {
  const checks = { database: false, redis: false };
  try { await db.$queryRaw`SELECT 1`; checks.database = true; } catch {}
  try { checks.redis = (await redis.ping()) === 'PONG'; } catch {}
  const ok = checks.database && checks.redis;
  res.status(ok ? 200 : 503).json({ ok, ...checks, time: new Date().toISOString() });
});
```
Hosting platforms call this to decide whether the server is healthy. `503` tells them to stop
sending traffic.

## Check

At this point the routers imported by `app.ts` do not exist yet. Either comment out those imports
and `app.use` lines for now, or build chapters 07 to 11 first and come back. Then:

```bash
npm run dev
```
You should see:
```
INFO: PennyVault API running at http://localhost:4000 (development)
```
In another terminal:
```bash
curl http://localhost:4000/health
# {"ok":true,"database":true,"redis":true,"time":"..."}

curl http://localhost:4000/nope
# {"error":{"code":"not_found","message":"This endpoint does not exist."}}
```
If `database` is `false`, check `DATABASE_URL` and that Postgres is running. If `redis` is
`false`, check Redis or empty `REDIS_URL` (chapter 21).
