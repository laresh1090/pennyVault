import type { Mode } from '@prisma/client';
import { config } from '../config';
import { logger } from '../logger';
import { AppError, badRequest } from './errors';
import { randomString } from './crypto';

const BASE_URL = 'https://api.paystack.co';

export function paystackSecret(mode: Mode): string {
  const key = mode === 'LIVE' ? config.PAYSTACK_SECRET_KEY_LIVE : config.PAYSTACK_SECRET_KEY_TEST;
  if (!key) throw new AppError(503, 'paystack_not_configured', `Paystack ${mode.toLowerCase()} key is not set on the server.`);
  return key;
}

interface Envelope<T> {
  status: boolean;
  message: string;
  data: T;
}

async function request<T>(mode: Mode, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<Envelope<T>> {
  let res: Response;
  try {
    res = await fetch(BASE_URL + path, {
      method,
      headers: { Authorization: `Bearer ${paystackSecret(mode)}`, 'Content-Type': 'application/json' },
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
  subaccount: string;
  /** PennyVault's cut, minor units */
  transaction_charge: bigint;
  metadata: Record<string, unknown>;
}

export interface Initialized {
  authorization_url: string;
  access_code: string;
  reference: string;
}

// ---------------------------------------------------------------- real calls

const real = {
  listBanks: async (mode: Mode) => (await request<PaystackBank[]>(mode, 'GET', '/bank?country=nigeria&perPage=100')).data,

  resolveAccount: async (mode: Mode, accountNumber: string, bankCode: string) =>
    (
      await request<{ account_number: string; account_name: string }>(
        mode,
        'GET',
        `/bank/resolve?account_number=${encodeURIComponent(accountNumber)}&bank_code=${encodeURIComponent(bankCode)}`,
      )
    ).data,

  createSubaccount: async (mode: Mode, input: SubaccountInput) =>
    (await request<{ subaccount_code: string }>(mode, 'POST', '/subaccount', input)).data,

  updateSubaccount: async (mode: Mode, code: string, input: Partial<SubaccountInput>) =>
    (await request<{ subaccount_code: string }>(mode, 'PUT', `/subaccount/${encodeURIComponent(code)}`, input)).data,

  /**
   * Start a card payment. The store's subaccount receives the money and pays Paystack's fee
   * (bearer: subaccount); PennyVault's cut is the transaction_charge. Card only, so the
   * authorization can be reused for the monthly payments.
   */
  initialize: async (mode: Mode, input: InitializeInput) =>
    (
      await request<Initialized>(mode, 'POST', '/transaction/initialize', {
        email: input.email,
        amount: input.amount.toString(),
        currency: input.currency,
        reference: input.reference,
        callback_url: input.callback_url,
        subaccount: input.subaccount,
        transaction_charge: Number(input.transaction_charge),
        bearer: 'subaccount',
        channels: ['card'],
        metadata: { ...input.metadata, cancel_action: input.cancel_url },
      })
    ).data,
};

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
  createSubaccount: async (mode) => {
    logger.info({ mode }, '🏦 [MOCK] Paystack subaccount created');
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
};

export const paystack = config.PAYSTACK_MOCK ? mock : real;
