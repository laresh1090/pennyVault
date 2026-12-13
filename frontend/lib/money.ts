/** Money in the merchant's own currency. Amounts from the API are in minor units (kobo, cents...). */

const cache = new Map<string, Intl.NumberFormat>();

function fmt(currency: string, digits: number) {
  const key = `${currency}:${digits}`;
  let f = cache.get(key);
  if (!f) {
    try {
      f = new Intl.NumberFormat("en", { style: "currency", currency, currencyDisplay: "narrowSymbol", maximumFractionDigits: digits, minimumFractionDigits: 0 });
    } catch {
      f = new Intl.NumberFormat("en", { style: "currency", currency: "NGN", currencyDisplay: "narrowSymbol", maximumFractionDigits: digits });
    }
    cache.set(key, f);
  }
  return f;
}

/** 1500000 (minor units) in NGN -> "₦15,000" */
export const money = (minor: number | string | bigint, currency = "NGN", digits = 0) => fmt(currency, digits).format(Number(minor) / 100);

/** Exact amount for prices: no decimals when whole ("₦12,500"), otherwise both ("₦12,500.50"). */
export function moneyExact(minor: number | string | bigint, currency = "NGN"): string {
  const v = Number(minor);
  if (v % 100 === 0) return money(v, currency, 0);
  return new Intl.NumberFormat("en", { style: "currency", currency, currencyDisplay: "narrowSymbol", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v / 100);
}

/** "NGN" -> "₦", "USD" -> "$", "XOF" -> "F CFA" */
export function currencySymbol(currency = "NGN"): string {
  return fmt(currency, 0).formatToParts(0).find((p) => p.type === "currency")?.value ?? currency;
}

/**
 * What a person typed ("12,500", "12500.5", "₦1,200,000.00") -> minor units as a string ("1250000"),
 * the API's money format. null if it isn't an amount (or has more than 2 decimals).
 */
const HUNDRED = BigInt(100);
const ZERO = BigInt(0);

export function toMinor(input: string): string | null {
  const clean = input.replace(/[\s,]/g, "").replace(/^[^\d.]+/, "");
  const m = /^(\d{1,13})(?:\.(\d{0,2}))?$/.exec(clean);
  if (!m) return null;
  const minor = BigInt(m[1]) * HUNDRED + BigInt((m[2] ?? "").padEnd(2, "0") || "0");
  return minor.toString();
}

/** Minor units -> an editable amount: "1250000" -> "12500", "1250050" -> "12500.50" */
export function fromMinor(minor: string | number | bigint | null | undefined): string {
  if (minor === null || minor === undefined || minor === "") return "";
  const v = BigInt(minor);
  const whole = v / HUNDRED;
  const cents = v % HUNDRED;
  return cents === ZERO ? whole.toString() : `${whole}.${cents.toString().padStart(2, "0")}`;
}

/** Group digits while typing: "1250000.5" -> "1,250,000.5" (keeps what the person typed after the point). */
export function groupDigits(input: string): string {
  const clean = input.replace(/[^\d.]/g, "");
  const [whole, ...rest] = clean.split(".");
  const grouped = whole.replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return rest.length ? `${grouped}.${rest.join("").slice(0, 2)}` : grouped;
}
