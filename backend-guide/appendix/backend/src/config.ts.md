# backend/src/config.ts

Copy this file to `project/backend/src/config.ts`. 123 lines. Generated from the real code: do not edit here.

```ts
import 'dotenv/config';
import { z } from 'zod';

const optional = z.string().optional().default('');
const bool = z
  .enum(['true', 'false', ''])
  .optional()
  .transform((v) => v === 'true');

/** "GHS=sk_test_x, KES=sk_test_y" → { GHS: 'sk_test_x', KES: 'sk_test_y' } */
function accountKeys(v: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of v.split(',')) {
    const [c, key] = pair.split('=').map((s) => s?.trim() ?? '');
    if (/^[A-Za-z]{3}$/.test(c) && key) out[c.toUpperCase()] = key;
  }
  return out;
}

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().default(4000),

    API_URL: z.string().url(),
    CHECKOUT_URL: z.string().url(),
    MERCHANT_APP_URL: z.string().url(),
    ADMIN_APP_URL: z.string().url(),
    COOKIE_DOMAIN: optional,

    DATABASE_URL: z.string().min(1),
    // Empty = in-memory store (development/test only). See src/redis.ts.
    REDIS_URL: optional,
    // Development convenience: the API process also runs the background job worker, so you don't
    // need a second terminal for `npm run worker`. Keep false in production (run the worker on its own).
    WORKER_IN_API: bool,

    PAYSTACK_MOCK: bool,
    PAYSTACK_SECRET_KEY_TEST: optional,
    PAYSTACK_SECRET_KEY_LIVE: optional,
    // Currencies the main Paystack account takes (a Nigerian account: NGN, and USD once Paystack approves it).
    PAYSTACK_CURRENCIES: z
      .string()
      .optional()
      .default('NGN')
      .transform((v) => [...new Set(v.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean))]),
    // Paystack accounts in other countries, one per currency: "GHS=sk_test_...,KES=sk_test_..."
    PAYSTACK_ACCOUNTS_TEST: z.string().optional().default('').transform(accountKeys),
    PAYSTACK_ACCOUNTS_LIVE: z.string().optional().default('').transform(accountKeys),

    // SMS to buyers (Termii, termii.com). Empty key = texts are logged, not sent.
    TERMII_API_KEY: optional,
    TERMII_SENDER_ID: z.string().default('PennyVault'),
    TERMII_BASE_URL: z.string().url().default('https://api.ng.termii.com'),
    TERMII_CHANNEL: z.enum(['generic', 'dnd']).default('generic'),

    ENCRYPTION_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, {
      message: 'ENCRYPTION_KEY must be 32 random bytes encoded as base64 (see README.md)',
    }),
    TOKEN_SECRET: z.string().min(32, 'TOKEN_SECRET must be at least 32 characters'),

    RESEND_API_KEY: optional,
    EMAIL_FROM: z.string().default('PennyVault <noreply@pennyvault.com>'),
    // Gets "merchant submitted for review" and alerts (reconciliation problems).
    OPS_EMAIL: z.string().email().default('ops@pennyvault.com'),

    // Admin console: comma-separated IPs allowed to call /v1/admin (empty = any IP; set it in production).
    ADMIN_IP_ALLOWLIST: z
      .string()
      .optional()
      .default('')
      .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean)),

    // Error reporting (sentry.io). Empty = off.
    SENTRY_DSN: optional,

    // Development only: let our server read product pages on localhost (the demo shop). Never in production.
    DISCOVERY_ALLOW_PRIVATE: bool,
    // Development only: let merchant webhooks go to http://localhost (a test server). Never in production.
    WEBHOOKS_ALLOW_PRIVATE: bool,

    DEFAULT_PV_FEE_BPS: z.coerce.number().int().min(0).max(1000).default(500),

    SEED_ADMIN_EMAIL: optional,
    SEED_ADMIN_PASSWORD: optional,
  })
  .superRefine((c, ctx) => {
    if (!c.PAYSTACK_MOCK && !c.PAYSTACK_SECRET_KEY_TEST.startsWith('sk_test_')) {
      ctx.addIssue({
        code: 'custom',
        path: ['PAYSTACK_SECRET_KEY_TEST'],
        message: 'Must be a Paystack TEST secret key (sk_test_...), or set PAYSTACK_MOCK=true while developing',
      });
    }
    for (const [mode, keys] of [['test', c.PAYSTACK_ACCOUNTS_TEST], ['live', c.PAYSTACK_ACCOUNTS_LIVE]] as const) {
      for (const [currency, key] of Object.entries(keys)) {
        if (!key.startsWith(`sk_${mode}_`)) ctx.addIssue({ code: 'custom', path: [`PAYSTACK_ACCOUNTS_${mode.toUpperCase()}`], message: `${currency}: must be a Paystack ${mode} secret key (sk_${mode}_...)` });
      }
    }
    if (c.NODE_ENV === 'production') {
      if (c.PAYSTACK_MOCK) ctx.addIssue({ code: 'custom', path: ['PAYSTACK_MOCK'], message: 'Not allowed in production' });
      if (c.DISCOVERY_ALLOW_PRIVATE) ctx.addIssue({ code: 'custom', path: ['DISCOVERY_ALLOW_PRIVATE'], message: 'Not allowed in production' });
      if (c.WEBHOOKS_ALLOW_PRIVATE) ctx.addIssue({ code: 'custom', path: ['WEBHOOKS_ALLOW_PRIVATE'], message: 'Not allowed in production' });
      if (!c.REDIS_URL) ctx.addIssue({ code: 'custom', path: ['REDIS_URL'], message: 'Required in production' });
      if (c.WORKER_IN_API) ctx.addIssue({ code: 'custom', path: ['WORKER_IN_API'], message: 'Run the worker as its own process in production' });
    }
  });

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  console.error('\n❌ Your .env file has problems:\n');
  for (const [key, problems] of Object.entries(parsed.error.flatten().fieldErrors)) {
    console.error(`  ${key}: ${(problems ?? []).join(', ')}`);
  }
  console.error('\nFix them and start again.\n');
  process.exit(1);
}

export const config = parsed.data;
export const isProd = config.NODE_ENV === 'production';
export const isTest = config.NODE_ENV === 'test';
```
