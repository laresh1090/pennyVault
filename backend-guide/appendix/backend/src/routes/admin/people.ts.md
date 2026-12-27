# backend/src/routes/admin/people.ts

Copy this file to `project/backend/src/routes/admin/people.ts`. 478 lines. Generated from the real code: do not edit here.

```ts
/*
 * People in the staff console: PennyVault staff, people on merchant teams, and buyers.
 *
 * Staff accounts (permission "staff", super admins only):
 *   GET  /staff                    POST /staff { email, name, role }   (emails a setup link)
 *   PUT  /staff/:id { role }       POST /staff/:id/deactivate | activate | reset | resend
 *   The person opens the link (public, no session): GET /auth/setup/:token, then
 *   POST /auth/setup { token, password, totp } chooses a password and connects an authenticator.
 *   A super admin never sees or sets anyone's password.
 *
 * People on merchant teams (read; changes need "users"):
 *   GET  /users?q=&merchantId=&page=
 *   POST /users/:id/deactivate | activate | sign-out | reset-2fa | send-password-reset | verify-email
 *   PUT  /users/:id/role { role }
 *
 * Buyers (read; changes need "users"):
 *   GET  /customers?q=&mode=&page=   GET /customers/:id
 *   PUT  /customers/:id { firstName, lastName, email, phone }   POST /customers/:id/sign-out
 *
 * Every change is written to the audit log.
 */

import { Router } from 'express';
import argon2 from 'argon2';
import { authenticator } from 'otplib';
import { z } from 'zod';
import type { AdminRole, AdminUser, MerchantRole, Prisma } from '@prisma/client';
import { db, isUniqueError } from '../../db';
import { config } from '../../config';
import { redis } from '../../redis';
import { audit } from '../../lib/audit';
import { encrypt } from '../../lib/crypto';
import { createLinkToken, readLinkToken } from '../../lib/tokens';
import { destroyAllSessionsFor } from '../../lib/sessions';
import { rateLimit } from '../../lib/ratelimit';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { emailSchema, modeParam, nameSchema, normalizeNgPhone } from '../../lib/validate';
import { adminCan, adminCtx } from '../../middleware/admin';
import { notify } from '../../services/notifications';
import { memberRefusal, staffRefusal } from '../../services/admin-rules';

/** Public: the setup link a new (or reset) staff member opens. Mounted before requireAdmin. */
export const adminSetupRouter = Router();
/** Everything else here needs a signed-in admin. */
export const adminPeopleRouter = Router();

const ROLES = ['SUPER_ADMIN', 'OPS', 'FINANCE', 'SUPPORT'] as const;
const ROLE_NAME: Record<AdminRole, string> = { SUPER_ADMIN: 'super admin', OPS: 'operations', FINANCE: 'finance', SUPPORT: 'support' };
const MERCHANT_ROLES = ['OWNER', 'ADMIN', 'FINANCE', 'SUPPORT', 'DEVELOPER'] as const;
const SETUP_TTL = 72 * 3600;
const page = z.coerce.number().int().min(1).max(1000).default(1);
const TAKE = 50;
const pages = (total: number) => Math.max(1, Math.ceil(total / TAKE));

// ================================================================ staff

const staffView = (a: AdminUser) => ({
  id: a.id,
  email: a.email,
  name: a.name,
  role: a.role,
  active: a.active,
  setUp: Boolean(a.passwordHash && a.totpSecretEnc),
  lastLoginAt: a.lastLoginAt,
  createdAt: a.createdAt,
});

/**
 * A new setup link for this staff member. Only the newest link works: the token is remembered
 * against the person, so an older email can't be used after a reset or a resend.
 */
async function sendSetupLink(a: AdminUser, inviter: AdminUser): Promise<string> {
  const secret = authenticator.generateSecret();
  const token = await createLinkToken('admin_setup', { adminId: a.id, secret }, SETUP_TTL);
  await redis.set(`admin-setup:${a.id}`, token, 'EX', SETUP_TTL);
  const link = `${config.ADMIN_APP_URL}/admin/setup?token=${token}`;
  await notify({
    mode: 'LIVE',
    channel: 'EMAIL',
    to: a.email,
    template: 'admin_invite',
    data: { name: a.name, inviter: inviter.name, role: ROLE_NAME[a.role], link },
    dedupeKey: `admin-setup:${a.id}:${token.slice(0, 12)}`,
  });
  return link;
}

adminPeopleRouter.get('/staff', adminCan('read'), async (_req, res) => {
  const rows = await db.adminUser.findMany({ orderBy: [{ active: 'desc' }, { createdAt: 'asc' }] });
  res.json(rows.map(staffView));
});

adminPeopleRouter.post('/staff', adminCan('staff'), async (req, res) => {
  const body = z.object({ email: emailSchema, name: nameSchema, role: z.enum(ROLES) }).parse(req.body);
  const me = adminCtx(req);
  let a: AdminUser;
  try {
    a = await db.adminUser.create({ data: { email: body.email, name: body.name, role: body.role, invitedById: me.id } });
  } catch (e) {
    if (isUniqueError(e)) throw conflict('email_taken', 'Someone on the staff already uses this email.');
    throw e;
  }
  const setupLink = await sendSetupLink(a, me);
  await audit({ actorType: 'ADMIN', actorId: me.id, action: 'staff.invited', targetType: 'AdminUser', targetId: a.id, after: { email: a.email, role: a.role }, ip: req.ip });
  // The link is shown once to the super admin too, for when email is slow or not set up.
  res.status(201).json({ staff: staffView(a), setupLink });
});

async function findStaff(id: string) {
  const a = await db.adminUser.findUnique({ where: { id } });
  if (!a) throw notFound('Staff member');
  return a;
}

const activeSuperAdmins = () => db.adminUser.count({ where: { role: 'SUPER_ADMIN', active: true } });

adminPeopleRouter.put('/staff/:id', adminCan('staff'), async (req, res) => {
  const { role } = z.object({ role: z.enum(ROLES) }).parse(req.body);
  const me = adminCtx(req);
  const a = await findStaff(String(req.params.id));
  const refusal = staffRefusal({ actorId: me.id, target: a, change: 'role', newRole: role, activeSuperAdmins: await activeSuperAdmins() });
  if (refusal) throw conflict('not_allowed', refusal);
  const updated = await db.adminUser.update({ where: { id: a.id }, data: { role } });
  // their open session keeps working, with the new role from the next request
  await audit({ actorType: 'ADMIN', actorId: me.id, action: 'staff.role_changed', targetType: 'AdminUser', targetId: a.id, before: { role: a.role }, after: { role }, ip: req.ip });
  res.json(staffView(updated));
});

adminPeopleRouter.post('/staff/:id/deactivate', adminCan('staff'), async (req, res) => {
  const me = adminCtx(req);
  const a = await findStaff(String(req.params.id));
  if (!a.active) throw conflict('already_inactive', 'This account is already disabled.');
  const refusal = staffRefusal({ actorId: me.id, target: a, change: 'deactivate', activeSuperAdmins: await activeSuperAdmins() });
  if (refusal) throw conflict('not_allowed', refusal);
  const updated = await db.adminUser.update({ where: { id: a.id }, data: { active: false } });
  await destroyAllSessionsFor('admin', a.id);
  await redis.del(`admin-setup:${a.id}`);
  await audit({ actorType: 'ADMIN', actorId: me.id, action: 'staff.deactivated', targetType: 'AdminUser', targetId: a.id, ip: req.ip });
  res.json(staffView(updated));
});

adminPeopleRouter.post('/staff/:id/activate', adminCan('staff'), async (req, res) => {
  const me = adminCtx(req);
  const a = await findStaff(String(req.params.id));
  if (a.active) throw conflict('already_active', 'This account is already active.');
  const updated = await db.adminUser.update({ where: { id: a.id }, data: { active: true } });
  await audit({ actorType: 'ADMIN', actorId: me.id, action: 'staff.activated', targetType: 'AdminUser', targetId: a.id, ip: req.ip });
  res.json(staffView(updated));
});

/** Lost phone or password: clear both, sign them out, and email a new setup link. */
adminPeopleRouter.post('/staff/:id/reset', adminCan('staff'), async (req, res) => {
  const me = adminCtx(req);
  const a = await findStaff(String(req.params.id));
  const refusal = staffRefusal({ actorId: me.id, target: a, change: 'reset', activeSuperAdmins: await activeSuperAdmins() });
  if (refusal) throw conflict('not_allowed', refusal);
  if (!a.active) throw conflict('inactive', 'Turn the account back on first.');
  const updated = await db.adminUser.update({ where: { id: a.id }, data: { passwordHash: null, totpSecretEnc: null } });
  await destroyAllSessionsFor('admin', a.id);
  const setupLink = await sendSetupLink(updated, me);
  await audit({ actorType: 'ADMIN', actorId: me.id, action: 'staff.reset', targetType: 'AdminUser', targetId: a.id, ip: req.ip });
  res.json({ staff: staffView(updated), setupLink });
});

/** The person never opened their link (or it expired): send a new one. */
adminPeopleRouter.post('/staff/:id/resend', adminCan('staff'), async (req, res) => {
  const me = adminCtx(req);
  const a = await findStaff(String(req.params.id));
  if (a.passwordHash && a.totpSecretEnc) throw conflict('already_set_up', 'This account is already set up. Use reset if they lost access.');
  if (!a.active) throw conflict('inactive', 'Turn the account back on first.');
  await rateLimit(`admin-resend:${a.id}`, 5, 3600);
  const setupLink = await sendSetupLink(a, me);
  await audit({ actorType: 'ADMIN', actorId: me.id, action: 'staff.setup_resent', targetType: 'AdminUser', targetId: a.id, ip: req.ip });
  res.json({ staff: staffView(a), setupLink });
});

// ---------------------------------------------------------------- the setup link (public)

interface SetupToken {
  adminId: string;
  secret: string;
}

/** The token, if it is still the newest one for an active staff member. */
async function readSetup(token: string): Promise<{ data: SetupToken; admin: AdminUser } | null> {
  const data = await readLinkToken<SetupToken>('admin_setup', token);
  if (!data) return null;
  if ((await redis.get(`admin-setup:${data.adminId}`)) !== token) return null;
  const admin = await db.adminUser.findUnique({ where: { id: data.adminId } });
  if (!admin?.active) return null;
  return { data, admin };
}

const expired = () => badRequest('invalid_token', 'This setup link has expired or was already used. Ask a super admin for a new one.');

adminSetupRouter.get('/auth/setup/:token', async (req, res) => {
  await rateLimit(`admin-setup-ip:${req.ip}`, 30, 15 * 60);
  const s = await readSetup(String(req.params.token));
  if (!s) throw expired();
  res.json({
    email: s.admin.email,
    name: s.admin.name,
    role: s.admin.role,
    secret: s.data.secret,
    otpauthUrl: authenticator.keyuri(s.admin.email, 'PennyVault Admin', s.data.secret),
  });
});

adminSetupRouter.post('/auth/setup', async (req, res) => {
  const body = z
    .object({
      token: z.string().max(100),
      password: z.string().min(12, 'Use at least 12 characters').max(200),
      totp: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app'),
    })
    .parse(req.body);
  await rateLimit(`admin-setup-ip:${req.ip}`, 30, 15 * 60);
  const s = await readSetup(body.token);
  if (!s) throw expired();
  if (!authenticator.clone({ window: 1 }).check(body.totp, s.data.secret)) {
    throw badRequest('bad_code', 'That code is not right. Check the app shows "PennyVault Admin" and try the newest code.');
  }
  // The link works once.
  await readLinkToken('admin_setup', body.token, true);
  await redis.del(`admin-setup:${s.admin.id}`);
  await db.adminUser.update({ where: { id: s.admin.id }, data: { passwordHash: await argon2.hash(body.password), totpSecretEnc: encrypt(s.data.secret) } });
  // the code just used can't also sign in
  await redis.set(`admin-totp:${s.admin.id}:${body.totp}`, '1', 'EX', 120);
  await audit({ actorType: 'ADMIN', actorId: s.admin.id, action: 'staff.setup_done', targetType: 'AdminUser', targetId: s.admin.id, ip: req.ip });
  res.json({ ok: true, email: s.admin.email });
});

// ================================================================ people on merchant teams

adminPeopleRouter.get('/users', adminCan('read'), async (req, res) => {
  const q = z.object({ q: z.string().trim().max(100).optional(), merchantId: z.string().max(40).optional(), page }).parse(req.query);
  const where: Prisma.MerchantUserWhereInput = {
    ...(q.merchantId ? { merchantId: q.merchantId } : {}),
    ...(q.q ? { OR: [{ email: { contains: q.q, mode: 'insensitive' } }, { name: { contains: q.q, mode: 'insensitive' } }, { id: q.q }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.merchantUser.findMany({ where, orderBy: { createdAt: 'desc' }, take: TAKE, skip: (q.page - 1) * TAKE, include: { merchant: { select: { businessName: true, status: true } } } }),
    db.merchantUser.count({ where }),
  ]);
  res.json({ users: rows.map(memberView), total, page: q.page, pages: pages(total) });
});

type MemberRow = Prisma.MerchantUserGetPayload<{ include: { merchant: { select: { businessName: true; status: true } } } }>;

const memberView = (u: MemberRow) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  role: u.role,
  active: u.active,
  invited: !u.passwordHash,
  emailVerified: u.emailVerified,
  twoFactor: Boolean(u.totpSecretEnc),
  lastLoginAt: u.lastLoginAt,
  createdAt: u.createdAt,
  merchantId: u.merchantId,
  merchant: u.merchant.businessName,
  merchantStatus: u.merchant.status,
});

async function findMember(id: string) {
  const u = await db.merchantUser.findUnique({ where: { id }, include: { merchant: { select: { businessName: true, status: true } } } });
  if (!u) throw notFound('Person');
  return u;
}

const activeOwners = (merchantId: string) => db.merchantUser.count({ where: { merchantId, role: 'OWNER', active: true } });

/** Tell the person what support changed about their sign-in. */
const tellMember = (u: MemberRow, what: string, key: string) =>
  notify({ mode: 'LIVE', channel: 'EMAIL', to: u.email, template: 'merchant_security_notice', data: { name: u.name, what, link: `${config.MERCHANT_APP_URL}/login` }, dedupeKey: `security:${u.id}:${key}:${Date.now()}` });

/** One handler per action on a person: load them, act, audit, answer with the fresh row. */
function memberAction(path: string, action: string, run: (u: MemberRow, req: Parameters<Parameters<typeof adminPeopleRouter.post>[1]>[0]) => Promise<Record<string, unknown> | void>) {
  adminPeopleRouter.post(`/users/:id/${path}`, adminCan('users'), async (req, res) => {
    const me = adminCtx(req);
    const u = await findMember(String(req.params.id));
    const after = await run(u, req);
    await audit({ actorType: 'ADMIN', actorId: me.id, merchantId: u.merchantId, action, targetType: 'MerchantUser', targetId: u.id, after: after ?? undefined, ip: req.ip });
    res.json(memberView(await findMember(u.id)));
  });
}

memberAction('deactivate', 'member.deactivated', async (u) => {
  if (!u.active) throw conflict('already_inactive', 'This person is already disabled.');
  const refusal = memberRefusal({ target: u, change: 'deactivate', activeOwners: await activeOwners(u.merchantId) });
  if (refusal) throw conflict('not_allowed', refusal);
  await db.merchantUser.update({ where: { id: u.id }, data: { active: false } });
  await destroyAllSessionsFor('merchant', u.id);
});

memberAction('activate', 'member.activated', async (u) => {
  if (u.active) throw conflict('already_active', 'This person is already active.');
  await db.merchantUser.update({ where: { id: u.id }, data: { active: true } });
});

memberAction('sign-out', 'member.signed_out', async (u) => {
  await destroyAllSessionsFor('merchant', u.id);
});

memberAction('reset-2fa', 'member.2fa_reset', async (u) => {
  if (!u.totpSecretEnc) throw conflict('2fa_off', 'Two-step sign-in is already off for this person.');
  await db.merchantUser.update({ where: { id: u.id }, data: { totpSecretEnc: null } });
  await destroyAllSessionsFor('merchant', u.id);
  await tellMember(u, 'PennyVault support turned off two-step sign-in on your account, as you asked. Sign in with your password, then turn it on again under Settings.', '2fa');
});

memberAction('send-password-reset', 'member.password_reset_sent', async (u) => {
  if (!u.active || !u.passwordHash) throw conflict('not_possible', 'Only an active person who has finished signing up can reset their password.');
  const token = await createLinkToken('reset_password', { userId: u.id }, 3600);
  await notify({
    mode: 'LIVE',
    channel: 'EMAIL',
    to: u.email,
    template: 'merchant_reset_password',
    data: { name: u.name, link: `${config.MERCHANT_APP_URL}/reset-password?token=${token}` },
    dedupeKey: `reset:${u.id}:${token.slice(0, 12)}`,
  });
});

memberAction('verify-email', 'member.email_verified', async (u) => {
  if (u.emailVerified) throw conflict('already_verified', 'This email is already confirmed.');
  await db.merchantUser.update({ where: { id: u.id }, data: { emailVerified: true } });
});

adminPeopleRouter.put('/users/:id/role', adminCan('users'), async (req, res) => {
  const { role } = z.object({ role: z.enum(MERCHANT_ROLES) }).parse(req.body);
  const me = adminCtx(req);
  const u = await findMember(String(req.params.id));
  const refusal = memberRefusal({ target: u, change: 'role', newRole: role as MerchantRole, activeOwners: await activeOwners(u.merchantId) });
  if (refusal) throw conflict('not_allowed', refusal);
  await db.merchantUser.update({ where: { id: u.id }, data: { role } });
  await audit({ actorType: 'ADMIN', actorId: me.id, merchantId: u.merchantId, action: 'member.role_changed', targetType: 'MerchantUser', targetId: u.id, before: { role: u.role }, after: { role }, ip: req.ip });
  res.json(memberView(await findMember(u.id)));
});

// ================================================================ buyers

adminPeopleRouter.get('/customers', adminCan('read'), async (req, res) => {
  const q = z.object({ q: z.string().trim().max(100).optional(), mode: modeParam.optional(), page }).parse(req.query);
  const where: Prisma.CustomerWhereInput = {
    ...(q.mode ? { mode: q.mode } : {}),
    ...(q.q
      ? {
          OR: [
            { email: { contains: q.q, mode: 'insensitive' } },
            { phone: { contains: q.q } },
            { firstName: { contains: q.q, mode: 'insensitive' } },
            { lastName: { contains: q.q, mode: 'insensitive' } },
            { id: q.q },
          ],
        }
      : {}),
  };
  const [rows, total] = await Promise.all([
    db.customer.findMany({ where, orderBy: { createdAt: 'desc' }, take: TAKE, skip: (q.page - 1) * TAKE, include: { _count: { select: { plans: true } } } }),
    db.customer.count({ where }),
  ]);
  res.json({
    customers: rows.map((c) => ({ id: c.id, mode: c.mode.toLowerCase(), name: `${c.firstName} ${c.lastName}`.trim(), email: c.email, phone: c.phone, plans: c._count.plans, createdAt: c.createdAt })),
    total,
    page: q.page,
    pages: pages(total),
  });
});

async function customerDetail(id: string) {
  const c = await db.customer.findUnique({
    where: { id },
    include: {
      plans: { orderBy: { createdAt: 'desc' }, take: 100, include: { merchant: { select: { businessName: true, currency: true } } } },
      transactions: { orderBy: { createdAt: 'desc' }, take: 30, include: { merchant: { select: { businessName: true, currency: true } } } },
      authorizations: { where: { revokedAt: null }, select: { id: true, last4: true, cardType: true, expMonth: true, expYear: true, createdAt: true } },
    },
  });
  if (!c) throw notFound('Buyer');
  return {
    id: c.id,
    mode: c.mode.toLowerCase(),
    firstName: c.firstName,
    lastName: c.lastName,
    email: c.email,
    phone: c.phone,
    emailVerifiedAt: c.emailVerifiedAt,
    remindEmail: c.remindEmail,
    remindSms: c.remindSms,
    createdAt: c.createdAt,
    cards: c.authorizations,
    plans: c.plans.map((p) => ({
      id: p.id,
      merchantId: p.merchantId,
      merchant: p.merchant.businessName,
      currency: p.merchant.currency,
      itemName: p.itemName,
      totalKobo: p.totalKobo,
      amountPaidKobo: p.amountPaidKobo,
      status: p.status,
      nextDueDate: p.nextDueDate,
      createdAt: p.createdAt,
    })),
    payments: c.transactions.map((t) => ({
      id: t.id,
      reference: t.paystackRef,
      merchant: t.merchant.businessName,
      currency: t.merchant.currency,
      kind: t.kind,
      status: t.status,
      amountKobo: t.amountKobo,
      offline: t.manual,
      needsReview: t.needsReview,
      createdAt: t.createdAt,
    })),
  };
}

adminPeopleRouter.get('/customers/:id', adminCan('read'), async (req, res) => {
  res.json(await customerDetail(String(req.params.id)));
});

/** A buyer typed their email or phone wrong at checkout and asked support to fix it. */
adminPeopleRouter.put('/customers/:id', adminCan('users'), async (req, res) => {
  const body = z
    .object({
      firstName: z.string().trim().min(1, 'Enter the first name').max(60),
      lastName: z.string().trim().min(1, 'Enter the last name').max(60),
      email: emailSchema,
      phone: z.string().trim().max(20).nullable().default(null),
    })
    .parse(req.body);
  const me = adminCtx(req);
  const c = await db.customer.findUnique({ where: { id: String(req.params.id) } });
  if (!c) throw notFound('Buyer');
  let phone: string | null = null;
  if (body.phone) {
    phone = normalizeNgPhone(body.phone);
    if (!phone) throw badRequest('bad_phone', 'Enter a valid phone number (with + and the country code if it is not Nigerian).');
  }
  try {
    await db.customer.update({ where: { id: c.id }, data: { firstName: body.firstName, lastName: body.lastName, email: body.email, phone, ...(body.email !== c.email ? { emailVerifiedAt: null } : {}) } });
  } catch (e) {
    if (isUniqueError(e)) throw conflict('email_taken', 'Another buyer already uses this email. Their plans can\'t be merged here.');
    throw e;
  }
  // the old email's portal sessions must not keep showing these plans
  if (body.email !== c.email) await signOutBuyer(c.id, c.email);
  await audit({
    actorType: 'ADMIN',
    actorId: me.id,
    action: 'customer.updated',
    targetType: 'Customer',
    targetId: c.id,
    // the audit log keeps which fields changed, not the personal details themselves
    after: { changed: (['firstName', 'lastName', 'email', 'phone'] as const).filter((k) => (k === 'phone' ? phone : body[k]) !== c[k]) },
    ip: req.ip,
  });
  res.json(await customerDetail(c.id));
});

/** Portal sessions are kept under the first customer id they hold: sign out every id with this email. */
async function signOutBuyer(id: string, email: string) {
  const ids = new Set([id, ...(await db.customer.findMany({ where: { email }, select: { id: true } })).map((x) => x.id)]);
  for (const x of ids) await destroyAllSessionsFor('customer', x);
}

adminPeopleRouter.post('/customers/:id/sign-out', adminCan('users'), async (req, res) => {
  const me = adminCtx(req);
  const c = await db.customer.findUnique({ where: { id: String(req.params.id) } });
  if (!c) throw notFound('Buyer');
  await signOutBuyer(c.id, c.email);
  await audit({ actorType: 'ADMIN', actorId: me.id, action: 'customer.signed_out', targetType: 'Customer', targetId: c.id, ip: req.ip });
  res.json({ ok: true });
});
```
