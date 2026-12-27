# backend/src/lib/store-paystack.ts

Copy this file to `project/backend/src/lib/store-paystack.ts`. 143 lines. Generated from the real code: do not edit here.

```ts
import type { Mode } from '@prisma/client';
import { config } from '../config';
import { logger } from '../logger';
import { redis } from '../redis';
import { AppError, badRequest } from './errors';

/*
 * A store's OWN Paystack account, used only to pay its affiliates (Affiliates A5).
 * PennyVault never holds this money: transfers go from the store's Paystack balance to the
 * affiliate's bank. The store pastes its secret key in Settings; it is stored encrypted
 * (MerchantPaystackLink) and only decrypted to make these calls.
 *
 * Paystack sends transfer results to the STORE's webhook URL, not ours, so the payouts job asks
 * for each transfer's status instead (verifyTransfer).
 *
 * With PAYSTACK_MOCK=true nothing leaves the machine:
 *   - a key containing "invalid" is refused, one containing "empty" has a zero balance;
 *   - transfers to an account number ending in 9999 fail, every other one succeeds.
 */

const BASE_URL = 'https://api.paystack.co';

export const KEY_PREFIX: Record<Mode, string> = { TEST: 'sk_test_', LIVE: 'sk_live_' };
export const keyLooksRight = (mode: Mode, key: string): boolean => key.startsWith(KEY_PREFIX[mode]) && /^sk_(test|live)_[A-Za-z0-9]{10,100}$/.test(key);

export interface Balance {
  currency: string;
  balance: number; // minor units
}

export type TransferStatus = 'pending' | 'processing' | 'received' | 'success' | 'failed' | 'reversed' | 'abandoned' | 'blocked' | 'rejected' | 'otp';

export interface Transfer {
  transfer_code: string;
  reference: string;
  status: TransferStatus;
  reason?: string | null;
}

export interface RecipientInput {
  name: string;
  accountNumber: string;
  bankCode: string;
  currency: string;
}

export interface TransferInput {
  amount: bigint;
  recipient: string;
  reference: string;
  reason: string;
  currency: string;
}

/** Paystack's recipient type for each currency's bank accounts. */
const RECIPIENT_TYPE: Record<string, string> = { NGN: 'nuban', GHS: 'ghipss', ZAR: 'basa', KES: 'kepss', USD: 'nuban' };

interface Envelope<T> {
  status: boolean;
  message: string;
  data: T;
}

async function call<T>(secret: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE_URL + path, {
      method,
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new AppError(502, 'paystack_unreachable', 'Could not reach Paystack. Please try again.', { path, cause: String(err) });
  }
  const json = (await res.json().catch(() => null)) as Envelope<T> | null;
  if (res.status === 401) throw badRequest('paystack_key_invalid', 'Paystack did not accept this secret key. Copy it again from Paystack → Settings → API Keys.');
  if (res.status === 404) throw new AppError(404, 'paystack_not_found', json?.message || 'Paystack has no record of this.', { path });
  if (!res.ok || !json || json.status !== true) {
    throw new AppError(502, 'paystack_error', json?.message || `Paystack request failed (HTTP ${res.status})`, { path, httpStatus: res.status });
  }
  return json.data;
}

const real = {
  /** Also proves the key works. */
  balance: (secret: string) => call<Balance[]>(secret, 'GET', '/balance'),

  createRecipient: async (secret: string, r: RecipientInput) =>
    (
      await call<{ recipient_code: string }>(secret, 'POST', '/transferrecipient', {
        type: RECIPIENT_TYPE[r.currency] ?? 'nuban',
        name: r.name,
        account_number: r.accountNumber,
        bank_code: r.bankCode,
        currency: r.currency,
      })
    ).recipient_code,

  transfer: (secret: string, t: TransferInput) =>
    call<Transfer>(secret, 'POST', '/transfer', {
      source: 'balance',
      amount: Number(t.amount),
      recipient: t.recipient,
      reference: t.reference,
      reason: t.reason,
      currency: t.currency,
    }),

  verifyTransfer: (secret: string, reference: string) => call<Transfer>(secret, 'GET', `/transfer/verify/${encodeURIComponent(reference)}`),
};

// ---------------------------------------------------------------- mock

const mockKey = (reference: string) => `mocktransfer:${reference}`;

const mock: typeof real = {
  balance: async (secret) => {
    if (secret.includes('invalid')) throw badRequest('paystack_key_invalid', 'Paystack did not accept this secret key. Copy it again from Paystack → Settings → API Keys.');
    const amount = secret.includes('empty') ? 0 : 1_000_000_000;
    return ['NGN', 'GHS', 'KES', 'ZAR', 'USD'].map((currency) => ({ currency, balance: amount }));
  },
  createRecipient: async (_secret, r) => `RCP_mock_${r.bankCode}_${r.accountNumber}`,
  transfer: async (_secret, t) => {
    const fails = t.recipient.endsWith('9999');
    const out: Transfer = { transfer_code: `TRF_mock_${t.reference.slice(-10)}`, reference: t.reference, status: fails ? 'failed' : 'success', reason: fails ? 'Account could not be credited (mock)' : null };
    await redis.set(mockKey(t.reference), JSON.stringify(out), 'EX', 7 * 86_400);
    logger.info({ reference: t.reference, amount: t.amount.toString(), fails }, '💸 [MOCK] Paystack transfer sent from the store’s balance');
    return { ...out, status: 'pending' };
  },
  verifyTransfer: async (_secret, reference) => {
    const raw = await redis.get(mockKey(reference));
    if (!raw) throw new AppError(404, 'paystack_not_found', 'Transfer not found', { reference });
    return JSON.parse(raw) as Transfer;
  },
};

export const storePaystack = config.PAYSTACK_MOCK ? mock : real;

/** Transfer states that are final. */
export const transferDone = (s: TransferStatus): 'paid' | 'failed' | null =>
  s === 'success' ? 'paid' : s === 'failed' || s === 'reversed' || s === 'abandoned' || s === 'blocked' || s === 'rejected' ? 'failed' : null;
```
