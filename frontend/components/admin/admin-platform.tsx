"use client";

import { useState } from "react";
import Link from "next/link";
import { api, ApiError } from "@/lib/api";
import { confirmAction, showError } from "@/lib/alerts";
import Modal from "@/components/ui/modal";
import { Empty, Head, Loading, Table, useLoad } from "@/components/dashboard/ui";
import { useAdmin } from "./admin-shell";
import { ErrorCard, Pager, when, words } from "./admin-views";

/*
 * Platform pages of the staff console: PennyVault's fee and the currencies Paystack can take
 * (Settings), feature switches for everyone and per store (Flags), and webhooks to stores' servers
 * that are failing across every store (Webhooks). All of it reads /v1/admin/settings, /flags and
 * /webhooks.
 */

const pct = (bps: number) => `${(bps / 100).toLocaleString("en", { maximumFractionDigits: 2 })}%`;

// ==================================================================== SETTINGS

interface Settings {
  fee: { defaultFeeBps: number; maxFeeBps: number; stores: number; storesOnDefault: number };
  currencies: {
    paystack: string[];
    test: string[];
    live: string[];
    accounts: { test: { account: string; currencies: string[] }[]; live: { account: string; currencies: string[] }[] };
  };
  sms: { provider: string; configured: boolean; senderId: string; enabled: boolean };
}

function AccountList({ list }: { list: { account: string; currencies: string[] }[] }) {
  if (!list.length) return <span className="fs-13">No keys set</span>;
  return <>{list.map((a) => <div key={a.account}>{a.account}: {a.currencies.join(", ")}</div>)}</>;
}

export function SettingsView() {
  const { can, toast } = useAdmin();
  const { data, error, reload } = useLoad<Settings>("/v1/admin/settings");
  const [open, setOpen] = useState(false);
  const [fee, setFee] = useState("");
  const [applyTo, setApplyTo] = useState<"new" | "all">("new");
  const [busy, setBusy] = useState(false);

  if (error) return <ErrorCard message={error} />;
  if (!data) return <Loading />;

  const feeBps = Math.round(Number(fee) * 100);
  const feeOk = /^\d+(\.\d{1,2})?$/.test(fee.trim()) && feeBps <= data.fee.maxFeeBps;
  const others = data.fee.stores - data.fee.storesOnDefault;

  const save = async () => {
    if (applyTo === "all" && !(await confirmAction(`Move every store to ${pct(feeBps)}?`, "Their next payments use the new fee. Plans already sold keep the fee in their terms.", "Move every store"))) return;
    setBusy(true);
    try {
      const r = await api<{ storesMoved: number; subaccountErrors: number }>("/v1/admin/settings/fee", { method: "PUT", body: { defaultFeeBps: feeBps, applyTo } });
      setOpen(false);
      reload();
      toast(applyTo === "all" ? `Fee saved, ${r.storesMoved} store(s) moved` : "Fee saved for new stores");
      if (r.subaccountErrors) void showError(`${r.subaccountErrors} Paystack subaccount(s) were not updated. The fee is still taken from each payment; try again later from the store's page.`, "Partly done");
    } catch (e) {
      void showError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Head title="Settings" text="PennyVault's own fee, the currencies stores can sell in, and text messages." />
      <div className="row g-3">
        <div className="col-xl-6">
          <div className="d-card d-card-body h-100">
            <div className="d-flex justify-content-between align-items-start mb-3">
              <h4 className="mb-0">PennyVault fee</h4>
              {can("fee") && <button type="button" className="d-btn sm" onClick={() => { setFee(String(data.fee.defaultFeeBps / 100)); setApplyTo("new"); setOpen(true); }}>Change</button>}
            </div>
            <div className="d-val mb-2" style={{ fontSize: 32, fontWeight: 700 }}>{pct(data.fee.defaultFeeBps)}</div>
            <p className="fs-14">Taken from every payment. New stores start on this fee; a store can have its own fee on its page.</p>
            <dl className="d-kv-list mb-0">
              <dt>Stores on this fee</dt><dd>{data.fee.storesOnDefault} of {data.fee.stores}</dd>
              <dt>Stores on their own fee</dt><dd>{others}</dd>
              <dt>Highest allowed</dt><dd>{pct(data.fee.maxFeeBps)}</dd>
            </dl>
          </div>
        </div>
        <div className="col-xl-6">
          <div className="d-card d-card-body h-100">
            <h4 className="mb-3">Currencies</h4>
            <p className="fs-14">Installments and affiliate payouts go through Paystack, so a store can only sell in a currency one of our Paystack accounts takes. Add an account per country with <code>PAYSTACK_ACCOUNTS_TEST</code> and <code>PAYSTACK_ACCOUNTS_LIVE</code>.</p>
            <dl className="d-kv-list mb-0">
              <dt>Paystack supports</dt><dd>{data.currencies.paystack.join(", ")}</dd>
              <dt>Test mode</dt><dd>{data.currencies.test.join(", ") || "-"}</dd>
              <dt>Live mode</dt><dd>{data.currencies.live.join(", ") || "-"}</dd>
              <dt>Test accounts</dt><dd><AccountList list={data.currencies.accounts.test} /></dd>
              <dt>Live accounts</dt><dd><AccountList list={data.currencies.accounts.live} /></dd>
            </dl>
          </div>
        </div>
        <div className="col-xl-6">
          <div className="d-card d-card-body h-100">
            <div className="d-flex justify-content-between align-items-start mb-3">
              <h4 className="mb-0">Text messages</h4>
              <span className={`d-badge ${data.sms.configured && data.sms.enabled ? "green" : "amber"}`}>{!data.sms.configured ? "No key" : data.sms.enabled ? "On" : "Off"}</span>
            </div>
            <p className="fs-14">Payment reminders, overdue notices and failed charges are also sent by SMS when the buyer gave a phone number and the store turned SMS on.</p>
            <dl className="d-kv-list mb-0">
              <dt>Provider</dt><dd>{data.sms.provider}</dd>
              <dt>Sender ID</dt><dd>{data.sms.senderId}</dd>
              <dt>API key</dt><dd>{data.sms.configured ? "Set" : <>Not set: messages are only logged. Set <code>TERMII_API_KEY</code>.</>}</dd>
              <dt>Switch</dt><dd>{data.sms.enabled ? "On" : "Off"} for everyone · <Link className="d-link" href="/admin/flags">Feature flags</Link></dd>
            </dl>
          </div>
        </div>
      </div>

      <Modal
        open={open}
        title="Change PennyVault's fee"
        onClose={() => setOpen(false)}
        footer={<button type="button" className="d-btn primary" disabled={busy || !feeOk} onClick={() => void save()}>{busy ? "Saving..." : "Save fee"}</button>}
      >
        <div className="d-field">
          <label htmlFor="pf-fee">Fee (%), up to {data.fee.maxFeeBps / 100}</label>
          <input id="pf-fee" className="d-input" inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} />
        </div>
        <div className="d-field mb-0">
          <label>Who gets it</label>
          <div className="d-pills">
            <button type="button" className={applyTo === "new" ? "active" : undefined} onClick={() => setApplyTo("new")}>New stores only</button>
            <button type="button" className={applyTo === "all" ? "active" : undefined} onClick={() => setApplyTo("all")}>Every store now</button>
          </div>
          <div className="d-hint">{applyTo === "new" ? "Stores already signed up keep their fee." : `All ${data.fee.stores} stores move, including the ${others} on their own fee. Plans already sold keep the fee in their terms.`}</div>
        </div>
      </Modal>
    </>
  );
}

