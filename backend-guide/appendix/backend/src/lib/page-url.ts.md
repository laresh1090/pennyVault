# backend/src/lib/page-url.ts

Copy this file to `project/backend/src/lib/page-url.ts`. 29 lines. Generated from the real code: do not edit here.

```ts
/** Product page URLs in one canonical form. Pure. */

const TRACKING = /^(utm_.*|fbclid|gclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|_ga|_gl|srsltid|ref|ref_src|igshid|si)$/i;
const VARIANT = /^(variant|attribute_.*)$/i;

/**
 * One product page = one URL, however the shopper arrived: no #hash, no tracking or variant
 * parameters, other parameters sorted. The variant (Shopify ?variant=123) is returned separately.
 */
export function normalizePageUrl(raw: string): { url: string; variantRef: string | null } | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  u.hash = '';
  const variantRef = u.searchParams.get('variant');
  const kept = [...u.searchParams.entries()].filter(([k]) => !TRACKING.test(k) && !VARIANT.test(k)).sort(([a], [b]) => a.localeCompare(b));
  u.search = '';
  for (const [k, v] of kept) u.searchParams.append(k, v);
  const url = u.toString();
  if (url.length > 1000) return null;
  return { url, variantRef };
}

```
