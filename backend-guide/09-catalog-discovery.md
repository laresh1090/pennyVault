# 09. Catalog and website discovery

At the end of this chapter merchants can manage a catalog of items, and our server can read
products (name, price, picture, variants) **from the merchant's own website**, safely, so they
don't type everything twice.

Full files: [lib/safe-fetch.ts](appendix/backend/src/lib/safe-fetch.ts.md),
[services/product-extract.ts](appendix/backend/src/services/product-extract.ts.md),
[services/discovery.ts](appendix/backend/src/services/discovery.ts.md),
[services/plan-options.ts](appendix/backend/src/services/plan-options.ts.md),
[routes/merchant/catalog.ts](appendix/backend/src/routes/merchant/catalog.ts.md).

---

## 1. The problem this solves

The widget sits on a shop page that says "₦1,250,000". If we believed that number, a shopper
could open the browser's developer tools, change it to "₦1,250", and buy a TV for ₦1,250 a month.

So **prices never come from the shopper's browser.** They come from:
1. the merchant's **catalog** in PennyVault (typed in), or
2. the product page **read by our own server** (discovery). A shopper can edit their own copy of
   a page, but not the copy our server downloads.

The browser may still send a **hint** ("the price I see is X"). If X does not match what we know,
we re-read the page (at most every 5 minutes). The hint never becomes the price.

## 2. lib/safe-fetch.ts: reading URLs from the internet safely

**The danger: SSRF (server-side request forgery).** If our server fetches any URL it is given,
an attacker could make it fetch `http://169.254.169.254/` (the cloud provider's metadata, which
can hold credentials), `http://localhost:6379` (our Redis), or other machines on our private
network.

`fetchMerchantPage(url, opts)` defends in layers:

| Check | How |
|---|---|
| Only the merchant's websites | `onAllowedSite(url, merchant.allowedDomains)`. `www.` ignored, port must match |
| HTTPS only | Plain `http:` only for localhost with `allowPrivate` (development) |
| No credentials in URLs | `https://user:pass@...` refused |
| Every IP address must be public | Resolve the name; **if any** address is private/loopback/link-local/multicast/reserved, refuse. IPv4 hidden inside IPv6 (`::ffff:10.0.0.1`) is unwrapped and checked too |
| Connect to the address we checked | A custom `lookup` makes the connection use the exact IP we validated. This stops **DNS rebinding** (the name answering a public IP to our check, then a private IP when we connect) |
| Redirects | At most 3, and **each hop is checked again** from the top |
| Time limit | 6 s by default |
| Size limit | 2 MB by default, checked on `Content-Length` **and** while streaming |
| Content type | HTML (or XML for sitemaps) only |

Failures throw `FetchBlocked` with a `reason`: `bad_url`, `not_allowed_domain`, `insecure`,
`private_address`, `dns_failed`, `too_many_redirects`, `timeout`, `too_large`, `not_html`,
`http_error`, `network`.

The blocked ranges include: `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`,
`169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, multicast and reserved; IPv6 `::1`,
`fc00::/7`, `fe80::/10`, `ff00::/8` and more. Anything that does not parse as an IP counts as
private.

`DISCOVERY_ALLOW_PRIVATE=true` (development only, refused in production) lets the demo shop on
`http://localhost:5600` be read.

The `resolve` option lets tests replace DNS (see `test/integration/safe-fetch.test.ts`).

## 3. services/product-extract.ts: finding the product in HTML

Most shops already publish structured product data for Google Shopping. We read it, in order of
trust:

1. **JSON-LD**: `<script type="application/ld+json">` with `@type` `Product`, `ProductGroup` or
   `IndividualProduct`. Shopify, WooCommerce, Wix, Yoast and Rank Math produce this. It also
   handles `@graph`, `mainEntity`, `offers` lists, `AggregateOffer`, `priceSpecification`, and
   `hasVariant` (variants with their own prices).
2. **Meta tags**: `product:price:amount` / `og:price:amount`, `og:title`, `og:image`,
   `product:price:currency`.
3. **Microdata**: `itemprop="price"`, `"priceCurrency"`, `"name"`, `"image"`, `"sku"`.

