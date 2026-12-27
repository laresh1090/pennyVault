# backend/src/lib/paystack.ts

Copy this file to `project/backend/src/lib/paystack.ts`. 548 lines. Generated from the real code: do not edit here.

```ts
import crypto from 'node:crypto';
import type { Mode } from '@prisma/client';
import { config } from '../config';
import { logger } from '../logger';
import { redis } from '../redis';
import { AppError, badRequest } from './errors';
import { randomString } from './crypto';
import { estimatePaystackFee } from './money';

const BASE_URL = 'https://api.paystack.co';

/*
 * Paystack accounts. A Paystack account belongs to one country and takes that country's currency
 * (plus USD once Paystack approves it). PennyVault's main account (PAYSTACK_SECRET_KEY_TEST/LIVE)
 * takes PAYSTACK_CURRENCIES (default NGN); every other currency needs its own account's keys in
 * PAYSTACK_ACCOUNTS_TEST/LIVE ("GHS=sk_test_...,KES=sk_test_..."). Every call names its target:
 * a mode alone means the main account; { mode, currency } picks the account for that currency.
 * A store's subaccount, its payments and its refunds all live in the account of its currency.
 */

/** Currencies Paystack can take card payments in (amounts in 1/100 units, like kobo). */
export const PAYSTACK_CURRENCIES = ['NGN', 'GHS', 'KES', 'ZAR', 'USD'] as const;
export const isPaystackCurrency = (c: string): boolean => (PAYSTACK_CURRENCIES as readonly string[]).includes(c);

/** Where each Paystack account's banks are (GET /bank?country=...). */
const BANK_COUNTRY: Record<string, string> = { NGN: 'nigeria', GHS: 'ghana', KES: 'kenya', ZAR: 'south africa', USD: 'nigeria' };
export const bankCountryFor = (currency: string): string => BANK_COUNTRY[currency] ?? 'nigeria';

export type PaystackTarget = Mode | { mode: Mode; currency: string };
export const modeOf = (to: PaystackTarget): Mode => (typeof to === 'string' ? to : to.mode);
const currencyOf = (to: PaystackTarget): string | null => (typeof to === 'string' ? null : to.currency.toUpperCase());

const mainCurrencies = () => config.PAYSTACK_CURRENCIES;
const extraKeys = (mode: Mode) => (mode === 'LIVE' ? config.PAYSTACK_ACCOUNTS_LIVE : config.PAYSTACK_ACCOUNTS_TEST);

/** Which account a call goes to: 'main' or the currency of an extra account. */
export function accountOf(to: PaystackTarget): string {
  const c = currencyOf(to);
  return !c || mainCurrencies().includes(c) ? 'main' : c;
}

export function paystackSecret(to: PaystackTarget): string {
  const mode = modeOf(to);
  const account = accountOf(to);
  const key = account === 'main' ? (mode === 'LIVE' ? config.PAYSTACK_SECRET_KEY_LIVE : config.PAYSTACK_SECRET_KEY_TEST) : extraKeys(mode)[account];
  if (!key) {
    const what = account === 'main' ? `Paystack ${mode.toLowerCase()} key` : `Paystack ${mode.toLowerCase()} key for ${account}`;
    throw new AppError(503, 'paystack_not_configured', `${what} is not set on the server.`);
  }
  return key;
}

/** Currencies this server can take payments in, for a mode (mock: every Paystack currency). */
export function availableCurrencies(mode: Mode): string[] {
  if (config.PAYSTACK_MOCK) return [...PAYSTACK_CURRENCIES];
  const main = mode === 'LIVE' ? config.PAYSTACK_SECRET_KEY_LIVE : config.PAYSTACK_SECRET_KEY_TEST;
  const out = new Set<string>(main ? mainCurrencies() : []);
  for (const c of Object.keys(extraKeys(mode))) out.add(c);
  return [...out].filter(isPaystackCurrency);
}

/** Every account to reconcile for a mode: one target per account that has a key. */
export function paystackAccounts(mode: Mode): { account: string; target: PaystackTarget; currencies: string[] }[] {
  const out: { account: string; target: PaystackTarget; currencies: string[] }[] = [];
  const main = mode === 'LIVE' ? config.PAYSTACK_SECRET_KEY_LIVE : config.PAYSTACK_SECRET_KEY_TEST;
  const extras = Object.keys(extraKeys(mode)).filter((c) => !mainCurrencies().includes(c));
  if (main || config.PAYSTACK_MOCK) out.push({ account: 'main', target: mode, currencies: config.PAYSTACK_MOCK ? PAYSTACK_CURRENCIES.filter((c) => !extras.includes(c)) : [...mainCurrencies()] });
  for (const c of extras) out.push({ account: c, target: { mode, currency: c }, currencies: [c] });
  return out;
}

interface Envelope<T> {
  status: boolean;
  message: string;
  data: T;
  meta?: { page?: number; pageCount?: number; total?: number };
}

async function request<T>(to: PaystackTarget, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<Envelope<T>> {
  let res: Response;
  try {
    res = await fetch(BASE_URL + path, {
      method,
      headers: { Authorization: `Bearer ${paystackSecret(to)}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new AppError(502, 'paystack_unreachable', 'Could not reach Paystack. Please try again.', { path, cause: String(err) });
  }
  const json = (await res.json().catch(() => null)) as Envelope<T> | null;
  if (!res.ok || !json || json.status !== true) {
    // Paystack answers 422 when an account number doesn't match the bank: that's the user's input, not our fault.
    if (path.startsWith('/bank/resolve')) {
      throw badRequest('account_not_found', 'We could not find that account. Check the bank and account number.');
    }
    throw new AppError(502, 'paystack_error', json?.message || `Paystack request failed (HTTP ${res.status})`, {
      path,
      httpStatus: res.status,
    });
  }
  return json;
}

