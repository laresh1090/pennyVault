"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api, ApiError, type CatalogItem, type ImportProgress, type PlanOptions, type PlanRules } from "@/lib/api";
import { confirmAction, showError, showFieldErrors, type FieldIssue } from "@/lib/alerts";
import { currencySymbol, fromMinor, groupDigits, moneyExact, toMinor } from "@/lib/money";
import Modal from "@/components/ui/modal";
import { useDashboard } from "./dashboard-context";

/*
 * Installments > Products. Items customers can buy on installments:
 *   - found on the merchant's own website by the script tag (name, price, picture follow the page)
 *   - or typed in here
 * The price shoppers pay always comes from here (our server reads the website itself).
 */

type Status = "active" | "review" | "archived" | "all";

const ITEM_TENURES = [2, 3, 4, 5, 6, 9, 12, 18, 24];

interface Draft {
  id?: string;
  source: "manual" | "website";
  pageUrl: string | null;
  name: string;
  sku: string;
  price: string; // as typed, in major units
  imageUrl: string;
  active: boolean;
  customPlans: boolean;
  tenures: number[];
  markup: Record<string, string>; // "12" -> "15" (percent)
  minFirstPct: number;
}

function markupStrings(bps: Record<string, number>): Record<string, string> {
  return Object.fromEntries(Object.entries(bps).map(([t, v]) => [t, v ? String(v / 100) : ""]));
}

const emptyDraft = (rules: PlanRules | null): Draft => ({
  source: "manual",
  pageUrl: null,
  name: "",
  sku: "",
  price: "",
  imageUrl: "",
  active: true,
  customPlans: false,
  tenures: rules?.allowedTenures ?? [3, 6],
  markup: markupStrings(rules?.markupBpsByTenure ?? {}),
  minFirstPct: Math.round((rules?.minFirstPaymentBps ?? 0) / 100),
});

const pct = (s: string) => Number(s.replace(/[^0-9.]/g, ""));

const FIELD_LABELS: Record<string, string> = { name: "Item name", sku: "SKU", priceKobo: "Price", imageUrl: "Image link", planOptions: "Plans for this item" };
const FIELD_IDS: Record<string, string> = { name: "c-name", sku: "c-sku", priceKobo: "c-price", imageUrl: "c-image", planOptions: "c-plans" };

function hostOf(url: string | null): string {
  if (!url) return "";
  try {
    const u = new URL(url);
    return u.host + u.pathname;
  } catch {
    return url;
  }
}

