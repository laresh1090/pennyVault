# demo-shop/server.mjs

Copy this file to `project/demo-shop/server.mjs`. 389 lines. Generated from the real code: do not edit here.

```js
/*
 * Kasa Home & Solar: a pretend online shop for trying the PennyVault widget the way a merchant
 * and their shoppers would. No dependencies: `node server.mjs` (port 5600, or PORT=...).
 *
 * Every product page publishes its product a different way, like real shops do:
 *
 *   /products/solar-inverter-5kva  JSON-LD product (Shopify/WooCommerce style); NO button placeholder,
 *                                   the widget places itself after "Add to cart"
 *   /products/smart-tv-55          JSON-LD product with a <div data-pennyvault> placeholder
 *   /products/office-chair         JSON-LD with two variants; picking one changes ?variant= in the URL
 *   /products/deep-freezer-300l    only Open Graph price tags; WooCommerce-style button
 *   /products/generator-3-5kva     no product data; button names a catalog SKU (data-product)
 *   /products/handwoven-rug        no product data; price written on the button (data-price)
 *
 *   /admin        the "shop owner" page: PennyVault key, API address, change prices
 *   /sitemap.xml  for "Import from my website"
 *
 * Settings are kept in state.json next to this file (not in git).
 * Also used by the API's integration tests: import { startDemoShop } from './server.mjs'.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATE_FILE = path.join(HERE, 'state.json');

export const PRODUCTS = [
  {
    slug: 'solar-inverter-5kva',
    name: 'Solar Inverter 5kVA (48V)',
    sku: 'KS-INV-5K',
    price: 1250000,
    kind: 'jsonld-auto',
    colour: '#0e8f62',
    blurb: 'Pure sine wave hybrid inverter with built-in MPPT charger. Powers a 3-bedroom flat through the night.',
    tests: 'Product data in JSON-LD. There is no PennyVault placeholder on this page: the widget should place its button under "Add to cart" by itself.',
  },
  {
    slug: 'smart-tv-55',
    name: '55" 4K Smart TV',
    sku: 'KS-TV-55',
    price: 650000,
    kind: 'jsonld',
    colour: '#334155',
    blurb: 'Ultra HD display, Netflix and YouTube built in, three HDMI ports and a voice remote.',
    tests: 'Product data in JSON-LD, with a <div data-pennyvault></div> placeholder where the button goes.',
  },
  {
    slug: 'office-chair',
    name: 'Ergonomic Office Chair',
    kind: 'variants',
    colour: '#b45309',
    blurb: 'Adjustable lumbar support, 4D armrests and a 120 kg rating. Choose mesh or leather.',
    variants: [
      { id: '111', name: 'Mesh, black', sku: 'KS-CH-MB', price: 95000 },
      { id: '222', name: 'Leather, brown', sku: 'KS-CH-LB', price: 150000 },
    ],
    tests: 'Two variants with different prices. Picking a variant changes ?variant= in the address; the button should follow the chosen price.',
  },
  {
    slug: 'deep-freezer-300l',
    name: 'Deep Freezer 300L',
    sku: 'KS-FRZ-300',
    price: 385000,
    kind: 'meta',
    colour: '#0369a1',
    blurb: 'Chest freezer with fast-freeze, lock and key, and 100 hours of cold retention during power cuts.',
    tests: 'No JSON-LD, only Open Graph price tags (product:price:amount). WooCommerce-style "Add to cart" button; the widget places itself.',
  },
  {
    slug: 'generator-3-5kva',
    name: 'Petrol Generator 3.5kVA',
    sku: 'KS-GEN-35',
    price: 420000,
    kind: 'catalog',
    colour: '#a21caf',
    blurb: 'Key start, 15-litre tank, runs 10 hours on a full tank at half load.',
    tests: 'No product data at all. The button names a catalog item by SKU (data-product="KS-GEN-35"): add that SKU in PennyVault → Products first.',
  },
  {
    slug: 'handwoven-rug',
    name: 'Handwoven Aso-oke Rug',
    price: 180000,
    kind: 'page',
    colour: '#be123c',
    blurb: 'Hand-loomed in Iseyin from cotton aso-oke strips. 2m by 3m.',
    tests: 'No product data. The price is written on the button (data-price). Only works if the store allows "prices from my web pages".',
  },
];

const DEFAULT_STATE = {
  key: '',
  api: 'http://localhost:4000',
  widget: 'http://localhost:3000/v1/pv.js',
  prices: {},
};

// ---------------------------------------------------------------- helpers

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const naira = (n) => '₦' + Number(n).toLocaleString('en-NG', { maximumFractionDigits: 2 });

function priceOf(state, slug, variantId) {
  const p = PRODUCTS.find((x) => x.slug === slug);
  const key = variantId ? `${slug}:${variantId}` : slug;
  if (state.prices[key] != null) return Number(state.prices[key]);
  if (variantId) return p.variants.find((v) => v.id === variantId).price;
  return p.price;
}

const fromPrice = (state, p) => (p.variants ? Math.min(...p.variants.map((v) => priceOf(state, p.slug, v.id))) : priceOf(state, p.slug));

function image(p) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect width="400" height="300" fill="${p.colour}"/><rect x="40" y="40" width="320" height="220" rx="24" fill="#fff" fill-opacity=".14"/><text x="200" y="165" font-family="Arial, sans-serif" font-size="28" font-weight="700" fill="#fff" text-anchor="middle">${esc(p.name.split(' ').slice(0, 3).join(' '))}</text></svg>`;
}