// ---------------------------------------------------------------- types (only the fields we use)

export interface PaystackBank {
  name: string;
  code: string;
  slug: string;
  active: boolean;
}

export interface SubaccountInput {
  business_name: string;
  settlement_bank: string;
  account_number: string;
  percentage_charge: number;
  description?: string;
  primary_contact_email?: string;
}

export interface InitializeInput {
  email: string;
  /** minor units */
  amount: bigint;
  currency: string;
  reference: string;
  callback_url: string;
  /** where Paystack's "Cancel payment" goes */
  cancel_url: string;
  /** the store's subaccount; null = the money stays with PennyVault (the portal's card check) */
  subaccount: string | null;
  /** PennyVault's cut, minor units (ignored without a subaccount) */
  transaction_charge: bigint;
  metadata: Record<string, unknown>;
}

export interface Initialized {
  authorization_url: string;
  access_code: string;
  reference: string;
}

/** The saved card Paystack gives back after a card payment. authorization_code is a SECRET. */
export interface PaystackAuthorization {
  authorization_code: string;
  bin?: string | null;
  last4: string;
  exp_month: string;
  exp_year: string;
  channel: string;
  card_type?: string | null;
  bank?: string | null;
  reusable: boolean;
  signature: string;
}

/** GET /transaction/verify/:reference (only the fields we use). Amounts are minor units. */
export interface Verified {
  id: number;
  /** success | failed | abandoned | ongoing | pending | reversed ... */
  status: string;
  reference: string;
  amount: number;
  currency: string;
  channel: string | null;
  /** Paystack's fee for this payment */
  fees: number | null;
  /** how a split payment was shared: paystack fee, our cut (integration), the store (subaccount) */
  fees_split?: { paystack?: number; integration?: number; subaccount?: number } | null;
  paid_at: string | null;
  gateway_response: string | null;
  authorization?: PaystackAuthorization | null;
  customer?: { email?: string } | null;
  subaccount?: { subaccount_code?: string } | null;
}

