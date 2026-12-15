/*
 * pv.js: the PennyVault script tag on a merchant's website.
 *
 *   <script src="https://js.pennyvault.com/v1/pv.js" data-key="pk_live_..." async></script>
 *
 * Where the button goes:
 *   <div data-pennyvault></div>                          the product on this page (read by our server)
 *   <div data-pennyvault data-product="SKU-or-id"></div> an item from the PennyVault catalog
 *   <div data-pennyvault data-price="180000" data-item="Rug"></div>   price on the page (only if the
 *                                                        store allows page prices; naira, not kobo)
 *   <div data-pennyvault data-session="<id>"></div>      a checkout the store's server made with its
 *                                                        secret key (POST /v1/sessions): its price only
 *   nothing at all: on a product page the button places itself under "Add to cart"
 *   <a href="#" data-pennyvault-portal>My installments</a>   the buyer's plans with THIS store
 *                                                        (overlay; a new tab on small screens)
 *
 * The price shown and charged always comes from PennyVault's server. What this script reads
 * from the page is only a hint (which variant, has the price changed?).
 *
 * Rules: never throw onto the merchant's page, never break their layout (Shadow DOM), stay
 * invisible if anything goes wrong (in test mode, say why so the merchant can fix it).
 */

declare const __PV_API__: string;
declare const __PV_VERSION__: string;

interface WidgetConfig {
  store: { name: string; slug: string; logoUrl: string | null };
  mode: 'test' | 'live';
  currency: string;
  available: boolean;
  reason: string | null;
  discovery: 'off' | 'review' | 'auto';
  checkoutOrigin: string;
}

interface Plan {
  tenure: number;
  firstChargeKobo: string;
  monthlyChargeKobo: string;
}

interface Resolved {
  available: boolean;
  reason?: string;
  message?: string;
  item?: { name: string; variantName: string | null; priceKobo: string; currency: string };
  from?: { tenure: number; monthlyChargeKobo: string };
  plans?: Plan[];
  /** a server-made session (data-session): open this, no new session */
  checkoutUrl?: string;
}

interface Hint {
  name?: string;
  priceKobo?: string;
  sku?: string;
  imageUrl?: string;
}

type Target = HTMLElement & { __pv?: Mount };

interface Mount {
  el: Target;
  root: ShadowRoot;
  lastUrl: string;
  data?: Resolved;
}