// ---------------------------------------------------------------- pages

const CSS = `
*{box-sizing:border-box}body{margin:0;font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1f2937;background:#f8fafc}
a{color:inherit}.wrap{max-width:1100px;margin:0 auto;padding:0 20px}
.demo{background:#fef3c7;border-bottom:1px solid #fcd34d;font-size:14px;padding:8px 0}.demo b{color:#92400e}
header{background:#fff;border-bottom:1px solid #e5e7eb}header .wrap{display:flex;align-items:center;gap:24px;height:68px}
.logo{font-weight:800;font-size:20px;text-decoration:none;color:#0f172a}.logo span{color:#ea580c}
nav{display:flex;gap:18px;margin-left:auto;font-size:15px}nav a{text-decoration:none;color:#475569}nav a:hover{color:#0f172a}
.cart-count{background:#ea580c;color:#fff;border-radius:999px;padding:0 7px;font-size:12px;margin-left:4px}
main{padding:32px 0 64px}h1{font-size:30px;margin:0 0 6px}.muted{color:#64748b}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:20px;margin-top:24px}
.card{background:#fff;border:1px solid #e5e7eb;border-radius:14px;overflow:hidden;text-decoration:none;transition:box-shadow .15s}
.card:hover{box-shadow:0 8px 24px rgba(15,23,42,.08)}.card img{width:100%;display:block;aspect-ratio:4/3}
.card div{padding:14px 16px}.card h3{margin:0 0 4px;font-size:16px}.price{font-weight:700;font-size:18px}
.product{display:grid;grid-template-columns:1fr 1fr;gap:40px;background:#fff;border:1px solid #e5e7eb;border-radius:16px;padding:28px}
.product img{width:100%;border-radius:12px}.product .price{font-size:28px;margin:10px 0 18px}
.buy{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:18px 0}
.btn{appearance:none;border:0;background:#0f172a;color:#fff;padding:13px 22px;border-radius:10px;font:600 15px system-ui;cursor:pointer}
.btn.alt{background:#ea580c}.qty{width:70px;padding:11px;border:1px solid #cbd5e1;border-radius:10px;font:inherit}
.variants{display:flex;gap:10px;margin:6px 0 4px}.variants label{border:1px solid #cbd5e1;border-radius:10px;padding:9px 14px;cursor:pointer;font-size:14px}
.variants input{display:none}.variants input:checked+span{font-weight:700}.variants label:has(input:checked){border-color:#0f172a;background:#f1f5f9}
.test{margin-top:22px;padding:12px 14px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;font-size:14px;color:#1e3a8a}
.panel{background:#fff;border:1px solid #e5e7eb;border-radius:16px;padding:24px;margin-bottom:20px}
.panel h2{margin:0 0 12px;font-size:20px}label.f{display:block;font-size:14px;font-weight:600;margin:12px 0 4px}
input.t{width:100%;padding:11px 12px;border:1px solid #cbd5e1;border-radius:10px;font:15px ui-monospace,Consolas,monospace}
table{width:100%;border-collapse:collapse}td,th{padding:9px 8px;border-bottom:1px solid #e5e7eb;text-align:left;font-size:14px}
ol li{margin:6px 0}.ok{color:#047857;font-weight:600}.bad{color:#b91c1c;font-weight:600}code{background:#f1f5f9;padding:1px 6px;border-radius:6px;font-size:13px}
@media(max-width:760px){.product{grid-template-columns:1fr;padding:18px}nav a.hide-sm{display:none}}
`;