/** Charge a saved card again (monthly payments). Same split as the first payment. */
export interface ChargeAuthorizationInput {
  /** the decrypted reusable card code: a SECRET, never logged */
  authorization_code: string;
  email: string;
  /** minor units */
  amount: bigint;
  currency: string;
  reference: string;
  /** the store's subaccount; null = the money is PennyVault's own (a store's subscription) */
  subaccount: string | null;
  /** PennyVault's cut, minor units (ignored without a subaccount) */
  transaction_charge: bigint;
  metadata: Record<string, unknown>;
}

export interface RefundInput {
  /** our reference (pv_...) of the payment to refund */
  transaction: string;
  /** minor units; at most what is left of that payment */
  amount: bigint;
  merchant_note?: string;
  customer_note?: string;
}

/** POST /refund answer (only the fields we use). Paystack finishes refunds later (refund.processed). */
export interface Refund {
  id: number;
  status: string; // pending | processing | processed | failed
  amount: number;
  currency: string;
}

/** One row of GET /transaction (a page of payments): only what reconciliation compares. */
export interface ListedTransaction {
  reference: string;
  status: string;
  amount: number;
  currency: string;
  paid_at: string | null;
}

export interface ListedPage<T> {
  rows: T[];
  pageCount: number;
}

/** One payout Paystack made (or will make) to a bank account: GET /settlement. Minor units. */
export interface Settlement {
  id: number | string;
  /** success | processing | pending | failed */
  status: string;
  currency: string;
  /** what was paid out to the bank */
  total_amount: number;
  /** what the payments in it came to before Paystack's fees */
  total_processed?: number | null;
  total_fees?: number | null;
  settlement_date?: string | null;
  createdAt?: string | null;
  subaccount?: { subaccount_code?: string } | null;
}

export interface ListRange {
  from: Date;
  to: Date;
  page: number;
  perPage: number;
}

const rangeQuery = (r: ListRange, extra: Record<string, string> = {}) =>
  new URLSearchParams({ from: r.from.toISOString(), to: r.to.toISOString(), page: String(r.page), perPage: String(r.perPage), ...extra }).toString();

// ---------------------------------------------------------------- real calls