(function () {
  try {
    const w = window as unknown as Record<string, unknown>;
    if (w.PennyVault) return; // loaded twice
    const script = (document.currentScript as HTMLScriptElement | null) ?? document.querySelector<HTMLScriptElement>('script[data-key][src*="pv.js"]');
    const key = script?.getAttribute('data-key')?.trim();
    if (!key) return;
    const API = (script?.getAttribute('data-api') || __PV_API__).replace(/\/+$/, '');

    // ---------------------------------------------------------------- talking to PennyVault

    let configPromise: Promise<WidgetConfig | null> | null = null;
    function getConfig(): Promise<WidgetConfig | null> {
      if (!configPromise) {
        configPromise = fetch(`${API}/v1/widget/config?key=${encodeURIComponent(key!)}`, { credentials: 'omit' })
          .then((r) => (r.ok ? (r.json() as Promise<WidgetConfig>) : null))
          .catch(() => null);
      }
      return configPromise;
    }

    async function post<T>(path: string, body: unknown): Promise<{ ok: boolean; status: number; data: T | null }> {
      try {
        const r = await fetch(`${API}${path}?key=${encodeURIComponent(key!)}`, {
          method: 'POST',
          credentials: 'omit',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        return { ok: r.ok, status: r.status, data: (await r.json().catch(() => null)) as T | null };
      } catch {
        return { ok: false, status: 0, data: null };
      }
    }

    // ---------------------------------------------------------------- reading the page (hints only)

    /** "1,250,000.00" / 1250000 → "125000000" (minor units), or undefined. */
    function toMinor(value: unknown): string | undefined {
      if (typeof value === 'number') value = value.toFixed(2);
      if (typeof value !== 'string') return undefined;
      const s = value.replace(/[^\d.,]/g, '');
      const m = s.match(/^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2})\d*)?$/);
      if (!m) return undefined;
      const minor = m[1].replace(/,/g, '') + ((m[2] || '') + '00').slice(0, 2);
      const trimmed = minor.replace(/^0+/, '');
      return trimmed ? trimmed : undefined;
    }

    function types(n: Record<string, unknown>): string[] {
      const t = n['@type'];
      return (Array.isArray(t) ? t : [t]).filter((x): x is string => typeof x === 'string');
    }

    function pageProduct(): Hint | null {
      try {
        const variant = new URL(location.href).searchParams.get('variant');
        const nodes: Record<string, unknown>[] = [];
        const walk = (v: unknown, depth: number) => {
          if (!v || depth > 5) return;
          if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
          if (typeof v !== 'object') return;
          const n = v as Record<string, unknown>;
          nodes.push(n);
          if (n['@graph']) walk(n['@graph'], depth + 1);
        };
        document.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
          try {
            walk(JSON.parse(s.textContent || ''), 0);
          } catch {
            /* broken JSON-LD on the page */
          }
        });
        for (const n of nodes) {
          if (!types(n).some((t) => t === 'Product' || t === 'ProductGroup')) continue;
          const offers = (Array.isArray(n.offers) ? n.offers : n.offers ? [n.offers] : []) as Record<string, unknown>[];
          const chosen = (variant && offers.find((o) => typeof o.url === 'string' && o.url.indexOf(`variant=${variant}`) >= 0)) || offers[0];
          const image = Array.isArray(n.image) ? n.image[0] : n.image;
          return {
            name: typeof n.name === 'string' ? n.name : undefined,
            priceKobo: chosen ? toMinor(chosen.price) : undefined,
            sku: chosen && typeof chosen.sku === 'string' ? chosen.sku : typeof n.sku === 'string' ? n.sku : undefined,
            imageUrl: typeof image === 'string' ? image : undefined,
          };
        }
        const meta = (p: string) => document.querySelector<HTMLMetaElement>(`meta[property="${p}"],meta[name="${p}"]`)?.content;
        const metaPrice = meta('product:price:amount') || meta('og:price:amount');
        if (metaPrice) return { name: meta('og:title') || document.title, priceKobo: toMinor(metaPrice), imageUrl: meta('og:image') };
      } catch {
        /* fall through */
      }
      return null;
    }

    function hintFor(el: HTMLElement): Hint | undefined {
      const d = el.dataset;
      if (d.price || d.item) return { name: d.item, priceKobo: toMinor(d.price), imageUrl: d.image, sku: d.sku };
      return pageProduct() ?? undefined;
    }

    function requestBody(el: HTMLElement) {
      return { product: el.dataset.product || undefined, pageUrl: location.href, hint: hintFor(el), merchantRef: el.dataset.ref || undefined };
    }

    // ---------------------------------------------------------------- drawing the button

    function money(minor: string, currency: string): string {
      const n = Number(minor) / 100;
      try {
        return new Intl.NumberFormat('en-NG', { style: 'currency', currency, minimumFractionDigits: 0, maximumFractionDigits: n % 1 ? 2 : 0 }).format(n);
      } catch {
        return `${currency} ${n.toLocaleString()}`;
      }
    }

    const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

    const STYLE = `
      :host{all:initial;display:block;margin:12px 0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
      .pv{display:flex;flex-direction:column;gap:6px;align-items:flex-start}
      button{all:unset;box-sizing:border-box;cursor:pointer;display:inline-flex;align-items:center;gap:10px;padding:12px 18px;border-radius:10px;
        background:#0E8F62;color:#fff;font:600 15px/1.2 inherit;font-family:inherit;transition:background .15s,transform .05s}
      button:hover{background:#0b7a53}button:active{transform:translateY(1px)}
      button:focus-visible{outline:3px solid #86efac;outline-offset:2px}
      button[disabled]{opacity:.7;cursor:progress}
      .mark{display:inline-grid;place-items:center;width:22px;height:22px;border-radius:6px;background:rgba(255,255,255,.18);font-weight:800;font-size:13px}
      .sub{font-size:13px;line-height:1.4;color:#475569}.sub b{color:#0f172a}
      .test{display:inline-block;margin-left:6px;padding:1px 6px;border-radius:4px;background:#fef3c7;color:#92400e;font-size:11px;font-weight:700;vertical-align:1px}
      .note{font-size:12.5px;line-height:1.4;color:#92400e;background:#fffbeb;border:1px dashed #f59e0b;border-radius:8px;padding:8px 10px;max-width:420px}
      .err{font-size:13px;color:#b91c1c}
    `;

    function draw(m: Mount, cfg: WidgetConfig) {
      const d = m.data;
      if (!d || !d.available || !d.from || !d.item) {
        // In test mode tell the merchant why there's no button; shoppers on live sites see nothing.
        m.root.innerHTML =
          cfg.mode === 'test' && d?.message
            ? `<style>${STYLE}</style><div class="note"><b>PennyVault (test mode):</b> ${esc(d.message)}</div>`
            : '';
        return;
      }
      const monthly = money(d.from.monthlyChargeKobo, d.item.currency);
      m.root.innerHTML = `<style>${STYLE}</style><div class="pv">
        <button type="button" part="button"><span class="mark">P</span>Pay in installments</button>
        <div class="sub">From <b>${esc(monthly)}</b>/month for ${d.from.tenure} months with PennyVault${cfg.mode === 'test' ? '<span class="test">TEST</span>' : ''}</div>
        <div class="err" hidden></div></div>`;
      m.root.querySelector('button')!.addEventListener('click', () => void checkout(m));
    }

    async function refresh(m: Mount) {
      const cfg = await getConfig();
      if (!cfg) return;
      const session = m.el.dataset.session;
      if (session) {
        // the store's server set the price: "server sessions only" stores work here too
        m.lastUrl = location.href;
        const r = await post<Resolved>(`/v1/widget/session/${encodeURIComponent(session)}`, { pageUrl: location.href });
        m.data = r.data ?? undefined;
        draw(m, cfg);
        return;
      }
      if (!cfg.available) {
        m.data = { available: false, message: cfg.mode === 'test' ? 'Installments are not set up for this store yet.' : undefined };
        draw(m, cfg);
        return;
      }
      m.lastUrl = location.href;
      const r = await post<Resolved>('/v1/widget/resolve', requestBody(m.el));
      m.data = r.data ?? undefined;
      draw(m, cfg);
      // Our server may still be reading a brand-new page: try once more shortly.
      if (r.data?.reason === 'busy') setTimeout(() => void refresh(m), 2500);
    }

    // ---------------------------------------------------------------- checkout

    let overlay: HTMLDivElement | null = null;

    function closeOverlay() {
      if (!overlay) return;
      overlay.remove();
      overlay = null;
      document.documentElement.style.overflow = '';
      window.removeEventListener('message', onMessage);
      document.removeEventListener('keydown', onKey);
    }

    let checkoutOrigin = '';
    function onMessage(e: MessageEvent) {
      if (e.origin !== checkoutOrigin) return; // only our own checkout page
      const type = e.data && typeof e.data === 'object' ? (e.data as { type?: string }).type : undefined;
      // the checkout loaded and shows its own close button: hide our fallback one
      if (type === 'pv:ready') overlay?.querySelector<HTMLElement>('[data-pv-close]')?.style.setProperty('display', 'none');
      if (type === 'pv:success') window.dispatchEvent(new CustomEvent('pennyvault:success', { detail: e.data }));
      // On success the checkout shows its own "all set" screen; the buyer closes it from there.
      if (type === 'pv:close') closeOverlay();
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeOverlay();
    };

    function showOverlay(url: string, label = 'PennyVault checkout') {
      closeOverlay();
      overlay = document.createElement('div');
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-label', label);
      overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center';
      const frame = document.createElement('iframe');
      frame.src = url;
      frame.title = label;
      frame.allow = 'payment';
      frame.style.cssText = 'border:0;width:100%;height:100%;background:transparent';
      const close = document.createElement('button');
      close.type = 'button';
      close.setAttribute('aria-label', 'Close');
      close.setAttribute('data-pv-close', '');
      close.textContent = '×';
      close.style.cssText = 'position:absolute;top:10px;right:14px;width:38px;height:38px;border-radius:50%;border:0;background:#fff;color:#0f172a;font:400 26px/1 system-ui;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.2)';
      close.addEventListener('click', closeOverlay);
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeOverlay();
      });
      overlay.appendChild(frame);
      overlay.appendChild(close);
      document.body.appendChild(overlay);
      document.documentElement.style.overflow = 'hidden';
      window.addEventListener('message', onMessage);
      document.addEventListener('keydown', onKey);
    }

    async function checkout(m: Mount | { el: HTMLElement; root?: ShadowRoot; data?: Resolved }) {
      const cfg = await getConfig();
      if (!cfg) return;
      checkoutOrigin = cfg.checkoutOrigin;
      const button = m.root?.querySelector('button') ?? null;
      const err = m.root?.querySelector<HTMLElement>('.err') ?? null;
      // Small screens: a new tab. Open it now, while we still have the click, or browsers block it.
      const small = window.innerWidth < 480;
      const ready = 'data' in m ? m.data?.checkoutUrl : undefined;
      if (ready) {
        if (!small) showOverlay(ready);
        else if (!window.open(ready, '_blank')) location.href = ready; // pop-up blocked: go there
        return;
      }
      const tab = small ? window.open('', '_blank') : null;
      if (button) button.disabled = true;
      const r = await post<{ checkoutUrl: string; error?: { message: string } }>('/v1/checkout/sessions', requestBody(m.el));
      if (button) button.disabled = false;
      if (!r.ok || !r.data?.checkoutUrl) {
        tab?.close();
        const message = (r.data as { error?: { message?: string } } | null)?.error?.message || 'Installments are not available right now. Please try again.';
        if (err) {
          err.textContent = message;
          err.hidden = false;
        }
        return;
      }
      if (err) err.hidden = true;
      if (tab) tab.location.href = r.data.checkoutUrl;
      else if (small) location.href = r.data.checkoutUrl;
      else showOverlay(r.data.checkoutUrl);
    }

    // ---------------------------------------------------------------- finding places for the button

    const ADD_TO_CART = [
      'form[action*="/cart/add"] [type="submit"]', // Shopify
      '.single_add_to_cart_button', // WooCommerce
      'button[name="add-to-cart"]',
      '[data-add-to-cart]',
      'button.add-to-cart',
      '#add-to-cart',
    ];

    let autoPlaced = false;
    async function autoPlace() {
      if (autoPlaced || document.querySelector('[data-pennyvault]')) return;
      const cfg = await getConfig();
      if (!cfg || cfg.discovery === 'off' || !pageProduct()) return;
      for (const sel of ADD_TO_CART) {
        const anchor = document.querySelector<HTMLElement>(sel);
        if (!anchor) continue;
        const spot = document.createElement('div');
        spot.setAttribute('data-pennyvault', '');
        spot.setAttribute('data-pv-auto', '');
        const after = anchor.closest('form') ?? anchor;
        after.insertAdjacentElement('afterend', spot);
        autoPlaced = true;
        return;
      }
    }

    function mount(el: Target) {
      if (el.__pv || el.shadowRoot) return;
      const root = el.attachShadow({ mode: 'open' });
      el.__pv = { el, root, lastUrl: location.href };
      void refresh(el.__pv);
    }

    let scanTimer = 0;
    function scan() {
      window.clearTimeout(scanTimer);
      scanTimer = window.setTimeout(() => {
        try {
          document.querySelectorAll<Target>('[data-pennyvault]').forEach(mount);
          void autoPlace().then(() => document.querySelectorAll<Target>('[data-pennyvault]').forEach(mount));
        } catch {
          /* never break the page */
        }
      }, 50);
    }

    // A different variant usually changes the address (?variant=...): price the buttons again.
    let urlTimer = 0;
    function onUrlChange() {
      window.clearTimeout(urlTimer);
      urlTimer = window.setTimeout(() => {
        document.querySelectorAll<Target>('[data-pennyvault]').forEach((el) => {
          if (el.__pv && el.__pv.lastUrl !== location.href) void refresh(el.__pv);
        });
      }, 250);
    }
    for (const method of ['pushState', 'replaceState'] as const) {
      const original = history[method];
      history[method] = function (this: History, ...args: Parameters<History['pushState']>) {
        const result = original.apply(this, args);
        onUrlChange();
        return result;
      } as History['pushState'];
    }
    window.addEventListener('popstate', onUrlChange);

    // "My installments" links
    document.addEventListener(
      'click',
      (e) => {
        const link = (e.target as Element | null)?.closest?.('[data-pennyvault-portal]');
        if (!link) return;
        e.preventDefault();
        void openPortal();
      },
      true,
    );

    // The buyer's plans with this store only (the portal filters by the store's slug).
    async function openPortal() {
      const small = window.innerWidth < 480;
      const tab = small ? window.open('', '_blank') : null;
      const cfg = await getConfig();
      if (!cfg) return tab?.close();
      checkoutOrigin = cfg.checkoutOrigin;
      const url = `${cfg.checkoutOrigin}/account?store=${encodeURIComponent(cfg.store.slug)}`;
      if (tab) tab.location.href = url;
      else showOverlay(`${url}&embed=1`, 'PennyVault payment plans');
    }

    w.PennyVault = {
      version: __PV_VERSION__,
      /**
       * Open checkout for a catalog item or a page price: PennyVault.open({ product: "SKU" }),
       * or for a session the store's server made: PennyVault.open({ session: "<id>" }).
       */
      async open(opts: { product?: string; price?: string | number; item?: string; image?: string; ref?: string; session?: string } = {}) {
        if (opts.session) {
          const cfg = await getConfig();
          if (!cfg) return;
          checkoutOrigin = cfg.checkoutOrigin;
          const r = await post<Resolved>(`/v1/widget/session/${encodeURIComponent(opts.session)}`, { pageUrl: location.href });
          if (r.data?.checkoutUrl) return checkout({ el: document.createElement('div'), data: r.data });
          return;
        }
        const el = document.createElement('div');
        if (opts.product) el.dataset.product = opts.product;
        if (opts.price != null) el.dataset.price = String(opts.price);
        if (opts.item) el.dataset.item = opts.item;
        if (opts.image) el.dataset.image = opts.image;
        if (opts.ref) el.dataset.ref = opts.ref;
        return checkout({ el });
      },
      openPortal,
      /** Price every button again (after the page changed the product without changing the address). */
      refresh() {
        document.querySelectorAll<Target>('[data-pennyvault]').forEach((el) => el.__pv && void refresh(el.__pv));
      },
    };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scan);
    else scan();
    new MutationObserver((records) => {
      // ignore our own shadow-root changes; react to new placeholders
      if (records.some((r) => r.addedNodes.length)) scan();
    }).observe(document.documentElement, { childList: true, subtree: true });
    window.dispatchEvent(new CustomEvent('pennyvault:ready'));
  } catch {
    /* never break the merchant's page */
  }
})();