function layout(state, title, body, { head = '' } = {}) {
  const script = state.key
    ? `<script src="${esc(state.widget)}" data-key="${esc(state.key)}" data-api="${esc(state.api)}" async></script>`
    : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} | Kasa Home &amp; Solar</title><style>${CSS}</style>${head}</head><body>
<div class="demo"><div class="wrap"><b>Demo shop</b> for testing PennyVault. ${
    state.key ? `Widget key <code>${esc(state.key.slice(0, 16))}…</code>` : '<a href="/admin">Add your PennyVault key</a> to switch the widget on.'
  }</div></div>
<header><div class="wrap"><a class="logo" href="/">Kasa <span>Home &amp; Solar</span></a>
<nav><a href="/">Shop</a><a href="/cart">Cart<span class="cart-count" id="cc">0</span></a><a href="#" data-pennyvault-portal>My installments</a><a class="hide-sm" href="/admin">Shop admin</a></nav></div></header>
<main><div class="wrap">${body}</div></main>
<script>
  const c=JSON.parse(localStorage.getItem('kasa-cart')||'[]');document.getElementById('cc').textContent=c.length;
  window.addEventListener('pennyvault:success',e=>{alert('PennyVault plan created: '+JSON.stringify(e.detail));});
</script>
${script}</body></html>`;
}

function homePage(state) {
  const cards = PRODUCTS.map(
    (p) => `<a class="card" href="/products/${p.slug}"><img src="/img/${p.slug}.svg" alt=""><div><h3>${esc(p.name)}</h3>
<div class="price">${p.variants ? 'From ' : ''}${naira(fromPrice(state, p))}</div></div></a>`,
  ).join('');
  return layout(state, 'Shop', `<h1>Power and home essentials</h1><p class="muted">Pay in full, or spread it over a few months with PennyVault.</p><div class="grid">${cards}</div>`);
}

function productJsonLd(state, p, origin) {
  const url = `${origin}/products/${p.slug}`;
  const base = { '@context': 'https://schema.org', '@type': 'Product', name: p.name, image: [`${origin}/img/${p.slug}.svg`], description: p.blurb, brand: { '@type': 'Brand', name: 'Kasa' } };
  if (p.variants) {
    return {
      ...base,
      offers: p.variants.map((v) => ({ '@type': 'Offer', name: v.name, sku: v.sku, price: priceOf(state, p.slug, v.id).toFixed(2), priceCurrency: 'NGN', availability: 'https://schema.org/InStock', url: `${url}?variant=${v.id}` })),
    };
  }
  return { ...base, sku: p.sku, offers: { '@type': 'Offer', price: priceOf(state, p.slug).toFixed(2), priceCurrency: 'NGN', availability: 'https://schema.org/InStock', url } };
}

function productPage(state, p, origin, query) {
  let head = '';
  let price = naira(fromPrice(state, p));
  let variantsHtml = '';
  let widgetHtml = '';
  let buyButton = `<form action="/cart/add" method="post" class="buy"><input type="hidden" name="id" value="${p.slug}"><input class="qty" type="number" name="qty" value="1" min="1"><button class="btn" type="submit" name="add">Add to cart</button></form>`;

  if (p.kind === 'jsonld' || p.kind === 'jsonld-auto' || p.kind === 'variants') {
    head += `<script type="application/ld+json">${JSON.stringify(productJsonLd(state, p, origin)).replace(/</g, '\\u003c')}</script>`;
  }
  if (p.kind === 'meta') {
    head += `<meta property="og:type" content="product"><meta property="og:title" content="${esc(p.name)}"><meta property="og:image" content="${origin}/img/${p.slug}.svg">
