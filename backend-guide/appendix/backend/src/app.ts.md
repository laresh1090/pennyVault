# backend/src/app.ts

Copy this file to `project/backend/src/app.ts`. 111 lines. Generated from the real code: do not edit here.

```ts
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import pinoHttp from 'pino-http';
import { randomUUID } from 'node:crypto';
import { config } from './config';
import { logger } from './logger';
import { errorHandler, notFoundHandler } from './middleware/error';
import { requireJson } from './middleware/csrf';
import { requireMerchant } from './middleware/auth';
import { healthRouter } from './routes/health';
import { authRouter } from './routes/auth';
import { merchantSettingsRouter } from './routes/merchant/settings';
import { merchantProductsRouter } from './routes/merchant/products';
import { merchantAffiliatesRouter } from './routes/merchant/affiliates';
import { merchantCatalogRouter } from './routes/merchant/catalog';
import { merchantPlansRouter } from './routes/merchant/plans';
import { merchantCustomersRouter } from './routes/merchant/customers';
import { merchantSandboxRouter } from './routes/merchant/sandbox';
import { checkoutRouter, widgetRouter } from './routes/public/widget';
import { checkoutFlowRouter } from './routes/public/checkout-flow';
import { sandboxRouter } from './routes/public/sandbox';
import { payRouter } from './routes/public/pay';
import { portalRouter } from './routes/public/portal';
import { joinRouter } from './routes/public/join';
import { partnersRouter } from './routes/public/partners';
import { paystackWebhookRouter } from './routes/webhooks/paystack';
import { merchantWebhooksRouter } from './routes/merchant/webhooks';
import { serverApiRouter } from './routes/api/server';
import { serverAffiliatesRouter } from './routes/api/affiliates';
import { shortLinkRouter } from './routes/public/short-links';
import { adminRouter } from './routes/admin/admin';
import { adminIpAllowlist } from './middleware/admin';
import './jobs/handlers'; // so queued jobs can also run inline (no Redis)

export function buildApp() {
  const app = express();

  app.set('trust proxy', 1); // behind a load balancer / the Next.js rewrite; makes req.ip the real visitor IP
  app.disable('x-powered-by');
  // res.json() can't handle BigInt by default; send BigInt as a string
  app.set('json replacer', (_key: string, value: unknown) => (typeof value === 'bigint' ? value.toString() : value));

  app.use(helmet());
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req.headers['x-request-id'] as string) || randomUUID(),
      autoLogging: { ignore: (req) => req.url === '/health' || req.url === '/health/worker' },
    }),
  );

  // ⚠️ The Paystack webhook MUST stay HERE, before express.json(): its signature is checked
  // against the raw, unparsed body.
  app.use('/webhooks/paystack', paystackWebhookRouter);

  // a CSV of partners (Affiliates import) can be bigger than any other request
  app.use('/v1/merchant/affiliates/import', express.json({ limit: '2mb' }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.use('/health', healthRouter);

  // Merchant dashboard (cookie login). Locally the frontend calls us through its /api rewrite
  // (same origin, so CORS doesn't apply); CORS here covers a dashboard on its own subdomain.
  const merchantCors = cors({ origin: config.MERCHANT_APP_URL, credentials: true });
  app.use('/v1/auth', merchantCors, requireJson, authRouter);
  app.use(
    '/v1/merchant',
    merchantCors,
    requireJson,
    requireMerchant,
    merchantSettingsRouter,
    merchantProductsRouter,
    merchantAffiliatesRouter,
    merchantCatalogRouter,
    merchantPlansRouter,
    merchantCustomersRouter,
    merchantSandboxRouter,
    merchantWebhooksRouter,
  );

  // PennyVault staff console (its own cookie, 2FA at every sign-in, optional IP allowlist).
  app.use('/v1/admin', adminIpAllowlist, cors({ origin: config.ADMIN_APP_URL, credentials: true }), requireJson, adminRouter);

  // Public: the script tag on merchants' websites, and the checkout page. Their own CORS (allowed websites only).
  app.use('/v1/widget', widgetRouter);
  app.use('/v1/checkout', checkoutRouter);
  app.use('/v1/checkout', checkoutFlowRouter);
  // Pay links from emails (signed token).
  app.use('/v1/pay', payRouter);
  // Customer portal (Bearer token, called through the checkout site's /api rewrite).
  app.use('/v1/portal', requireJson, portalRouter);
  // Affiliates' join page /join/<store> (called through the checkout site's /api rewrite).
  app.use('/v1/join', requireJson, joinRouter);
  // The partner portal /partners (Bearer token, called through the checkout site's /api rewrite).
  app.use('/v1/partners', requireJson, partnersRouter);
  // Affiliates' short links /r/<store>/<code> (the checkout site forwards them here): count, then redirect.
  app.use('/v1/r', shortLinkRouter);
  // Development only: the mock pay page (answers 404 unless PAYSTACK_MOCK=true).
  app.use('/v1/sandbox', sandboxRouter);
  // The merchant server API (secret key, no cookies, so no JSON-only rule). Last: its routes are
  // /v1/sessions, /v1/plans, /v1/referrals and /v1/affiliates.
  app.use('/v1', serverApiRouter, serverAffiliatesRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
```