// ==================================================================== FLAGS

interface Flag {
  key: string;
  enabled: boolean;
  description: string;
  perStore: boolean;
  storesOn: number;
  storesOff: number;
  updatedAt: string | null;
}

export function FlagsView() {
  const { can, toast } = useAdmin();
  const { data, error, reload } = useLoad<Flag[]>("/v1/admin/flags");

  const flip = async (f: Flag) => {
    const ok = await confirmAction(`${f.enabled ? "Turn off" : "Turn on"} ${f.key}?`, `${f.description || "This changes the platform for every merchant."}${f.perStore ? " Stores with their own setting keep it." : ""}`, f.enabled ? "Turn off" : "Turn on");
    if (!ok) return;
    try {
      await api(`/v1/admin/flags/${encodeURIComponent(f.key)}`, { method: "PUT", body: { enabled: !f.enabled } });
      reload();
      toast(`${f.key} is ${f.enabled ? "off" : "on"}`);
    } catch (e) {
      void showError((e as ApiError).message);
    }
  };

  if (error) return <ErrorCard message={error} />;
  if (!data) return <Loading />;
  return (
    <>
      <Head title="Feature flags" text="Switches for the whole platform. Some can also be set per store on the store's page. Changes reach every server within a minute." />
      <div className="d-card">
        <Table head={["Flag", "What it does", "For everyone", "Stores with their own", ""]}>
          {data.map((f) => (
            <tr key={f.key}>
              <td className="strong">{f.key}</td>
              <td className="fs-13">{f.description || "-"}</td>
              <td><span className={`d-badge ${f.enabled ? "green" : "red"}`}>{f.enabled ? "On" : "Off"}</span></td>
              <td className="fs-13">{f.perStore ? (f.storesOn || f.storesOff ? `${f.storesOn} on · ${f.storesOff} off` : "none") : "same for all"}</td>
              <td>{can("flags") && <button type="button" className="d-btn sm" onClick={() => void flip(f)}>{f.enabled ? "Turn off" : "Turn on"}</button>}</td>
            </tr>
          ))}
        </Table>
      </div>
    </>
  );
}

