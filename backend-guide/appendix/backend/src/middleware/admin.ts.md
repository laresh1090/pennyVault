# backend/src/middleware/admin.ts

Copy this file to `project/backend/src/middleware/admin.ts`. 77 lines. Generated from the real code: do not edit here.

```ts
import type { Request, RequestHandler } from 'express';
import type { AdminRole, AdminUser } from '@prisma/client';
import { db } from '../db';
import { config } from '../config';
import { getSession } from '../lib/sessions';
import { forbidden, unauthorized } from '../lib/errors';

/*
 * PennyVault's own staff console (/v1/admin). Separate cookie (pv_a, 8 hours), 2FA on every
 * sign-in, optional IP allowlist, role checks, and every change written to the audit log.
 */

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      admin?: AdminUser;
    }
  }
}

/** Refuse callers outside ADMIN_IP_ALLOWLIST (when it is set). Runs before anything else. */
export const adminIpAllowlist: RequestHandler = (req, _res, next) => {
  const allowed = config.ADMIN_IP_ALLOWLIST;
  if (allowed.length && !allowed.includes(normaliseIp(req.ip ?? ''))) throw forbidden('The admin console is not available from this network.');
  next();
};

/** "::ffff:10.0.0.1" (IPv4 seen through IPv6) -> "10.0.0.1" */
export const normaliseIp = (ip: string) => (ip.startsWith('::ffff:') ? ip.slice(7) : ip);

export const requireAdmin: RequestHandler = async (req, _res, next) => {
  const session = await getSession(req, 'admin');
  if (!session || !session.twoFactorPassed) throw unauthorized();
  const admin = await db.adminUser.findUnique({ where: { id: session.adminId } });
  if (!admin || !admin.active) throw unauthorized();
  req.admin = admin;
  req.sessionToken = session.token;
  next();
};

const PERMISSIONS = {
  read: ['SUPER_ADMIN', 'OPS', 'FINANCE', 'SUPPORT'],
  // approve / reject / suspend / reactivate merchants
  review: ['SUPER_ADMIN', 'OPS'],
  fee: ['SUPER_ADMIN', 'FINANCE'],
  // close or refund a payment, run reconciliation
  payments: ['SUPER_ADMIN', 'OPS', 'FINANCE'],
  flags: ['SUPER_ADMIN'],
  // invite staff, change their roles, disable them
  staff: ['SUPER_ADMIN'],
  // help people on merchant teams and buyers: sign out, reset 2FA, password link, contact details
  users: ['SUPER_ADMIN', 'OPS', 'SUPPORT'],
  // failed background jobs and emails: run again
  ops: ['SUPER_ADMIN', 'OPS'],
} satisfies Record<string, AdminRole[]>;

export type AdminPermission = keyof typeof PERMISSIONS;

export function adminCan(permission: AdminPermission): RequestHandler {
  return (req, _res, next) => {
    const allowed: AdminRole[] = PERMISSIONS[permission];
    if (!req.admin || !allowed.includes(req.admin.role)) throw forbidden();
    next();
  };
}

/** Which of these permissions a role has (the console hides buttons it can't use). */
export function adminPermissions(role: AdminRole): AdminPermission[] {
  return (Object.keys(PERMISSIONS) as AdminPermission[]).filter((p) => (PERMISSIONS[p] as AdminRole[]).includes(role));
}

export function adminCtx(req: Request): AdminUser {
  if (!req.admin) throw unauthorized();
  return req.admin;
}
```
