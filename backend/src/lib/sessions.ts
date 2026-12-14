import type { Request, Response } from 'express';
import { redis } from '../redis';
import { config, isProd } from '../config';
import { randomToken, sha256 } from './crypto';

export type SessionData =
  | { kind: 'merchant'; userId: string }
  | { kind: 'admin'; adminId: string; twoFactorPassed: boolean }
  // A buyer in the customer portal: every Customer row of theirs (one per mode, same email).
  // via: 'code' = signed in with an emailed code, 'link' = with the sign-in link from an email.
  | { kind: 'customer'; customerIds: string[]; via: 'code' | 'link' };

type Kind = SessionData['kind'];
export type SessionOf<K extends Kind> = Extract<SessionData, { kind: K }> & { token: string };

const COOKIE_NAME: Record<Kind, string> = { merchant: 'pv_m', admin: 'pv_a', customer: 'pv_c' };
const TTL_SECONDS: Record<Kind, number> = {
  merchant: 7 * 24 * 3600, // 7 days
  admin: 8 * 3600, // 8 hours
  customer: 24 * 3600, // 1 day
};

const sessionKey = (tokenHash: string) => `sess:${tokenHash}`;

function ownerId(d: SessionData): string {
  if (d.kind === 'merchant') return d.userId;
  if (d.kind === 'admin') return d.adminId;
  return d.customerIds[0];
}
const ownerKey = (kind: Kind, id: string) => `sess-owner:${kind}:${id}`;

function cookieOptions(kind: Kind) {
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax' as const,
    domain: config.COOKIE_DOMAIN || undefined,
    path: '/',
    maxAge: TTL_SECONDS[kind] * 1000,
  };
}

/** Log someone in. Returns the token (customers need it; merchants/admins also get a cookie). */
export async function createSession(data: SessionData, res?: Response): Promise<string> {
  const token = randomToken();
  const hash = sha256(token);
  const ttl = TTL_SECONDS[data.kind];
  const owner = ownerKey(data.kind, ownerId(data));
  await redis.multi().set(sessionKey(hash), JSON.stringify(data), 'EX', ttl).sadd(owner, hash).expire(owner, ttl).exec();
  if (res && data.kind !== 'customer') res.cookie(COOKIE_NAME[data.kind], token, cookieOptions(data.kind));
  return token;
}

function readToken(req: Request, kind: Kind): string | null {
  if (kind === 'customer') {
    const header = req.header('authorization') ?? '';
    return header.startsWith('Bearer ') ? header.slice(7).trim() : null;
  }
  const cookie = req.cookies?.[COOKIE_NAME[kind]];
  return typeof cookie === 'string' && cookie ? cookie : null;
}

export async function getSession<K extends Kind>(req: Request, kind: K): Promise<SessionOf<K> | null> {
  const token = readToken(req, kind);
  if (!token) return null;
  const raw = await redis.get(sessionKey(sha256(token)));
  if (!raw) return null;
  const data = JSON.parse(raw) as SessionData;
  if (data.kind !== kind) return null;
  return { ...(data as Extract<SessionData, { kind: K }>), token };
}

/** Change what a session stores (e.g. admin passed 2FA), keeping its expiry. */
export async function updateSession(token: string, data: SessionData): Promise<void> {
  const key = sessionKey(sha256(token));
  const ttl = await redis.ttl(key);
  if (ttl > 0) await redis.set(key, JSON.stringify(data), 'EX', ttl);
}

export async function destroySession(token: string, kind: Kind, res?: Response): Promise<void> {
  await redis.del(sessionKey(sha256(token)));
  if (res && kind !== 'customer') res.clearCookie(COOKIE_NAME[kind], { ...cookieOptions(kind), maxAge: undefined });
}

/** Log a person out everywhere (after password reset, removal from team, etc.). */
export async function destroyAllSessionsFor(kind: Kind, id: string): Promise<void> {
  const owner = ownerKey(kind, id);
  const hashes = await redis.smembers(owner);
  if (hashes.length) await redis.del(...hashes.map(sessionKey));
  await redis.del(owner);
}
