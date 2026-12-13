/**
 * Tiny client for the PennyVault API.
 * Requests go to /api/* on this site; next.config.ts forwards them to the Express API,
 * so the session cookie (httpOnly, set by the API) stays first-party.
 */

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }

  /** Per-field messages from a 400 invalid_input response: { email: "Enter a valid email address" } */
  get fieldErrors(): Record<string, string> {
    if (this.code !== "invalid_input" || !this.details || typeof this.details !== "object") return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.details as Record<string, string[] | undefined>)) {
      if (v?.length) out[k] = v[0];
    }
    return out;
  }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const method = init.method ?? (init.body === undefined ? "GET" : "POST");
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: "same-origin",
      // The API only accepts JSON for writes (its CSRF protection), so always send the header and a body.
      headers: method === "GET" ? undefined : { "Content-Type": "application/json" },
      body: method === "GET" ? undefined : JSON.stringify(init.body ?? {}),
    });
  } catch {
    throw new ApiError(0, "network", "We couldn't reach PennyVault. Check your connection and try again.");
  }

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const err = json?.error;
    if (!err && res.status >= 500) {
      throw new ApiError(res.status, "unavailable", "PennyVault is not reachable right now. Please try again in a moment.");
    }
    throw new ApiError(res.status, err?.code ?? "error", err?.message ?? "Something went wrong. Please try again.", err?.details);
  }
  return json as T;
}

// ---------------------------------------------------------------- shapes returned by /v1/auth

export type ProductKey = "installments" | "affiliates" | "harjota";

export interface User {
  id: string;
  email: string;
  name: string;
  role: string;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
}

export interface Merchant {
  id: string;
  businessName: string;
  email: string;
  industry: string | null;
  country: string;
  currency: string;
  phone: string | null;
  rcNumber: string | null;
  status: string;
  liveEnabled: boolean;
  enabledProducts: string[];
  /** websites allowed to show the installments button, as origins ("https://shop.com") */
  allowedDomains: string[];
  bank: { bankName: string | null; accountName: string | null; accountNumberLast4: string } | null;
  onboarding: {
    needsBank: boolean; // Installments or Affiliates move money, so they need a payout account
    bankDone: boolean;
    setupDone: string[]; // products whose setup step is saved
    pendingSetup: ProductKey[]; // enabled products still to set up, in wizard order
    complete: boolean;
  };
}

export interface Session {
  user: User;
  merchant: Merchant;
}

export interface Me extends Session {
  mode: "test" | "live";
}

/** Where a signed-in merchant belongs: back into the wizard if setup isn't finished, else the dashboard. */
export function homeFor(merchant: Merchant): string {
  return merchant.onboarding.complete ? "/dashboard" : "/onboarding";
}

// ---------------------------------------------------------------- Installments: catalog + rules

/** Money from the API is a string of minor units (kobo, cents): "1250000" = ₦12,500. */
export type Minor = string;

export interface CatalogItem {
  id: string;
  name: string;
  sku: string | null;
  priceKobo: Minor;
  imageUrl: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export type PriceSource = "CATALOG_ONLY" | "PAGE_PRICE_WITH_LIMITS" | "SERVER_SESSION";

export interface PlanRules {
  allowedTenures: number[];
  markupBpsByTenure: Record<string, number>;
  minFirstPaymentBps: number;
  minPriceKobo: Minor;
  maxPriceKobo: Minor | null;
  feePaidBy: "MERCHANT" | "CUSTOMER";
  earlyPayoffDiscountBps: number;
  graceDays: number;
  lateFeeKobo: Minor;
  releasePolicy: "ON_FIRST_PAYMENT" | "ON_FULL_PAYMENT" | "MERCHANT_DECIDES";
  priceSource: PriceSource;
  termsText: string | null;
}

export interface ApiKeyView {
  mode: "test" | "live";
  publicKey: string;
  secretKeyHint: string;
  createdAt: string;
}
