"use client";

import { useCallback, useEffect, useState } from "react";
import { api, type ApiError, type ProductKey } from "@/lib/api";
import { PRODUCT_META, useDashboard } from "./dashboard-context";

/* Building blocks shared by the dashboard pages (residem/app.html styles). */

export function Head({ title, text, children }: { title: React.ReactNode; text: string; children?: React.ReactNode }) {
  return (
    <div className="d-head">
      <div>
        <h2>{title}</h2>
        <p>{text}</p>
      </div>
      {children}
    </div>
  );
}

export function Empty({ icon, title, text, children, compact }: { icon: string; title: string; text: string; children?: React.ReactNode; compact?: boolean }) {
  return (
    <div className={`d-empty${compact ? " p-3" : ""}`}>
      <div className="d-empty-icon"><i className={`fa-regular ${icon}`}></i></div>
      <h4>{title}</h4>
      <p>{text}</p>
      {children}
    </div>
  );
}

export function Stat({ label, icon, value, sub }: { label: string; icon: string; value: React.ReactNode; sub: string }) {
  return (
    <div className="d-card d-stat">
      <div className="d-stat-top">
        {label} <span className="d-chip"><i className={`fa-regular ${icon}`}></i></span>
      </div>
      <div className="d-val">{value}</div>
      <div className="d-sub">{sub}</div>
    </div>
  );
}

export function Table({ head, children }: { head: string[]; children?: React.ReactNode }) {
  return (
    <div className="d-table-wrap">
      <table className="d-table">
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} className={/^(Total|Amount|Plans|Total paid|Outstanding|Clicks|Sales|Earned)$/.test(h) ? "num" : undefined}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/** Shown on a product's page when the business hasn't turned that product on. */
export function ProductOff({ product }: { product: ProductKey }) {
  const { enableProduct } = useDashboard();
  const p = PRODUCT_META[product];
  return (
    <div className="d-card d-early">
      <div className="d-early-icon"><i className={`fa-regular ${p.icon}`}></i></div>
      <div>
        <h4>{p.name} isn&apos;t turned on yet</h4>
        <p>{p.blurb} Turn it on and we&apos;ll take you through a short setup. It uses the same account, script tag and bank details you already have.</p>
        <button type="button" className="d-btn primary" onClick={() => void enableProduct(product)}>
          <i className="fa-regular fa-plus"></i> Turn on {p.name}
        </button>
      </div>
    </div>
  );
}

/**
 * GET an API path when it changes (null = don't load). `reload()` fetches again after an action;
 * the old data stays on screen meanwhile, so pages and filters don't flash.
 */
export function useLoad<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    api<T>(path)
      .then((d) => {
        if (!live) return;
        setData(d);
        setError(null);
      })
      .catch((e: ApiError) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [path, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading: Boolean(path) && !data && !error, reload };
}

export const Loading = () => (
  <div className="d-card d-card-body text-center fs-14">
    <i className="fa-regular fa-spinner fa-spin id-color me-2"></i>Loading...
  </div>
);