const real = {
  listBanks: async (to: PaystackTarget, country = 'nigeria') =>
    (await request<PaystackBank[]>(to, 'GET', `/bank?country=${encodeURIComponent(country)}&perPage=100`)).data,

  resolveAccount: async (to: PaystackTarget, accountNumber: string, bankCode: string) =>
    (
      await request<{ account_number: string; account_name: string }>(
        to,
        'GET',
        `/bank/resolve?account_number=${encodeURIComponent(accountNumber)}&bank_code=${encodeURIComponent(bankCode)}`,
      )
    ).data,

  createSubaccount: async (to: PaystackTarget, input: SubaccountInput) =>
    (await request<{ subaccount_code: string }>(to, 'POST', '/subaccount', input)).data,

  updateSubaccount: async (to: PaystackTarget, code: string, input: Partial<SubaccountInput>) =>
    (await request<{ subaccount_code: string }>(to, 'PUT', `/subaccount/${encodeURIComponent(code)}`, input)).data,

  /**
   * Start a card payment. The store's subaccount receives the money and pays Paystack's fee
   * (bearer: subaccount); PennyVault's cut is the transaction_charge. Card only, so the
   * authorization can be reused for the monthly payments.
   */
  initialize: async (to: PaystackTarget, input: InitializeInput) =>
    (
      await request<Initialized>(to, 'POST', '/transaction/initialize', {
        email: input.email,
        amount: input.amount.toString(),
        currency: input.currency,
        reference: input.reference,
        callback_url: input.callback_url,
        ...(input.subaccount ? { subaccount: input.subaccount, transaction_charge: Number(input.transaction_charge), bearer: 'subaccount' } : {}),
        channels: ['card'],
        metadata: { ...input.metadata, cancel_action: input.cancel_url },
      })
    ).data,

  /** Ask Paystack what really happened to a payment. Never trust a webhook body on its own. */
  verify: async (to: PaystackTarget, reference: string) =>
    (await request<Verified>(to, 'GET', `/transaction/verify/${encodeURIComponent(reference)}`)).data,

  /**
   * Charge a saved card without the buyer (the monthly payment they agreed to). The answer has
   * the same shape as verify; we still confirm through verify before trusting it.
   */
  chargeAuthorization: async (to: PaystackTarget, input: ChargeAuthorizationInput) =>
    (
      await request<Verified>(to, 'POST', '/transaction/charge_authorization', {
        authorization_code: input.authorization_code,
        email: input.email,
        amount: input.amount.toString(),
        currency: input.currency,
        reference: input.reference,
        ...(input.subaccount ? { subaccount: input.subaccount, transaction_charge: Number(input.transaction_charge), bearer: 'subaccount' } : {}),
        metadata: input.metadata,
      })
    ).data,

  /** Give money back to the buyer's card. The store's subaccount funds it (our merchant terms). */
  refund: async (to: PaystackTarget, input: RefundInput) =>
    (
      await request<Refund>(to, 'POST', '/refund', {
        transaction: input.transaction,
        amount: Number(input.amount),
        merchant_note: input.merchant_note,
        customer_note: input.customer_note,
      })
    ).data,

  /** A page of payments created between from and to (reconciliation reads them in bulk). */
  listTransactions: async (to: PaystackTarget, r: ListRange): Promise<ListedPage<ListedTransaction>> => {
    const res = await request<ListedTransaction[]>(to, 'GET', `/transaction?${rangeQuery(r)}`);
    return { rows: res.data, pageCount: res.meta?.pageCount ?? 1 };
  },

  /** Payouts to bank accounts between from and to; with a subaccount, only that store's. */
  listSettlements: async (to: PaystackTarget, r: ListRange & { subaccount?: string }): Promise<ListedPage<Settlement>> => {
    const res = await request<Settlement[]>(to, 'GET', `/settlement?${rangeQuery(r, r.subaccount ? { subaccount: r.subaccount } : {})}`);
    return { rows: res.data, pageCount: res.meta?.pageCount ?? 1 };
  },
};

// ---------------------------------------------------------------- webhook signatures

/**
 * Paystack signs each webhook with HMAC-SHA512 of the raw body, keyed with the secret key of
 * that mode. In mock mode there may be no key, so a fixed local secret signs the fake events.
 */
export function webhookSecret(to: PaystackTarget): string {
  if (config.PAYSTACK_MOCK) {
    try {
      return paystackSecret(to);
    } catch {
      return `pv_mock_webhook_${modeOf(to).toLowerCase()}`;
    }
  }
  return paystackSecret(to);
}

export function signWebhook(to: PaystackTarget, rawBody: Buffer | string): string {
  return crypto.createHmac('sha512', webhookSecret(to)).update(rawBody).digest('hex');
}

