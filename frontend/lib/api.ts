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

// ---------------------------------------------------------------- test / live

const MODE_KEY = "pv_mode";
export type DashboardMode = "test" | "live";

/** Which data the merchant dashboard shows: test (default) or live. Kept in this browser. */
export function dashboardMode(): DashboardMode {
  if (typeof window === "undefined") return "test";
  return window.localStorage.getItem(MODE_KEY) === "live" ? "live" : "test";
}

export function setDashboardMode(mode: DashboardMode): void {
  if (mode === "live") window.localStorage.setItem(MODE_KEY, "live");
  else window.localStorage.removeItem(MODE_KEY);
}

/** Dashboard calls carry the mode; the API refuses live until the business is approved. */
const usesMode = (path: string) => path.startsWith("/v1/merchant") || path.startsWith("/v1/auth/me");

export async function api<T>(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  const method = init.method ?? (init.body === undefined ? "GET" : "POST");
  const headers: Record<string, string> = { ...(usesMode(path) && dashboardMode() === "live" ? { "X-PV-Mode": "live" } : {}), ...init.headers };
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: "same-origin",
      // The API only accepts JSON for writes (its CSRF protection), so always send the header and a body.
      headers: method === "GET" ? headers : { "Content-Type": "application/json", ...headers },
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
  status: "ONBOARDING" | "PENDING_REVIEW" | "ACTIVE" | "SUSPENDED" | "REJECTED";
  liveEnabled: boolean;
  /** why the review was refused (REJECTED) */
  reviewNote: string | null;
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

/** The "Get started" list, and whether the business can ask for live mode. */
export interface Checklist {
  profile: boolean;
  bank: boolean;
  domain: boolean;
  testPlan: boolean;
  submitted: boolean;
  live: boolean;
  readyToSubmit: boolean;
}

export interface Me extends Session {
  mode: DashboardMode;
  checklist: Checklist;
}

/** Where a signed-in merchant belongs: back into the wizard if setup isn't finished, else the dashboard. */
export function homeFor(merchant: Merchant): string {
  return merchant.onboarding.complete ? "/dashboard" : "/onboarding";
}

// ---------------------------------------------------------------- Installments: catalog + rules

/** Money from the API is a string of minor units (kobo, cents): "1250000" = ₦12,500. */
export type Minor = string;

/** Per-item plan settings; anything missing uses the store's rules. */
export interface PlanOptions {
  tenures?: number[];
  markupBpsByTenure?: Record<string, number>;
  minFirstPaymentBps?: number;
}

export interface CatalogItem {
  id: string;
  name: string;
  sku: string | null;
  priceKobo: Minor;
  imageUrl: string | null;
  active: boolean;
  /** manual = typed in the dashboard; website = read from the merchant's product page */
  source: "manual" | "website";
  pageUrl: string | null;
  needsReview: boolean;
  reviewReason: "new" | "price_drop" | null;
  /** a big price drop read from the page, waiting for approval */
  pendingPriceKobo: Minor | null;
  planOptions: PlanOptions | null;
  variants: { name: string | null; sku: string | null; priceKobo: Minor }[];
  lastCheckedAt: string | null;
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ImportProgress {
  status: "running" | "done" | "failed";
  site: string;
  found: number;
  checked: number;
  added: number;
  updated: number;
  skipped: number;
  message?: string;
  startedAt: string;
  finishedAt?: string;
}

export type Discovery = "OFF" | "REVIEW" | "AUTO";

export interface AgreementSection {
  heading: string;
  paragraphs: string[];
  table?: [string, string][];
}

export interface Agreement {
  version: string;
  title: string;
  sections: AgreementSection[];
  consent: string;
  text?: string;
  hash: string;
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
  discovery: Discovery;
  termsText: string | null;
  defaultAction: DefaultAction;
  collectionsEmail: string | null;
}

/** What happens when a plan defaults (missed payments past the grace days). */
export type DefaultAction = "KEEP_CHARGING" | "STOP_CHARGING" | "COLLECTIONS" | "WRITE_OFF";

export interface ApiKeyView {
  mode: "test" | "live";
  publicKey: string;
  secretKeyHint: string;
  createdAt: string;
}