interface StoreFlag {
  key: string;
  description: string;
  global: boolean;
  override: boolean | null;
  enabled: boolean;
}

/** One store's switches, on the merchant page. */
export function StoreFlags({ merchantId }: { merchantId: string }) {
  const { can, toast } = useAdmin();
  const { data, error, reload } = useLoad<StoreFlag[]>(`/v1/admin/merchants/${merchantId}/flags`);
  const [busy, setBusy] = useState(false);

  const set = async (f: StoreFlag, enabled: boolean | null) => {
    setBusy(true);
    try {
      await api(`/v1/admin/merchants/${merchantId}/flags/${encodeURIComponent(f.key)}`, { method: "PUT", body: { enabled } });
      reload();
      toast(enabled === null ? `${f.key} follows everyone again` : `${f.key} is ${enabled ? "on" : "off"} for this store`);
    } catch (e) {
      void showError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="d-card mb-3">
      <div className="d-card-head"><h4>Switches</h4><Link className="d-link fs-13" href="/admin/flags">All flags</Link></div>
      {error && <div className="d-card-body fs-14">{error}</div>}
      {!data && !error && <div className="d-card-body"><Loading /></div>}
      {data && (
        <Table head={["Switch", "This store", ""]}>
          {data.map((f) => (
            <tr key={f.key}>
              <td className="strong">{f.key}<div className="fs-13 fw-normal">{f.description}</div></td>
              <td>
                <span className={`d-badge ${f.enabled ? "green" : "red"}`}>{f.enabled ? "On" : "Off"}</span>
                <div className="fs-13">{f.override === null ? "same as everyone" : `own setting (everyone: ${f.global ? "on" : "off"})`}</div>
              </td>
              <td className="text-nowrap">
                {can("flags") && (
                  <div className="d-flex gap-1 justify-content-end">
                    <button type="button" className="d-btn sm" disabled={busy} onClick={() => void set(f, !f.enabled)}>{f.enabled ? "Turn off" : "Turn on"}</button>
                    {f.override !== null && <button type="button" className="d-btn sm" disabled={busy} onClick={() => void set(f, null)}>Reset</button>}
                  </div>
                )}
              </td>
            </tr>
          ))}
        </Table>
      )}
    </div>
  );
}

// ==================================================================== WEBHOOKS

type DeliveryStatus = "pending" | "delivered" | "failed";

interface Delivery {
  id: string;
  eventId: string;
  event: string;
  status: DeliveryStatus;
  attempts: number;
  responseCode: number | null;
  error: string | null;
  durationMs: number | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
  payload?: unknown;
  endpoint: { id: string; url: string; mode: "test" | "live"; active: boolean };
  merchant: { id: string; name: string };
}

interface WebhookList {
  stats: { failedLast7Days: number; retrying: number };
  stores: { merchantId: string; merchant: string; failed: number; urls: string[] }[];
  deliveries: Delivery[];
  page: number;
  pages: number;
  total: number;
}

const DELIVERY_TONE: Record<DeliveryStatus, string> = { pending: "amber", delivered: "green", failed: "red" };

export function WebhooksView() {
  const { can, toast } = useAdmin();
  const [status, setStatus] = useState<"failed" | "pending" | "delivered" | "all">("failed");
  const [merchantId, setMerchantId] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const query = new URLSearchParams({ status, page: String(page), ...(merchantId ? { merchantId } : {}) });
  const { data, error, reload } = useLoad<WebhookList>(`/v1/admin/webhooks?${query}`);
  const { data: detail } = useLoad<Delivery>(openId ? `/v1/admin/webhooks/${openId}` : null);

  const redeliver = async (d: Delivery) => {
    setBusy(d.id);
    try {
      const r = await api<{ status: DeliveryStatus; responseCode: number | null; error: string | null }>(`/v1/admin/webhooks/${d.id}/redeliver`, { body: {} });
      reload();
      if (r.status === "delivered") toast("Delivered");
      else void showError(r.error ?? `Their server answered ${r.responseCode ?? "nothing"}.`, "Still failing");
    } catch (e) {
      void showError((e as ApiError).message);
    } finally {
      setBusy(null);
    }
  };

  const pick = (s: typeof status) => {
    setStatus(s);
    setPage(1);
  };

  return (
    <>
      <Head title="Webhooks" text="Events we send to stores' own servers. A failed one used up its tries; the store can also see and resend it from their dashboard." />
      {error && <ErrorCard message={error} />}
      {!data && !error && <Loading />}
      {data && (
        <>
          <div className="row g-3 mb-3">
            <div className="col-md-6">
              <div className="d-card d-card-body h-100">
                <h4 className="mb-2">Last 7 days</h4>
                <p className="fs-14 mb-0">{data.stats.failedLast7Days} failed · {data.stats.retrying} retrying now</p>
              </div>
            </div>
            <div className="col-md-6">
              <div className="d-card d-card-body h-100">
                <h4 className="mb-2">Stores with the most failures</h4>
                {data.stores.length ? (
                  <ul className="fs-14 mb-0 ps-3">
                    {data.stores.slice(0, 5).map((s) => (
                      <li key={s.merchantId}>
                        <button type="button" className="d-link d-link-btn" onClick={() => { setMerchantId(s.merchantId); setPage(1); }}>{s.merchant}</button>: {s.failed} failed <span className="fs-13">({s.urls.join(", ")})</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="fs-14 mb-0">None this week.</p>
                )}
              </div>
            </div>
          </div>

          <div className="d-card">
            <div className="d-card-head flex-wrap gap-2">
              <div className="d-pills">
                {(["failed", "pending", "delivered", "all"] as const).map((s) => (
                  <button key={s} type="button" className={status === s ? "active" : undefined} onClick={() => pick(s)}>{s === "pending" ? "Retrying" : s === "all" ? "All" : words(s).replace(/^./, (c) => c.toUpperCase())}</button>
                ))}
              </div>
              {merchantId && (
                <button type="button" className="d-btn sm" onClick={() => { setMerchantId(null); setPage(1); }}>
                  {data.stores.find((s) => s.merchantId === merchantId)?.merchant ?? data.deliveries[0]?.merchant.name ?? "One store"} <i className="fa-regular fa-xmark ms-1"></i>
                </button>
              )}
            </div>
            {data.deliveries.length ? (
              <>
                <Table head={["Sent", "Store", "Event", "Server", "Result", ""]}>
                  {data.deliveries.map((d) => (
                    <tr key={d.id}>
                      <td className="fs-13">{when(d.createdAt)}<div>{d.endpoint.mode}</div></td>
                      <td><Link className="d-link" href={`/admin/merchants/${d.merchant.id}`}>{d.merchant.name}</Link></td>
                      <td className="fs-13 strong">{d.event}
                        <div><button type="button" className="d-link d-link-btn fs-13 fw-normal" onClick={() => setOpenId(d.id)}>Show event</button></div>
                      </td>
                      <td className="fs-13" style={{ maxWidth: 260, wordBreak: "break-all" }}>{d.endpoint.url}{!d.endpoint.active && <div><span className="d-badge">turned off</span></div>}</td>
                      <td>
                        <span className={`d-badge ${DELIVERY_TONE[d.status]}`}>{d.status === "pending" ? "retrying" : d.status}</span>
                        <div className="fs-13">{d.attempts} tr{d.attempts === 1 ? "y" : "ies"}{d.responseCode ? ` · ${d.responseCode}` : ""}</div>
                        {d.error && <div className="fs-13" style={{ maxWidth: 260 }}>{d.error}</div>}
                        {d.nextAttemptAt && <div className="fs-13">next {when(d.nextAttemptAt)}</div>}
                      </td>
                      <td>{can("ops") && d.status !== "delivered" && d.endpoint.active && <button type="button" className="d-btn sm" disabled={busy !== null} onClick={() => void redeliver(d)}>{busy === d.id ? "Sending..." : "Send again"}</button>}</td>
                    </tr>
                  ))}
                </Table>
                <Pager page={data.page} pages={data.pages} total={data.total} onPage={setPage} />
              </>
            ) : (
              <Empty compact icon="fa-paper-plane" title={status === "failed" ? "No failed webhooks" : "Nothing here"} text="Webhooks matching this filter will be listed here." />
            )}
          </div>
        </>
      )}

      <Modal open={openId !== null} title={detail ? detail.event : "Event"} onClose={() => setOpenId(null)}>
        {!detail || detail.id !== openId ? (
          <Loading />
        ) : (
          <>
            <dl className="d-kv-list">
              <dt>Store</dt><dd>{detail.merchant.name}</dd>
              <dt>Server</dt><dd style={{ wordBreak: "break-all" }}>{detail.endpoint.url}</dd>
              <dt>Event ID</dt><dd><code>{detail.eventId}</code></dd>
              <dt>Result</dt><dd>{detail.status}{detail.responseCode ? ` · ${detail.responseCode}` : ""}{detail.durationMs !== null ? ` · ${detail.durationMs} ms` : ""}</dd>
            </dl>
            <pre className="d-json">{JSON.stringify(detail.payload, null, 1)}</pre>
          </>
        )}
      </Modal>
    </>
  );
}