<meta property="product:price:amount" content="${priceOf(state, p.slug).toFixed(2)}"><meta property="product:price:currency" content="NGN">`;
    buyButton = `<form class="cart buy" method="post" action="/cart/add"><input type="hidden" name="id" value="${p.slug}"><input class="qty" type="number" name="qty" value="1" min="1"><button type="submit" name="add-to-cart" class="single_add_to_cart_button btn">Add to cart</button></form>`;
  }
  if (p.kind === 'variants') {
    const chosen = p.variants.find((v) => v.id === query.get('variant')) ?? p.variants[0];
    price = naira(priceOf(state, p.slug, chosen.id));
    variantsHtml = `<div class="muted" style="font-size:14px">Finish</div><div class="variants">${p.variants
      .map((v) => `<label><input type="radio" name="variant" value="${v.id}" data-price="${priceOf(state, p.slug, v.id)}" ${v.id === chosen.id ? 'checked' : ''}><span>${esc(v.name)}</span></label>`)
      .join('')}</div>
<script>document.querySelectorAll('input[name=variant]').forEach(r=>r.addEventListener('change',()=>{
  document.getElementById('price').textContent='₦'+Number(r.dataset.price).toLocaleString('en-NG');
  const u=new URL(location.href);u.searchParams.set('variant',r.value);history.replaceState(null,'',u);}));</script>`;
  }
  if (p.kind === 'jsonld' || p.kind === 'variants') widgetHtml = '<div data-pennyvault></div>';
  if (p.kind === 'catalog') widgetHtml = `<div data-pennyvault data-product="${esc(p.sku)}"></div>`;
  if (p.kind === 'page') {
    widgetHtml = `<div data-pennyvault data-price="${priceOf(state, p.slug)}" data-item="${esc(p.name)}" data-image="${origin}/img/${p.slug}.svg"></div>`;
  }

  const body = `<div class="product"><div><img src="/img/${p.slug}.svg" alt="${esc(p.name)}"></div><div>
<a class="muted" href="/" style="font-size:14px;text-decoration:none">← All products</a>
<h1>${esc(p.name)}</h1>${p.sku ? `<div class="muted" style="font-size:13px">SKU ${esc(p.sku)}</div>` : ''}
<div class="price" id="price">${price}</div>${variantsHtml}<p>${esc(p.blurb)}</p>${buyButton}${widgetHtml}
<div class="test"><b>What this page tests:</b> ${esc(p.tests)}</div></div></div>`;
  return layout(state, p.name, body, { head });
}

function cartPage(state) {
  const body = `<h1>Your cart</h1><div class="panel" id="cart"></div>
<script>
  const P=${JSON.stringify(PRODUCTS.map((p) => ({ slug: p.slug, name: p.name, price: fromPrice(state, p) })))};
  const c=JSON.parse(localStorage.getItem('kasa-cart')||'[]');const el=document.getElementById('cart');
  el.innerHTML=c.length?'<table>'+c.map(s=>{const p=P.find(x=>x.slug===s);return p?'<tr><td>'+p.name+'</td><td>₦'+p.price.toLocaleString('en-NG')+'</td></tr>':''}).join('')+'</table><p><button class="btn" onclick="localStorage.removeItem(\\'kasa-cart\\');location.reload()">Empty cart</button></p>':'<p class="muted">Your cart is empty.</p>';
