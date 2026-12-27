# backend/src/middleware/auth.ts

Copy this file to `project/backend/src/middleware/auth.ts`. 75 lines. Generated from the real code: do not edit here.

```ts
import type { Request, RequestHandler } from 'express';
import type { Merchant, MerchantRole, MerchantUser, Mode } from '@prisma/client';
import { db } from '../db';
import { getSession } from '../lib/sessions';
import { forbidden, unauthorized } from '../lib/errors';

// Tell TypeScript about the extra things we attach to `req`
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: MerchantUser;
      merchant?: Merchant;
      mode?: Mode;
      sessionToken?: string;
    }
  }
}

// Admin, customer and secret-key auth are added with those areas.

export const requireMerchant: RequestHandler = async (req, _res, next) => {
  const session = await getSession(req, 'merchant');
  if (!session) throw unauthorized();

  const user = await db.merchantUser.findUnique({ where: { id: session.userId }, include: { merchant: true } });
  if (!user || !user.active) throw unauthorized();
  if (user.merchant.status === 'SUSPENDED') throw forbidden('This business account is suspended. Please contact PennyVault support.');

  // Which mode is the dashboard looking at? Header "X-PV-Mode: live" or ?mode=live. Default is test.
  const requested = String(req.header('x-pv-mode') ?? req.query.mode ?? 'test').toLowerCase();
  const mode: Mode = requested === 'live' ? 'LIVE' : 'TEST';
  if (mode === 'LIVE' && !user.merchant.liveEnabled) throw forbidden('Live mode is not enabled for this business yet.');

  const { merchant, ...plainUser } = user;
  req.user = plainUser;
  req.merchant = merchant;
  req.mode = mode;
  req.sessionToken = session.token;
  next();
};

const PERMISSIONS = {
  read: ['OWNER', 'ADMIN', 'FINANCE', 'SUPPORT', 'DEVELOPER'],
  settings: ['OWNER', 'ADMIN'],
  bank: ['OWNER'],
  developer: ['OWNER', 'ADMIN', 'DEVELOPER'],
  team: ['OWNER', 'ADMIN'],
  plans_write: ['OWNER', 'ADMIN', 'SUPPORT'],
  plans_cancel: ['OWNER', 'ADMIN', 'FINANCE'],
  finance: ['OWNER', 'ADMIN', 'FINANCE'],
} satisfies Record<string, MerchantRole[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(permission: Permission): RequestHandler {
  return (req, _res, next) => {
    const allowed: MerchantRole[] = PERMISSIONS[permission];
    if (!req.user || !allowed.includes(req.user.role)) throw forbidden();
    next();
  };
}

/** Use inside merchant routes: gives you merchant, mode and user without "possibly undefined" errors. */
export function merchantCtx(req: Request) {
  if (!req.merchant || !req.mode || !req.user) throw unauthorized();
  return { merchant: req.merchant, mode: req.mode, user: req.user };
}

/** merchantId + mode for every dashboard query (services/merchant-data.ts). Never query merchant data without it. */
export function scope(req: Request): { merchantId: string; mode: Mode } {
  const { merchant, mode } = merchantCtx(req);
  return { merchantId: merchant.id, mode };
}
```
