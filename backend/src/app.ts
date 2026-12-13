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
import { merchantCatalogRouter } from './routes/merchant/catalog';
import { checkoutRouter, widgetRouter } from './routes/public/widget';
import { checkoutFlowRouter } from './routes/public/checkout-flow';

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
      autoLogging: { ignore: (req) => req.url === '/health' },
    }),
  );

  // ⚠️ The Paystack webhook route MUST be added HERE, before express.json(),
  // because it needs the raw, unparsed body to check the signature.

  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.use('/health', healthRouter);

  // Merchant dashboard (cookie login). Locally the frontend calls us through its /api rewrite
  // (same origin, so CORS doesn't apply); CORS here covers a dashboard on its own subdomain.
  const merchantCors = cors({ origin: config.MERCHANT_APP_URL, credentials: true });
  app.use('/v1/auth', merchantCors, requireJson, authRouter);
  app.use('/v1/merchant', merchantCors, requireJson, requireMerchant, merchantSettingsRouter, merchantProductsRouter, merchantCatalogRouter);

  // Public: the script tag on merchants' websites, and the checkout page. Their own CORS (allowed websites only).
  app.use('/v1/widget', widgetRouter);
  app.use('/v1/checkout', checkoutRouter);
  app.use('/v1/checkout', checkoutFlowRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
