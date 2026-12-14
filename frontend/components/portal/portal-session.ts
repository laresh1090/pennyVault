"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { api, ApiError } from "@/lib/api";

/*
 * The buyer's session for the customer portal (/account).
 *
 * The API answers with a token (POST /v1/portal/auth/verify or /auth/link) that goes in an
 * "Authorization: Bearer" header, not a cookie: the portal also opens inside a store's website
 * (an iframe), where browsers block cookies. It lives in sessionStorage, so it is gone when the tab
 * closes; the API forgets it after a day anyway.
 */

const TOKEN_KEY = "pv_portal_token";
const CTX_KEY = "pv_portal_ctx";

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((f) => f());
function subscribe(f: () => void) {
  listeners.add(f);
  window.addEventListener("storage", f);
  return () => {
    listeners.delete(f);
    window.removeEventListener("storage", f);
  };
}

function read(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null; // storage blocked (some private modes)
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {
    // storage blocked: the session lasts until the page reloads
  }
}

let memoryToken: string | null = null;

export function getToken(): string | null {
  return read(TOKEN_KEY) ?? memoryToken;
}

export function setToken(token: string | null) {
  memoryToken = token;
  write(TOKEN_KEY, token);
  emit();
}

/** The token, null when signed out, undefined while the page is still on the server. */
export function useToken(): string | null | undefined {
  return useSyncExternalStore(subscribe, getToken, () => undefined);
}

/** Call the portal API as the signed-in buyer. A 401 signs them out (the session ended). */
export async function portalApi<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = getToken();
  try {
    return await api<T>(`/v1/portal${path}`, { ...init, headers: token ? { Authorization: `Bearer ${token}` } : {} });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401 && token) setToken(null);
    throw e;
  }
}

/** GET a portal path (null = don't load); like the dashboard's useLoad. */
export function usePortalLoad<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    portalApi<T>(path)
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
  return { data, error, reload };
}

/** Download a PDF (receipt, statement): a link can't carry the Bearer header, so fetch it. */
export async function downloadPdf(path: string, fallbackName: string) {
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(`/api/v1/portal${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  } catch {
    throw new ApiError(0, "network", "We couldn't reach PennyVault. Check your connection and try again.");
  }
  if (!res.ok) {
    if (res.status === 401) setToken(null);
    const json = await res.json().catch(() => null);
    throw new ApiError(res.status, json?.error?.code ?? "error", json?.error?.message ?? "We couldn't get that file. Please try again.");
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ---------------------------------------------------------------- store filter and embedded mode

export interface PortalCtx {
  /** a store's slug: the portal opened from that store's website shows only its plans */
  store: string | null;
  /** inside the store's website (the widget's overlay): a close button instead of "Back to site" */
  embed: boolean;
  /** query string to keep on links inside the portal: "?store=x&embed=1" or "" */
  suffix: string;
}

const ctxSnapshot = () => read(CTX_KEY) ?? "";

/**
 * ?store= and ?embed=1. Paystack sends the buyer back with only ?embed=1, so the values are kept
 * for the tab and the URL wins when it has them. `fromUrl`: this page's URL is the whole truth
 * (the plans list), so a plain /account forgets an earlier store.
 */
export function usePortalCtx(fromUrl = false): PortalCtx {
  const search = useSearchParams();
  const saved = useSyncExternalStore(subscribe, ctxSnapshot, () => "");
  const urlStore = search.get("store");
  const urlEmbed = search.get("embed") === "1";

  let kept: { store?: string | null; embed?: boolean } = {};
  try {
    kept = saved ? JSON.parse(saved) : {};
  } catch {
    kept = {};
  }
  const store = fromUrl ? urlStore : (urlStore ?? kept.store ?? null);
  const embed = fromUrl ? urlEmbed : urlEmbed || Boolean(kept.embed);

  useEffect(() => {
    const next = JSON.stringify({ store, embed });
    if (next !== ctxSnapshot()) {
      write(CTX_KEY, next);
      emit();
    }
  }, [store, embed]);

  const q = new URLSearchParams();
  if (store) q.set("store", store);
  if (embed) q.set("embed", "1");
  const s = q.toString();
  return { store, embed, suffix: s ? `?${s}` : "" };
}