It returns:
```ts
{ name, priceKobo, currency, imageUrl, sku, variants: [{ name, sku, priceKobo, ref }], via: 'json-ld' | 'meta' | 'microdata' }
```
or `null` when the page has no product with a price.

**`parsePrice`** understands what pages actually contain:

| Input | Kobo |
|---|---|
| `1250000` (number) | `125000000` |
| `"1,250,000.00"` | `125000000` |
| `"₦1,250,000"` | `125000000` |
| `"1.250.000,50"` (European style) | `125000050` |
| `"12,5"` | `1250` |
| a range (`AggregateOffer` low ≠ high, no offer list) | ignored: a range can't be priced safely |

When there are several offers, the **lowest** price is the default ("from"), and the variants
are kept so the shopper's actual choice can be matched later with **`pickVariant`** (by the
`?variant=` id in the URL, then SKU, then price).

Other details: HTML entities are decoded; text is trimmed and limited in length; image URLs are
made absolute and upgraded to https; at most 50 variants.

## 4. services/discovery.ts: keeping catalog items in step with pages

Settings (`PlanRules.discovery`):

| Setting | What happens to a product found on the site |
|---|---|
| `OFF` | Ignored. Only items typed into the catalog |
| `REVIEW` (default) | Saved with `needsReview = true, reviewReason = 'new'`. Not offered until the merchant approves |
| `AUTO` | Offered straight away (still within the store's price limits) |

### `discoverProduct(merchant, rules, pageUrl, { hintPriceKobo?, force?, fetcher? })`

1. Discovery off → `discovery_off`. Normalise the URL (`normalizePageUrl`). Not on an allowed
   website → `not_allowed_domain`.
2. Find the existing item by `(merchantId, pageUrl)`. If it is hidden (`active = false`) →
   `hidden`. **Hidden items are never brought back** by a shopper visiting the page.
3. **Use the stored item without reading** when it was read less than **6 hours** ago
   (`FRESH_MS`), unless the browser's hint price is unknown **and** the last read is at least
   **5 minutes** old (`RECHECK_MIN_MS`).
4. A page where we recently found no product is not read again for 10 minutes
   (`disc:none:` key).
5. **One read per page at a time**: a Redis lock `SET disc:lock:... NX EX 20`. If another
   request holds it, use the existing item, or answer `busy`.
6. **Per-website budget**: at most 60 reads per minute per merchant and host, so a busy page
   can't make us hammer the merchant's server.
7. Read and extract. If the read fails and an item exists, keep offering the last known price
   and just update `lastCheckedAt`.
8. Currency on the page differs from the store's → `currency_mismatch`.
9. Save (below).

### Saving, and the 25% price-drop rule

New item: `upsert` it with `source: 'website'`, waiting for review unless discovery is AUTO.

Existing item whose price changed:
- **A rise, or a drop of 25% or less** → apply it at once.
- **A drop of more than 25%** (`BIG_DROP_BPS = 2_500`) → **not applied**. It is kept in
  `pendingPriceKobo` with `reviewReason = 'price_drop'`. The merchant must approve it.

Why? A typo on the shop ("₦12,000" instead of "₦1,200,000") must not let someone buy an item for
1% of its price.

While a drop is held, the widget shows the item as **unavailable** (`price_changed`). Quoting
the old price would overcharge the buyer, and the new one might be a mistake (chapter 11). If the
page goes back to the live price, the hold is lifted automatically.

**`knownPrice(product, price)`** decides whether a hint matches: it compares against the
**pending** price if there is one (that is what the page last said), else the live price, else
any variant's price. This means that when a shop restores its price, the shopper's hint no longer
matches, which triggers a re-read, which lifts the hold.

### Importing a whole site: `runImport`

1. **Find product pages** (`findProductPages`): try `/sitemap.xml`, `/sitemap_index.xml`,
   `/wp-sitemap.xml`, `/product-sitemap.xml`. Sitemap indexes: prefer child sitemaps with
   "product" in the name (up to 3). Otherwise keep URLs that look like products
   (`/product/`, `/products/`, `/shop/`, `/item/`, `/p/`). No sitemap: collect such links from
   the home page.
2. At most **50 pages** (`IMPORT_MAX`), read by **3 workers** at a time.
3. Discovery OFF is treated as REVIEW for an import the merchant asked for.
4. Progress is kept in Redis (`disc:import:<merchantId>`, 1 hour) as
   `{ status, site, found, checked, added, updated, skipped, message?, startedAt, finishedAt? }`.

## 5. services/plan-options.ts: plans for one item

A merchant can give one item its own plan settings (a generator on 12 months, phones on 3 only):
```ts
{ tenures?: number[], markupBpsByTenure?: { "12": 1500 }, minFirstPaymentBps?: number }
```
- `planOptionsSchema` (zod, `.strict()`, so unknown keys are refused): tenures 2 to 24 (1 to 12
  of them, sorted, unique), markup 0 to 5,000 bps, first payment 0 to 9,000 bps.
- `readPlanOptions(value)` parses stored JSON. **Anything malformed is ignored** and the store's
  rules apply.
- `rulesForItem(rules, options)` lays the item's options over the store's rules. Markups are
  **merged** (an item can change the 12-month rate and keep the store's 6-month rate).

## 6. Catalog endpoints (routes/merchant/catalog.ts)

Called "catalog" because "products" already means Installments / Affiliates / Harjota. Items are
shared by test and live mode.

| Endpoint | Role | What it does |
|---|---|---|
| `GET /catalog?q=&status=active\|review\|archived\|all` | read | List (max 500) + `reviewCount` |
| `POST /catalog` | settings | Add an item: `{ name, sku?, priceKobo, imageUrl?, active?, planOptions? }` |
| `PUT /catalog/:id` | settings | Update. **Website items keep the name, price and image from the page**: those fields are ignored |
| `DELETE /catalog/:id` | settings | Delete; or **archive** (`active = false`) if any checkout used it or it came from the website |
| `POST /catalog/:id/approve` | settings | Offer a new item / accept a held price drop |
| `POST /catalog/:id/reject` | settings | New item → hidden. Price drop → dropped, the current price stays |
| `POST /catalog/:id/recheck` | settings | Read its page again now (`force`) |
| `POST /catalog/import { url }` | settings | Start a site import (answers `202`, runs in the background) |
| `GET /catalog/import` | read | Import progress |
| `GET /agreement/preview` | read | The buyer agreement with sample numbers (chapter 10) |

Details worth knowing:
- `status=active` means "on offer": active items, **including** ones with a held price drop
  (they show as unavailable in the widget until decided), but **not** new items awaiting review.
- Item validation: name 2 to 160 characters; SKU letters/digits/`._-` up to 64; price above 0 and
  at most ₦10bn (a sanity limit); image must be `https://`.
- A duplicate SKU → `409 sku_taken` (from the database's unique constraint, via `isUniqueError`).
- `cleanOptions` drops markups for plan lengths the item doesn't offer; empty options become
  `null` (`Prisma.DbNull`) so the store's rules apply.
- Why archive instead of delete? Old checkouts point at the item and must still make sense; and
  a deleted website item would be added back on the next visit.
- Import refuses a site that is not an allowed website, and refuses to start while another import
  (less than 10 minutes old) is running.
- The import runs **after** the answer is sent (`void runImport(...)`). This is fine for now. Later it
  can move to the job worker (chapter 12).

## Check

Start the demo shop (`cd project/demo-shop && node server.mjs`, port 5600), allow
`http://localhost:5600` (chapter 08), make sure `DISCOVERY_ALLOW_PRIVATE=true`, then:

```bash
curl -b cj.txt -H "Content-Type: application/json" -d '{"url":"http://localhost:5600"}' \
  http://localhost:4000/v1/merchant/catalog/import
# 202 {"progress":{"status":"running",...}}

curl -b cj.txt http://localhost:4000/v1/merchant/catalog/import
# after a few seconds: {"progress":{"status":"done","found":...,"added":...}}

curl -b cj.txt "http://localhost:4000/v1/merchant/catalog?status=review"
# the demo shop's items, reviewReason "new"
```
Approve one with `POST /v1/merchant/catalog/<id>/approve`.
