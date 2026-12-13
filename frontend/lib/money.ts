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

/** "NGN" -> "₦", "USD" -> "$", "XOF" -> "F CFA" */
export function currencySymbol(currency = "NGN"): string {
  return fmt(currency, 0).formatToParts(0).find((p) => p.type === "currency")?.value ?? currency;
}
