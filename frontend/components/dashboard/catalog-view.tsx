"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api, ApiError, type CatalogItem } from "@/lib/api";
import { confirmAction, showError, showFieldErrors, type FieldIssue } from "@/lib/alerts";
import { currencySymbol, fromMinor, groupDigits, moneyExact, toMinor } from "@/lib/money";
import Modal from "@/components/ui/modal";
import { useDashboard } from "./dashboard-context";

/*
 * Installments > Products: the merchant's catalog. With the default price protection the
 * widget only sells items from here, at the price saved here.
 */

type Status = "active" | "archived" | "all";

interface Draft {
  id?: string;
  name: string;
  sku: string;
  price: string; // as typed, in major units
  imageUrl: string;
  active: boolean;
}

const emptyDraft = (): Draft => ({ name: "", sku: "", price: "", imageUrl: "", active: true });

const FIELD_LABELS: Record<string, string> = { name: "Item name", sku: "SKU", priceKobo: "Price", imageUrl: "Image link" };
const FIELD_IDS: Record<string, string> = { name: "c-name", sku: "c-sku", priceKobo: "c-price", imageUrl: "c-image" };

export function CatalogView() {
  const { me, toast } = useDashboard();
  const currency = me.merchant.currency;
  const enabled = me.merchant.enabledProducts.includes("installments");

  const [status, setStatus] = useState<Status>("active");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<CatalogItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [invalid, setInvalid] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);

  // search after the person stops typing
  useEffect(() => {
    const t = window.setTimeout(() => setQuery(q.trim()), 250);
    return () => window.clearTimeout(t);
  }, [q]);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ status });
      if (query) params.set("q", query);
      const res = await api<{ items: CatalogItem[] }>(`/v1/merchant/catalog?${params}`);
      setItems(res.items);
      setLoadError(null);
    } catch (e) {
      setLoadError((e as ApiError).message);
    }
  }, [status, query]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reload when the filters change
    void load();
  }, [load]);

  const openNew = () => {
    setInvalid({});
    setDraft(emptyDraft());
  };
  const openEdit = (it: CatalogItem) => {
    setInvalid({});
    setDraft({ id: it.id, name: it.name, sku: it.sku ?? "", price: groupDigits(fromMinor(it.priceKobo)), imageUrl: it.imageUrl ?? "", active: it.active });
  };
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setDraft((d) => (d ? { ...d, [k]: v } : d));
    setInvalid((i) => ({ ...i, [k === "price" ? "priceKobo" : k]: false }));
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const priceKobo = toMinor(draft.price);
    const issues: FieldIssue[] = [];
    if (draft.name.trim().length < 2) issues.push({ field: "c-name", label: "Item name", message: "Enter the item name (at least 2 characters)." });
    if (!priceKobo || priceKobo === "0") issues.push({ field: "c-price", label: "Price", message: "Enter the price, e.g. 250,000." });
    if (draft.sku && !/^[A-Za-z0-9._-]+$/.test(draft.sku.trim())) issues.push({ field: "c-sku", label: "SKU", message: "Use letters, numbers, dots, dashes or underscores." });
    if (draft.imageUrl.trim() && !/^https:\/\//i.test(draft.imageUrl.trim())) issues.push({ field: "c-image", label: "Image link", message: "Use a link that starts with https://" });
    setInvalid({ name: draft.name.trim().length < 2, priceKobo: !priceKobo || priceKobo === "0", sku: issues.some((i) => i.field === "c-sku"), imageUrl: issues.some((i) => i.field === "c-image") });
    if (issues.length) return void showFieldErrors(issues);

    setBusy(true);
    const body = { name: draft.name.trim(), sku: draft.sku.trim(), priceKobo, imageUrl: draft.imageUrl.trim(), active: draft.active };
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

  const remove = async (it: CatalogItem) => {
    const ok = await confirmAction(
      `Remove ${it.name}?`,
      "If customers already started a checkout for this item it's archived instead, so their plans keep their history.",
      "Remove item",
    );
    if (!ok) return;
    try {
      const res = await api<{ deleted?: boolean; archived?: boolean }>(`/v1/merchant/catalog/${it.id}`, { method: "DELETE" });
      toast(res.archived ? "Item archived" : "Item removed");
      await load();
    } catch (e) {
      void showError((e as ApiError).message);
    }
  };

  const restore = async (it: CatalogItem) => {
    try {
      await api(`/v1/merchant/catalog/${it.id}`, { method: "PUT", body: { active: true } });
      toast("Item restored");
      await load();
    } catch (e) {
      void showError((e as ApiError).message);
    }
  };

  const copy = async (id: string) => {
    await navigator.clipboard?.writeText(id).catch(() => {});
    toast("Product ID copied");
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

  const searching = Boolean(query) || status !== "active";
  return (
    <>
      <CatalogHead>
        <button type="button" className="d-btn primary" onClick={openNew}>
          <i className="fa-regular fa-plus"></i> Add item
        </button>
      </CatalogHead>

      <div className="d-card">
        <div className="d-card-head d-catalog-tools">
          <div className="d-pills" role="tablist" aria-label="Show">
            {(["active", "archived", "all"] as Status[]).map((s) => (
              <button key={s} type="button" role="tab" aria-selected={status === s} className={status === s ? "active" : undefined} onClick={() => setStatus(s)}>
                {s === "active" ? "Active" : s === "archived" ? "Archived" : "All"}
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
          searching ? (
            <div className="d-empty p-4">
              <div className="d-empty-icon"><i className="fa-regular fa-magnifying-glass"></i></div>
              <h4>No items found</h4>
              <p>Try another search or filter.</p>
            </div>
          ) : (
            <div className="d-empty">
              <div className="d-empty-icon"><i className="fa-regular fa-box-open"></i></div>
              <h4>Add your first item</h4>
              <p>Items you add here can be sold on installments. The price always comes from here, so shoppers can&apos;t change it on your website.</p>
              <button type="button" className="d-btn primary" onClick={openNew}><i className="fa-regular fa-plus"></i> Add item</button>
            </div>
          )
        ) : (
          <div className="d-table-wrap">
            <table className="d-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>SKU</th>
                  <th>Product ID</th>
                  <th className="num">Price</th>
                  <th>Status</th>
                  <th className="text-end"><span className="visually-hidden">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => (
                  <tr key={it.id}>
                    <td>
                      <div className="d-item-cell">
                        <ItemThumb src={it.imageUrl} />
                        <b>{it.name}</b>
                      </div>
                    </td>
                    <td className="text-nowrap">{it.sku ??<span className="text-muted">-</span>}</td>
                    <td>
                      <button type="button" className="d-id-copy" title="Copy product ID" onClick={() => void copy(it.id)}>
                        {it.id.slice(0, 10)}… <i className="fa-regular fa-copy"></i>
                      </button>
                    </td>
                    <td className="num">{moneyExact(it.priceKobo, currency)}</td>
                    <td>{it.active ? <span className="d-badge green">Active</span> : <span className="d-badge">Archived</span>}</td>
                    <td className="text-end text-nowrap">
                      <button type="button" className="d-btn sm" onClick={() => openEdit(it)}>Edit</button>{" "}
                      {it.active ? (
                        <button type="button" className="d-btn sm" aria-label={`Remove ${it.name}`} onClick={() => void remove(it)}><i className="fa-regular fa-trash-can"></i></button>
                      ) : (
                        <button type="button" className="d-btn sm" onClick={() => void restore(it)}>Restore</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal
        open={draft !== null}
        title={draft?.id ? "Edit item" : "Add item"}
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
              <div className="col-sm-6 d-field mb-0" data-field="c-sku">
                <label htmlFor="c-sku">SKU <span className="d-optional">optional</span></label>
                <input id="c-sku" className={`d-input${invalid.sku ? " is-invalid" : ""}`} maxLength={64} placeholder="COR-2019" value={draft.sku} onChange={(e) => set("sku", e.target.value)} />
              </div>
              <div className="col-12 d-field mb-0" data-field="c-image">
                <label htmlFor="c-image">Image link <span className="d-optional">optional</span></label>
                <input id="c-image" className={`d-input${invalid.imageUrl ? " is-invalid" : ""}`} inputMode="url" placeholder="https://yourshop.com/images/item.jpg" value={draft.imageUrl} onChange={(e) => set("imageUrl", e.target.value)} />
                <div className="d-hint">Shown to the customer at checkout.</div>
              </div>
              {draft.id && (
                <div className="col-12">
                  <label className="d-check">
                    <input type="checkbox" checked={draft.active} onChange={(e) => set("active", e.target.checked)} />
                    <span>Available for installments</span>
                  </label>
                </div>
              )}
            </div>
          </form>
        )}
      </Modal>
    </>
  );
}

function CatalogHead({ children }: { children?: React.ReactNode }) {
  return (
    <div className="d-head">
      <div>
        <h2>Products</h2>
        <p>Items customers can buy on installments. Use each item&apos;s ID in the script tag&apos;s button.</p>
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