</script>`;
  return layout(state, 'Cart', body);
}

function adminPage(state, saved) {
  const rows = PRODUCTS.flatMap((p) =>
    p.variants
      ? p.variants.map((v) => ({ key: `${p.slug}:${v.id}`, label: `${p.name} (${v.name})`, value: priceOf(state, p.slug, v.id), base: v.price }))
      : [{ key: p.slug, label: p.name, value: priceOf(state, p.slug), base: p.price }],
  )
    .map(
      (r) => `<tr><td>${esc(r.label)}</td><td><input class="t" style="max-width:160px" name="price:${esc(r.key)}" value="${r.value}" inputmode="numeric"></td><td class="muted">${
        r.value !== r.base ? `was ${naira(r.base)}` : ''
      }</td></tr>`,
    )
    .join('');
  const body = `<h1>Shop admin</h1><p class="muted">What the shop owner controls. Nothing here is part of PennyVault.</p>
${saved ? '<p class="ok">Saved.</p>' : ''}
<form method="post" action="/admin">
<div class="panel"><h2>1. Connect PennyVault</h2>
<ol>
<li>In PennyVault go to <b>Settings → Integration</b> and add <code>${esc(state.origin)}</code> to <b>Your websites</b>.</li>
<li>Copy your <b>public key</b> (starts with <code>pk_test_</code>) and paste it below.</li>
<li>Open any product page. With "approve each item" on, found items wait in <b>PennyVault → Products → Needs review</b>.</li>
</ol>
<label class="f" for="key">PennyVault public key</label><input class="t" id="key" name="key" value="${esc(state.key)}" placeholder="pk_test_...">
<label class="f" for="api">PennyVault API address</label><input class="t" id="api" name="api" value="${esc(state.api)}">
<label class="f" for="widget">Script address (pv.js)</label><input class="t" id="widget" name="widget" value="${esc(state.widget)}">
<p class="muted" style="font-size:13px">The script tag every page gets:<br><code>${esc(`<script src="${state.widget}" data-key="${state.key || 'pk_test_...'}" async></script>`)}</code></p>
</div>
<div class="panel"><h2>2. Prices on the shop (₦)</h2><p class="muted" style="font-size:14px">Change a price to see PennyVault follow it. A drop of more than 25% waits for your approval in PennyVault.</p>
<table>${rows}</table><p><label><input type="checkbox" name="reset" value="1"> Put every price back to the original</label></p></div>
<button class="btn alt" type="submit">Save</button></form>`;
  return layout(state, 'Shop admin', body);
}

function sitemap(origin) {
  const urls = ['/', ...PRODUCTS.map((p) => `/products/${p.slug}`)];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${origin}${u}</loc></url>`).join('')}</urlset>`;
}

// ---------------------------------------------------------------- server

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e5) req.destroy();
    });
    req.on('end', () => resolve(new URLSearchParams(data)));
  });
}

/**
 * Start the shop. `state` is kept in memory; pass `persist: true` to load/save state.json.
 * Returns { server, origin, state, close }.
 */
export async function startDemoShop({ port = 5600, host = '127.0.0.1', state: initial = {}, persist = false } = {}) {
  let state = { ...DEFAULT_STATE, ...initial, prices: { ...(initial.prices ?? {}) } };
  if (persist && fs.existsSync(STATE_FILE)) {
    try {
      state = { ...state, ...JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) };
    } catch {
      /* start fresh */
    }
  }
  const save = () => persist && fs.writeFileSync(STATE_FILE, JSON.stringify({ key: state.key, api: state.api, widget: state.widget, prices: state.prices }, null, 2));

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const origin = `http://${req.headers.host}`;
    state.origin = origin;
    const send = (status, type, body, headers = {}) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
      res.end(body);
    };
    try {
      if (req.method === 'GET' && url.pathname === '/') return send(200, 'text/html; charset=utf-8', homePage(state));
      const pm = url.pathname.match(/^\/products\/([a-z0-9-]+)\/?$/);
      if (req.method === 'GET' && pm) {
        const p = PRODUCTS.find((x) => x.slug === pm[1]);
        if (!p) return send(404, 'text/html; charset=utf-8', layout(state, 'Not found', '<h1>Not found</h1>'));
        return send(200, 'text/html; charset=utf-8', productPage(state, p, origin, url.searchParams));
      }
      const im = url.pathname.match(/^\/img\/([a-z0-9-]+)\.svg$/);
      if (req.method === 'GET' && im) {
        const p = PRODUCTS.find((x) => x.slug === im[1]);
        return p ? send(200, 'image/svg+xml', image(p), { 'Cache-Control': 'max-age=3600' }) : send(404, 'text/plain', 'not found');
      }
      if (req.method === 'GET' && url.pathname === '/sitemap.xml') return send(200, 'application/xml; charset=utf-8', sitemap(origin));
      if (req.method === 'GET' && url.pathname === '/cart') return send(200, 'text/html; charset=utf-8', cartPage(state));
      if (req.method === 'POST' && url.pathname === '/cart/add') {
        const form = await readBody(req);
        const slug = form.get('id');
        return send(200, 'text/html; charset=utf-8', `<script>const c=JSON.parse(localStorage.getItem('kasa-cart')||'[]');c.push(${JSON.stringify(slug)});localStorage.setItem('kasa-cart',JSON.stringify(c));location='/cart'</script>`);
      }
      if (req.method === 'GET' && url.pathname === '/admin') return send(200, 'text/html; charset=utf-8', adminPage(state, url.searchParams.has('saved')));
      if (req.method === 'POST' && url.pathname === '/admin') {
        const form = await readBody(req);
        state.key = (form.get('key') ?? '').trim();
        state.api = (form.get('api') ?? '').trim() || DEFAULT_STATE.api;
        state.widget = (form.get('widget') ?? '').trim() || DEFAULT_STATE.widget;
        state.prices = {};
        if (!form.get('reset')) {
          for (const [k, v] of form) {
            if (!k.startsWith('price:')) continue;
            const n = Number(String(v).replace(/[^\d.]/g, ''));
            const key = k.slice(6);
            const [slug, vid] = key.split(':');
            const p = PRODUCTS.find((x) => x.slug === slug);
            const base = vid ? p?.variants?.find((x) => x.id === vid)?.price : p?.price;
            if (p && n > 0 && n !== base) state.prices[key] = n;
          }
        }
        save();
        return send(303, 'text/plain', 'saved', { Location: '/admin?saved=1' });
      }
      // test hook: change prices without the form
      if (req.method === 'POST' && url.pathname === '/__test/prices') {
        const form = await readBody(req);
        state.prices = Object.fromEntries([...form].map(([k, v]) => [k, Number(v)]));
        return send(200, 'application/json', '{"ok":true}');
      }
      return send(404, 'text/html; charset=utf-8', layout(state, 'Not found', '<h1>Page not found</h1><p><a href="/">Back to the shop</a></p>'));
    } catch (e) {
      console.error(e);
      return send(500, 'text/plain', 'Something went wrong');
    }
  });

  await new Promise((resolve) => server.listen(port, host, resolve));
  const actual = server.address().port;
  // Merchants add "http://localhost:PORT" to their websites, so name it that way.
  const shopOrigin = `http://${host === '127.0.0.1' ? 'localhost' : host}:${actual}`;
  state.origin = shopOrigin;
  return {
    server,
    origin: shopOrigin,
    state,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

// `node server.mjs`
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 5600);
  startDemoShop({ port, persist: true }).then(({ origin }) => {
    console.log(`\n  Kasa Home & Solar (PennyVault demo shop) running at ${origin}`);
    console.log(`  Shop admin (paste your PennyVault key): ${origin}/admin\n`);
  });
}
```