export function CatalogView() {
  const { me, toast } = useDashboard();
  const currency = me.merchant.currency;
  const enabled = me.merchant.enabledProducts.includes("installments");

  const [status, setStatus] = useState<Status>("active");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<CatalogItem[] | null>(null);
  const [reviewCount, setReviewCount] = useState(0);
  const [rules, setRules] = useState<PlanRules | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [invalid, setInvalid] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  // search after the person stops typing
  useEffect(() => {
    const t = window.setTimeout(() => setQuery(q.trim()), 250);
    return () => window.clearTimeout(t);
  }, [q]);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ status });
      if (query) params.set("q", query);
      const res = await api<{ items: CatalogItem[]; reviewCount: number }>(`/v1/merchant/catalog?${params}`);
      setItems(res.items);
      setReviewCount(res.reviewCount);
      setLoadError(null);
    } catch (e) {
      setLoadError((e as ApiError).message);
    }
  }, [status, query]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reload when the filters change
    void load();
  }, [load]);

  useEffect(() => {
    if (!enabled) return;
    api<PlanRules>("/v1/merchant/rules").then(setRules).catch(() => {});
  }, [enabled]);

  const openNew = () => {
    setInvalid({});
    setDraft(emptyDraft(rules));
  };
  const openEdit = (it: CatalogItem) => {
    setInvalid({});
    const base = emptyDraft(rules);
    const o = it.planOptions;
    setDraft({
      ...base,
      id: it.id,
      source: it.source,
      pageUrl: it.pageUrl,
      name: it.name,
      sku: it.sku ?? "",
      price: groupDigits(fromMinor(it.priceKobo)),
      imageUrl: it.imageUrl ?? "",
      active: it.active,
      customPlans: Boolean(o),
      tenures: o?.tenures ?? base.tenures,
      markup: { ...base.markup, ...markupStrings(o?.markupBpsByTenure ?? {}) },
      minFirstPct: o?.minFirstPaymentBps !== undefined ? Math.round(o.minFirstPaymentBps / 100) : base.minFirstPct,
    });
  };
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setDraft((d) => (d ? { ...d, [k]: v } : d));
    setInvalid((i) => ({ ...i, [k === "price" ? "priceKobo" : k === "tenures" || k === "markup" ? "planOptions" : k]: false }));
  };
  const toggleTenure = (t: number) => {
    if (!draft) return;
    set("tenures", draft.tenures.includes(t) ? draft.tenures.filter((x) => x !== t) : [...draft.tenures, t].sort((a, b) => a - b));
  };

  /** Plan options to send: null = the store's plans. */
  function planOptionsFor(d: Draft): PlanOptions | null {
    if (!d.customPlans) return null;
    const markupBpsByTenure = Object.fromEntries(d.tenures.map((t) => [String(t), d.markup[t]?.trim() ? Math.round(pct(d.markup[t]) * 100) : 0]));
    return { tenures: d.tenures, markupBpsByTenure, minFirstPaymentBps: d.minFirstPct * 100 };
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const fromSite = draft.source === "website";
    const priceKobo = toMinor(draft.price);
    const issues: FieldIssue[] = [];
    if (!fromSite) {
      if (draft.name.trim().length < 2) issues.push({ field: "c-name", label: "Item name", message: "Enter the item name (at least 2 characters)." });
      if (!priceKobo || priceKobo === "0") issues.push({ field: "c-price", label: "Price", message: "Enter the price, e.g. 250,000." });
      if (draft.imageUrl.trim() && !/^https:\/\//i.test(draft.imageUrl.trim())) issues.push({ field: "c-image", label: "Image link", message: "Use a link that starts with https://" });
    }
    if (draft.sku && !/^[A-Za-z0-9._-]+$/.test(draft.sku.trim())) issues.push({ field: "c-sku", label: "SKU", message: "Use letters, numbers, dots, dashes or underscores." });
    const badPlans = draft.customPlans && draft.tenures.length === 0;
    const badMarkup = draft.customPlans && draft.tenures.some((t) => draft.markup[t]?.trim() && !(pct(draft.markup[t]) >= 0 && pct(draft.markup[t]) <= 50));
    if (badPlans) issues.push({ field: "c-plans", label: "Plans for this item", message: "Pick at least one plan length." });
    if (badMarkup) issues.push({ field: "c-plans", label: "Price increase", message: "Use a price increase between 0% and 50%." });
    setInvalid({
      name: !fromSite && draft.name.trim().length < 2,
      priceKobo: !fromSite && (!priceKobo || priceKobo === "0"),
      sku: issues.some((i) => i.field === "c-sku"),
      imageUrl: issues.some((i) => i.field === "c-image"),
      planOptions: badPlans || badMarkup,
    });
    if (issues.length) return void showFieldErrors(issues);

    setBusy(true);
    const body: Record<string, unknown> = { sku: draft.sku.trim(), active: draft.active, planOptions: planOptionsFor(draft) };
    if (!fromSite) Object.assign(body, { name: draft.name.trim(), priceKobo, imageUrl: draft.imageUrl.trim() });
    try {
      if (draft.id) await api(`/v1/merchant/catalog/${draft.id}`, { method: "PUT", body });
      else await api("/v1/merchant/catalog", { body });
      toast(draft.id ? "Item updated" : "Item added");
      setDraft(null);
      await load();
    } catch (err) {
      const e = err as ApiError;
      const fe = Object.entries(e.fieldErrors);
      if (e.code === "sku_taken") {
        setInvalid((i) => ({ ...i, sku: true }));
        void showFieldErrors([{ field: "c-sku", label: "SKU", message: e.message }]);
      } else if (fe.length) {
        setInvalid(Object.fromEntries(fe.map(([k]) => [k, true])));
        void showFieldErrors(fe.map(([k, v]) => ({ field: FIELD_IDS[k] ?? k, label: FIELD_LABELS[k] ?? k, message: v })));
      } else void showError(e.message);
    } finally {
      setBusy(false);
    }
  };

  /** Run an item action and reload; the row shows a spinner meanwhile. */
  const act = async (it: CatalogItem, action: () => Promise<unknown>, done: string) => {
    setWorking(it.id);
    try {
      await action();
      toast(done);
      await load();
    } catch (e) {
      void showError((e as ApiError).message);
    } finally {
      setWorking(null);
    }
  };

  const approve = (it: CatalogItem) =>
    act(it, () => api(`/v1/merchant/catalog/${it.id}/approve`, { method: "POST" }), it.reviewReason === "price_drop" ? "New price accepted" : "Item now offered on installments");

  const reject = async (it: CatalogItem) => {
    if (it.reviewReason !== "price_drop") {
      const ok = await confirmAction(`Don't offer ${it.name}?`, "The installments button won't show on this item's page. You can offer it again from the Hidden tab.", "Don't offer");
      if (!ok) return;
    }
    await act(it, () => api(`/v1/merchant/catalog/${it.id}/reject`, { method: "POST" }), it.reviewReason === "price_drop" ? "Current price kept" : "Item hidden");
  };

  const recheck = (it: CatalogItem) => act(it, () => api(`/v1/merchant/catalog/${it.id}/recheck`, { method: "POST" }), "Checked your page again");

  const remove = async (it: CatalogItem) => {
    const fromSite = it.source === "website";
    const ok = await confirmAction(
      fromSite ? `Hide ${it.name}?` : `Remove ${it.name}?`,
      fromSite
        ? "The installments button won't show on this item's page. You can offer it again from the Hidden tab."
        : "If customers already started a checkout for this item it's archived instead, so their plans keep their history.",
      fromSite ? "Hide item" : "Remove item",
    );
    if (!ok) return;
    try {
      const res = await api<{ deleted?: boolean; archived?: boolean }>(`/v1/merchant/catalog/${it.id}`, { method: "DELETE" });
      toast(fromSite ? "Item hidden" : res.archived ? "Item archived" : "Item removed");
      await load();
    } catch (e) {
      void showError((e as ApiError).message);
    }
  };

  const restore = (it: CatalogItem) => act(it, () => api(`/v1/merchant/catalog/${it.id}`, { method: "PUT", body: { active: true } }), "Item offered again");

  const copy = async (text: string, what: string) => {
    await navigator.clipboard?.writeText(text).catch(() => {});
    toast(`${what} copied`);
  };

  if (!enabled) {
    return (
      <>
        <CatalogHead />
        <div className="d-card d-card-body fs-14">
          Turn on Installments in <Link className="d-link" href="/dashboard/settings#products">Settings → Products</Link> to build your catalog.
        </div>
      </>
    );
  }

  const discoveryOff = rules?.discovery === "OFF";
  const searching = Boolean(query) || status !== "active";
  const tabs: { s: Status; label: string }[] = [
    { s: "active", label: "Offered" },
    { s: "review", label: "Needs review" },
    { s: "archived", label: "Hidden" },
    { s: "all", label: "All" },
  ];

  return (
    <>
      <CatalogHead>
        <div className="d-flex gap-2 flex-wrap">
          <button type="button" className="d-btn" onClick={() => setImportOpen(true)}>
            <i className="fa-regular fa-globe"></i> Import from my website
          </button>
          <button type="button" className="d-btn primary" onClick={openNew}>
            <i className="fa-regular fa-plus"></i> Add item
          </button>
        </div>
      </CatalogHead>

      {reviewCount > 0 && status !== "review" && (
        <button type="button" className="d-note warn d-note-action mb-3" onClick={() => setStatus("review")}>
          <i className="fa-regular fa-bell"></i>
          <span>
            <b>{reviewCount === 1 ? "1 item needs" : `${reviewCount} items need`} your review.</b> We found {reviewCount === 1 ? "it" : "them"} on your website. Choose what to offer on installments.
          </span>
          <i className="fa-regular fa-arrow-right ms-auto"></i>
        </button>
      )}

      <div className="d-card">
        <div className="d-card-head d-catalog-tools">
          <div className="d-pills" role="tablist" aria-label="Show">
            {tabs.map(({ s, label }) => (
              <button key={s} type="button" role="tab" aria-selected={status === s} className={status === s ? "active" : undefined} onClick={() => setStatus(s)}>
                {label}
                {s === "review" && reviewCount > 0 && <span className="d-count">{reviewCount}</span>}
              </button>
            ))}
          </div>
          <div className="d-inline-search">
            <i className="fa-regular fa-magnifying-glass"></i>
            <input type="search" placeholder="Search name or SKU" aria-label="Search catalog" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>

        {loadError ? (
          <div className="d-card-body fs-14">{loadError}</div>
        ) : items === null ? (
          <div className="d-card-body text-center fs-14"><i className="fa-regular fa-spinner fa-spin id-color me-2"></i>Loading...</div>
        ) : items.length === 0 ? (
          status === "review" && !query ? (
            <div className="d-empty p-4">
              <div className="d-empty-icon"><i className="fa-regular fa-circle-check"></i></div>
              <h4>Nothing to review</h4>
              <p>
                {rules?.discovery === "AUTO"
                  ? "You offer items found on your website straight away. Only big price drops wait here."
                  : "New items the script tag finds on your website wait here for you."}
              </p>
            </div>
          ) : status === "active" && !query && reviewCount > 0 ? (
            <div className="d-empty p-4">
              <div className="d-empty-icon"><i className="fa-regular fa-list-check"></i></div>
              <h4>Nothing offered yet</h4>
              <p>We found {reviewCount === 1 ? "1 product" : `${reviewCount} products`} on your website. Choose which ones customers can buy on installments.</p>
              <button type="button" className="d-btn primary" onClick={() => setStatus("review")}>Review {reviewCount === 1 ? "it" : "them"}</button>
            </div>
          ) : searching ? (
            <div className="d-empty p-4">
              <div className="d-empty-icon"><i className="fa-regular fa-magnifying-glass"></i></div>
              <h4>No items found</h4>
              <p>Try another search or filter.</p>
            </div>
          ) : (
            <div className="d-empty">
              <div className="d-empty-icon"><i className="fa-regular fa-box-open"></i></div>
              <h4>No products yet</h4>
              <p>
                {discoveryOff
                  ? "Add the items customers can buy on installments."
                  : "Put the script tag on your website and we find your products as shoppers visit them. You can also import them all now, or add items by hand."}
              </p>
              <div className="d-flex gap-2 justify-content-center flex-wrap">
                <button type="button" className="d-btn" onClick={() => setImportOpen(true)}><i className="fa-regular fa-globe"></i> Import from my website</button>
                <button type="button" className="d-btn primary" onClick={openNew}><i className="fa-regular fa-plus"></i> Add item</button>
              </div>
            </div>
          )
        ) : (
          <div className="d-table-wrap">
            <table className="d-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>From</th>
                  <th className="num">Price</th>
                  <th>Plans</th>
                  <th>Status</th>
                  <th className="text-end"><span className="visually-hidden">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => {
                  const fromSite = it.source === "website";
                  const pendingNew = it.active && it.needsReview && it.reviewReason === "new";
                  const pendingDrop = it.active && it.needsReview && it.reviewReason === "price_drop";
                  return (
                    <tr key={it.id}>
                      <td>
                        <div className="d-item-cell">
                          <ItemThumb src={it.imageUrl} />
                          <div className="min-w-0">
                            <b>{it.name}</b>
                            <div className="d-item-meta">
                              {it.sku && <span>SKU {it.sku}</span>}
                              {it.variants.length > 1 && <span>{it.variants.length} options</span>}
                              <button type="button" className="d-id-copy" title="Copy product ID" onClick={() => void copy(it.id, "Product ID")}>
                                ID {it.id.slice(0, 8)}… <i className="fa-regular fa-copy"></i>
                              </button>
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>
                        {fromSite ? (
                          <a className="d-source" href={it.pageUrl ?? "#"} target="_blank" rel="noopener noreferrer" title={it.pageUrl ?? ""}>
                            <i className="fa-regular fa-globe"></i> <span>{hostOf(it.pageUrl)}</span>
                          </a>
                        ) : (
                          <span className="d-source muted"><i className="fa-regular fa-pen"></i> Added by you</span>
                        )}
                      </td>
                      <td className="num text-nowrap">
                        {it.variants.length > 1 && <span className="text-muted fs-12">from </span>}
                        {moneyExact(it.priceKobo, currency)}
                        {pendingDrop && it.pendingPriceKobo && <div className="d-price-pending">Page now says {moneyExact(it.pendingPriceKobo, currency)}. Paused until you choose</div>}
                      </td>
                      <td className="fs-13 text-nowrap">{it.planOptions ? <span className="d-badge blue">Own plans</span> : <span className="text-muted">Store plans</span>}</td>
                      <td>
                        {!it.active ? (
                          <span className="d-badge">Hidden</span>
                        ) : pendingNew ? (
                          <span className="d-badge amber">Needs review</span>
                        ) : pendingDrop ? (
                          <span className="d-badge amber">Price drop</span>
                        ) : (
                          <span className="d-badge green">Offered</span>
                        )}
                      </td>
                      <td className="text-end text-nowrap">
                        {working === it.id ? (
                          <i className="fa-regular fa-spinner fa-spin id-color"></i>
                        ) : pendingNew ? (
                          <>
                            <button type="button" className="d-btn sm primary" onClick={() => void approve(it)}>Offer</button>{" "}
                            <button type="button" className="d-btn sm" onClick={() => void reject(it)}>Don&apos;t offer</button>{" "}
                            <button type="button" className="d-btn sm" aria-label={`Edit ${it.name}`} onClick={() => openEdit(it)}><i className="fa-regular fa-pen"></i></button>
                          </>
                        ) : pendingDrop ? (
                          <>
                            <button type="button" className="d-btn sm primary" onClick={() => void approve(it)}>Accept new price</button>{" "}
                            <button type="button" className="d-btn sm" onClick={() => void reject(it)}>Keep current</button>
                          </>
                        ) : it.active ? (
                          <>
                            <button type="button" className="d-btn sm" onClick={() => openEdit(it)}>Edit</button>{" "}
                            {fromSite && (
                              <>
                                <button type="button" className="d-btn sm" title="Read the page again now" aria-label={`Check ${it.name} again`} onClick={() => void recheck(it)}><i className="fa-regular fa-rotate"></i></button>{" "}
                              </>
                            )}
                            <button type="button" className="d-btn sm" aria-label={fromSite ? `Hide ${it.name}` : `Remove ${it.name}`} title={fromSite ? "Hide" : "Remove"} onClick={() => void remove(it)}>
                              <i className={`fa-regular ${fromSite ? "fa-eye-slash" : "fa-trash-can"}`}></i>
                            </button>
                          </>
                        ) : (
                          <button type="button" className="d-btn sm" onClick={() => void restore(it)}>Offer again</button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal
        open={draft !== null}
        title={draft?.id ? "Edit item" : "Add item"}
        width={600}
        onClose={() => !busy && setDraft(null)}
        footer={
          <>
            <button type="button" className="d-btn" onClick={() => setDraft(null)} disabled={busy}>Cancel</button>
            <button type="submit" form="catalog-form" className="d-btn primary" disabled={busy}>{busy ? "Saving..." : draft?.id ? "Save changes" : "Add item"}</button>
          </>
        }
      >
        {draft && (
          <form id="catalog-form" noValidate onSubmit={save}>
            <div className="row g-3">
              {draft.source === "website" ? (
                <div className="col-12">
                  <div className="d-note">
                    <i className="fa-regular fa-globe"></i>
                    <span>
                      <b>{draft.name}</b> ({currencySymbol(currency)}{draft.price}). The name, price and picture come from{" "}
                      <a className="d-link" href={draft.pageUrl ?? "#"} target="_blank" rel="noopener noreferrer">your product page</a>. Change them on your website and PennyVault follows.
                    </span>
                  </div>
                </div>
              ) : (
                <>
                  <div className="col-12 d-field mb-0" data-field="c-name">
                    <label htmlFor="c-name">Item name</label>
                    <input id="c-name" className={`d-input${invalid.name ? " is-invalid" : ""}`} maxLength={160} placeholder="e.g. Toyota Corolla 2019" value={draft.name} onChange={(e) => set("name", e.target.value)} />
                  </div>
                  <div className="col-sm-6 d-field mb-0" data-field="c-price">
                    <label htmlFor="c-price">Price</label>
                    <div className={`pv-affix${invalid.priceKobo ? " is-invalid" : ""}`}>
                      <span>{currencySymbol(currency)}</span>
                      <input id="c-price" inputMode="decimal" placeholder="0" value={draft.price} onChange={(e) => set("price", groupDigits(e.target.value))} />
                    </div>
                  </div>
                </>
              )}
              <div className={`${draft.source === "website" ? "col-12" : "col-sm-6"} d-field mb-0`} data-field="c-sku">
                <label htmlFor="c-sku">SKU <span className="d-optional">optional</span></label>
                <input id="c-sku" className={`d-input${invalid.sku ? " is-invalid" : ""}`} maxLength={64} placeholder="COR-2019" value={draft.sku} onChange={(e) => set("sku", e.target.value)} />
                {draft.source === "website" && <div className="d-hint">Lets a button anywhere on your site name this item with <code>data-product</code>.</div>}
              </div>
              {draft.source !== "website" && (
                <div className="col-12 d-field mb-0" data-field="c-image">
                  <label htmlFor="c-image">Image link <span className="d-optional">optional</span></label>
                  <input id="c-image" className={`d-input${invalid.imageUrl ? " is-invalid" : ""}`} inputMode="url" placeholder="https://yourshop.com/images/item.jpg" value={draft.imageUrl} onChange={(e) => set("imageUrl", e.target.value)} />
                  <div className="d-hint">Shown to the customer at checkout.</div>
                </div>
              )}

              <div className="col-12 d-field mb-0" data-field="c-plans">
                <div className="d-subhead mt-1">Installment plans for this item</div>
                <div className="d-radio-cards" role="radiogroup" aria-label="Installment plans for this item">
                  <button type="button" role="radio" aria-checked={!draft.customPlans} className={!draft.customPlans ? "active" : undefined} onClick={() => set("customPlans", false)}>
                    <i className="fa-regular fa-store"></i>
                    <span>
                      <b>Use my store&apos;s plans</b>
                      <small>{rules ? `${rules.allowedTenures.join(", ")} months` : "From Settings → Products"}</small>
                    </span>
                  </button>
                  <button type="button" role="radio" aria-checked={draft.customPlans} className={draft.customPlans ? "active" : undefined} onClick={() => set("customPlans", true)}>
                    <i className="fa-regular fa-sliders"></i>
                    <span>
                      <b>Set plans for this item</b>
                      <small>Its own plan lengths, price increase and first payment</small>
                    </span>
                  </button>
                </div>
              </div>

              {draft.customPlans && (
                <>
                  <div className="col-12 d-field mb-0">
                    <label>Plan lengths</label>
                    <div className={`pv-choices pv-choices-sm${invalid.planOptions && draft.tenures.length === 0 ? " is-invalid" : ""}`}>
                      {ITEM_TENURES.map((t) => (
                        <button key={t} type="button" className={draft.tenures.includes(t) ? "active" : undefined} aria-pressed={draft.tenures.includes(t)} onClick={() => toggleTenure(t)}>
                          {t} mo
                        </button>
                      ))}
                    </div>
                  </div>
                  {draft.tenures.length > 0 && (
                    <div className="col-12 d-field mb-0">
                      <label>Price increase per plan length</label>
                      <div className="row g-2">
                        {draft.tenures.map((t) => (
                          <div key={t} className="col-6 col-md-4">
                            <div className={`pv-affix${invalid.planOptions && draft.markup[t] && !(pct(draft.markup[t]) <= 50) ? " is-invalid" : ""}`}>
                              <span>{t} mo</span>
                              <input
                                inputMode="decimal"
                                placeholder="0"
                                aria-label={`Price increase for ${t}-month plans, in percent`}
                                value={draft.markup[t] ?? ""}
                                onChange={(e) => set("markup", { ...draft.markup, [t]: e.target.value.replace(/[^0-9.]/g, "") })}
                              />
                              <span>%</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="col-sm-6 d-field mb-0">
                    <label htmlFor="c-first">Minimum first payment</label>
                    <select id="c-first" className="d-input" value={draft.minFirstPct} onChange={(e) => set("minFirstPct", Number(e.target.value))}>
                      <option value={0}>Equal payments</option>
                      {[10, 20, 25, 30, 40, 50].map((p) => (
                        <option key={p} value={p}>At least {p}% upfront</option>
                      ))}
                    </select>
                  </div>
                </>
              )}

              {draft.id && (
                <div className="col-12">
                  <label className="d-check">
                    <input type="checkbox" checked={draft.active} onChange={(e) => set("active", e.target.checked)} />
                    <span>Offer this item on installments</span>
                  </label>
                </div>
              )}
            </div>
          </form>
        )}
      </Modal>

      <ImportModal
        open={importOpen}
        sites={me.merchant.allowedDomains}
        onClose={() => setImportOpen(false)}
        onDone={(p) => {
          void load();
          if (p.added > 0) setStatus(rules?.discovery === "AUTO" ? "active" : "review");
        }}
      />
    </>
  );
}

function CatalogHead({ children }: { children?: React.ReactNode }) {
  return (
    <div className="d-head">
      <div>
        <h2>Products</h2>
        <p>Items customers can buy on installments. We read them from your website, or you add them here.</p>
      </div>
      {children}
    </div>
  );
}

/** Item picture, or a box icon when there's no picture or the link is broken. */
function ItemThumb({ src }: { src: string | null }) {
  const [broken, setBroken] = useState(false);
  if (!src || broken) return <span className="d-item-ph"><i className="fa-regular fa-box"></i></span>;
  return <img src={src} alt="" loading="lazy" onError={() => setBroken(true)} />;
}

// ---------------------------------------------------------------- import from website

function ImportModal({ open, sites, onClose, onDone }: { open: boolean; sites: string[]; onClose: () => void; onDone: (p: ImportProgress) => void }) {
  const [site, setSite] = useState("");
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [starting, setStarting] = useState(false);

  // While an import runs, ask for its progress every second.
  useEffect(() => {
    if (progress?.status !== "running") return;
    const t = window.setTimeout(async () => {
      try {
        const res = await api<{ progress: ImportProgress | null }>("/v1/merchant/catalog/import");
        if (!res.progress) return;
        setProgress(res.progress);
        if (res.progress.status !== "running") onDone(res.progress);
      } catch {
        setProgress((p) => (p ? { ...p } : p)); // try again
      }
    }, 1000);
    return () => window.clearTimeout(t);
  }, [progress, onDone]);

  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- start fresh each time the modal opens
    setSite((s) => s || sites[0] || "");
    setProgress(null);
  }, [open, sites]);

  const start = async (e: React.FormEvent) => {
    e.preventDefault();
    setStarting(true);
    try {
      const res = await api<{ progress: ImportProgress }>("/v1/merchant/catalog/import", { body: { url: site } });
      setProgress(res.progress);
    } catch (err) {
      const e = err as ApiError;
      void showFieldErrors([{ field: "imp-site", label: "Website", message: e.fieldErrors.url ?? e.message }]);
    } finally {
      setStarting(false);
    }
  };

  const running = progress?.status === "running";
  const pctDone = progress && progress.found ? Math.round((progress.checked / progress.found) * 100) : running ? 5 : 100;

  return (
    <Modal
      open={open}
      title="Import from my website"
      onClose={() => !starting && onClose()}
      footer={
        progress && !running ? (
          <button type="button" className="d-btn primary" onClick={onClose}>Done</button>
        ) : (
          <>
            <button type="button" className="d-btn" onClick={onClose} disabled={starting}>{running ? "Close (keeps going)" : "Cancel"}</button>
            {!progress && (
              <button type="submit" form="import-form" className="d-btn primary" disabled={starting || !site.trim()}>
                {starting ? "Starting..." : "Find my products"}
              </button>
            )}
          </>
        )
      }
    >
      {!progress ? (
        <form id="import-form" noValidate onSubmit={start}>
          <p className="fs-14 mb-3">
            We read up to 50 product pages on your website and add the products we find. They wait in <b>Needs review</b> until you choose what to offer on installments.
          </p>
          <div className="d-field mb-0" data-field="imp-site">
            <label htmlFor="imp-site">Your website</label>
            {sites.length > 1 ? (
              <select id="imp-site" className="d-input" value={site} onChange={(e) => setSite(e.target.value)}>
                {sites.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            ) : (
              <input id="imp-site" className="d-input" placeholder="https://yourshop.com" value={site} onChange={(e) => setSite(e.target.value)} />
            )}
            <div className="d-hint">
              Must be one of your websites in <Link className="d-link" href="/dashboard/settings#integration">Settings → Integration</Link>.
            </div>
          </div>
        </form>
      ) : (
        <div className="fs-14">
          <div className="d-progress" role="progressbar" aria-label="Import progress" aria-valuenow={pctDone} aria-valuemin={0} aria-valuemax={100}>
            <span style={{ width: `${pctDone}%` }}></span>
          </div>
          {running ? (
            <p className="mt-3 mb-0">
              <i className="fa-regular fa-spinner fa-spin id-color me-2"></i>
              {progress.found ? `Reading product pages: ${progress.checked} of ${progress.found}` : `Looking for product pages on ${progress.site}...`}
            </p>
          ) : progress.status === "failed" ? (
            <p className="mt-3 mb-0 text-danger">{progress.message}</p>
          ) : (
            <div className="mt-3">
              <p className="mb-2">
                <b>Finished.</b> We checked {progress.checked} page{progress.checked === 1 ? "" : "s"} on {progress.site}.
              </p>
              <ul className="d-plain-list">
                <li><i className="fa-regular fa-circle-plus id-color"></i> {progress.added} new product{progress.added === 1 ? "" : "s"}</li>
                {progress.updated > 0 && <li><i className="fa-regular fa-rotate"></i> {progress.updated} already in your catalog, updated</li>}
                {progress.skipped > 0 && <li><i className="fa-regular fa-circle-minus"></i> {progress.skipped} page{progress.skipped === 1 ? "" : "s"} without a price we could read</li>}
              </ul>
              {progress.message && <p className="mt-2 mb-0 text-muted">{progress.message}</p>}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