/** Is this the signature Paystack would send for this exact body? */
export function validWebhookSignature(to: PaystackTarget, rawBody: Buffer, signature: string): boolean {
  let expected: string;
  try {
    expected = signWebhook(to, rawBody);
  } catch {
    return false; // no key for this mode: nothing can be valid
  }
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------------------------------------------------------------- mock (PAYSTACK_MOCK=true, development only)
// Lets the whole onboarding flow run before you have a Paystack key.
// Account number 0000000000 fails to resolve, so you can test the error message too.

const MOCK_BANKS: PaystackBank[] = [
  ['Access Bank', '044'],
  ['Fidelity Bank', '070'],
  ['First Bank of Nigeria', '011'],
  ['First City Monument Bank', '214'],
  ['Guaranty Trust Bank', '058'],
  ['Kuda Bank', '50211'],
  ['Moniepoint MFB', '50515'],
  ['OPay Digital Services Limited (OPay)', '999992'],
  ['Stanbic IBTC Bank', '221'],
  ['Sterling Bank', '232'],
  ['United Bank For Africa', '033'],
  ['Wema Bank', '035'],
  ['Zenith Bank', '057'],
].map(([name, code]) => ({ name, code, slug: name.toLowerCase().replace(/\W+/g, '-'), active: true }));

const mock: typeof real = {
  listBanks: async () => MOCK_BANKS,
  resolveAccount: async (_mode, accountNumber) => {
    if (accountNumber === '0000000000') {
      throw badRequest('account_not_found', 'We could not find that account. Check the bank and account number.');
    }
    return { account_number: accountNumber, account_name: 'ADEOLA MOTORS LTD (MOCK)' };
  },
  createSubaccount: async (to) => {
    logger.info({ mode: modeOf(to), account: accountOf(to) }, '🏦 [MOCK] Paystack subaccount created');
    return { subaccount_code: `ACCT_mock${randomString(10).toLowerCase()}` };
  },
  updateSubaccount: async (_mode, code) => ({ subaccount_code: code }),
  // A local "pay" page stands in for Paystack's checkout (frontend /sandbox/mock-pay).
  initialize: async (_mode, input) => {
    const page = new URL(`/sandbox/mock-pay/${encodeURIComponent(input.reference)}`, config.CHECKOUT_URL);
    page.search = new URLSearchParams({
      amount: input.amount.toString(),
      currency: input.currency,
      email: input.email,
      back: input.callback_url,
      cancel: input.cancel_url,
    }).toString();
    logger.info({ reference: input.reference, amount: input.amount.toString() }, '💳 [MOCK] Paystack payment started');
    return { authorization_url: page.toString(), access_code: `mock_${input.reference}`, reference: input.reference };
  },
  // What the mock pay page recorded (mockPayment below); not paid yet = "abandoned", like Paystack.
  verify: async (_mode, reference) => {
    const raw = await redis.get(mockKey(reference));
    if (!raw) {
      return { id: 0, status: 'abandoned', reference, amount: 0, currency: 'NGN', channel: null, fees: null, paid_at: null, gateway_response: 'The transaction was not completed' };
    }
    return JSON.parse(raw) as Verified;
  },
  // Succeeds, unless the sandbox asked for the next charge on this plan (or subscription) to fail (mockFailNext).
  chargeAuthorization: async (_mode, input) => {
    const planId = String(input.metadata.planId ?? input.metadata.subscriptionId ?? '');
    const fail = planId ? Boolean(await redis.del(mockFailKey(planId))) : false;
    logger.info({ reference: input.reference, amount: input.amount.toString(), fail }, '💳 [MOCK] Paystack saved card charged');
    return mockPayment({
      reference: input.reference,
      outcome: fail ? 'failed' : 'success',
      amount: input.amount,
      currency: input.currency,
      email: input.email,
      pvFee: input.transaction_charge,
      subaccount: input.subaccount,
    });
  },
  refund: async (_mode, input) => {
    logger.info({ reference: input.transaction, amount: input.amount.toString() }, '↩️ [MOCK] Paystack refund started');
    return { id: Math.floor(Math.random() * 1e9), status: 'pending', amount: Number(input.amount), currency: 'NGN' };
  },
  listTransactions: async (_mode, r) => {
    const all = await mockPaymentsBetween(r.from, r.to);
    const start = (r.page - 1) * r.perPage;
    return {
      rows: all.slice(start, start + r.perPage).map((v) => ({ reference: v.reference, status: v.status, amount: v.amount, currency: v.currency, paid_at: v.paid_at })),
      pageCount: Math.max(1, Math.ceil(all.length / r.perPage)),
    };
  },
  // One payout per store per day: the store's share of that day's successful mock payments.
  listSettlements: async (_mode, r) => {
    const days = new Map<string, Settlement>();
    for (const v of await mockPaymentsBetween(r.from, r.to)) {
      const code = v.subaccount?.subaccount_code;
      if (v.status !== 'success' || !code || (r.subaccount && r.subaccount !== code) || !v.paid_at) continue;
      const day = v.paid_at.slice(0, 10);
      const key = `${code}:${day}`;
      const s = days.get(key) ?? { id: `mock_${key}`, status: day < new Date().toISOString().slice(0, 10) ? 'success' : 'pending', currency: v.currency, total_amount: 0, total_processed: 0, total_fees: 0, settlement_date: `${day}T12:00:00.000Z`, subaccount: { subaccount_code: code } };
      s.total_amount += v.fees_split?.subaccount ?? 0;
      s.total_processed = (s.total_processed ?? 0) + v.amount;
      s.total_fees = (s.total_fees ?? 0) + (v.fees ?? 0);
      days.set(key, s);
    }
    const all = [...days.values()].sort((a, b) => String(b.settlement_date).localeCompare(String(a.settlement_date)));
    const start = (r.page - 1) * r.perPage;
    return { rows: all.slice(start, start + r.perPage), pageCount: Math.max(1, Math.ceil(all.length / r.perPage)) };
  },
};

/** Mock payments recorded between from and to (by the time they were recorded). */
async function mockPaymentsBetween(from: Date, to: Date): Promise<Verified[]> {
  const refs = await redis.zrangebyscore(MOCK_INDEX, from.getTime(), to.getTime());
  const out: Verified[] = [];
  for (const ref of refs) {
    const raw = await redis.get(mockKey(ref));
    if (raw) out.push(JSON.parse(raw) as Verified);
  }
  return out;
}

// ---------------------------------------------------------------- mock payments

const mockKey = (reference: string) => `mockpay:${reference}`;
const mockFailKey = (planId: string) => `mockfail:${planId}`;
const MOCK_INDEX = 'mockpay:index';

/** Sandbox: the next saved-card charge on this plan (or subscription id) is declined (mock mode only). */
export async function mockFailNext(planId: string): Promise<void> {
  await redis.set(mockFailKey(planId), '1', 'EX', 7 * 24 * 3600);
}

export interface MockPaymentInput {
  reference: string;
  outcome: 'success' | 'failed';
  /** minor units */
  amount: bigint;
  currency: string;
  email: string;
  /** PennyVault's cut that /pay asked for */
  pvFee: bigint;
  subaccount: string | null;
}

/**
 * Record a payment on the mock "Paystack" (the dev pay page, and tests), and return the
 * verify answer it will give from now on. Fees use the published Paystack pricing estimate.
 */
export async function mockPayment(input: MockPaymentInput): Promise<Verified> {
  const fee = estimatePaystackFee(input.amount, input.currency);
  const ok = input.outcome === 'success';
  const v: Verified = {
    id: Math.floor(Math.random() * 1e9),
    status: ok ? 'success' : 'failed',
    reference: input.reference,
    amount: Number(input.amount),
    currency: input.currency,
    channel: 'card',
    fees: ok ? Number(fee) : null,
    fees_split: ok ? { paystack: Number(fee), integration: Number(input.pvFee), subaccount: Number(input.amount - fee - input.pvFee) } : null,
    paid_at: ok ? new Date().toISOString() : null,
    gateway_response: ok ? 'Approved' : 'Declined',
    customer: { email: input.email },
    subaccount: input.subaccount ? { subaccount_code: input.subaccount } : null,
    authorization: {
      authorization_code: `AUTH_mock${randomString(12).toLowerCase()}`,
      bin: '408408',
      last4: '4081',
      exp_month: '12',
      exp_year: '2030',
      channel: 'card',
      card_type: 'visa',
      bank: 'TEST BANK',
      reusable: ok,
      // same email = same pretend card, like Paystack's fingerprint for the same card
      signature: `SIG_mock${crypto.createHash('sha256').update(input.email).digest('hex').slice(0, 16)}`,
    },
  };
  await redis.set(mockKey(input.reference), JSON.stringify(v), 'EX', 24 * 3600);
  // so the mock can list payments and payouts by time, like Paystack's list endpoints
  await redis.zadd(MOCK_INDEX, Date.now(), input.reference);
  await redis.zremrangebyscore(MOCK_INDEX, 0, Date.now() - 24 * 3_600_000);
  return v;
}

export const paystack = config.PAYSTACK_MOCK ? mock : real;
```
