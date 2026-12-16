"use client";

import { useState } from "react";
import Link from "next/link";
import { api, ApiError } from "@/lib/api";
import { fromMinor, groupDigits, money, toMinor } from "@/lib/money";
import { confirmAction, showError } from "@/lib/alerts";
import Modal from "@/components/ui/modal";
import { Empty, Head, Loading, Stat, Table, useLoad } from "@/components/dashboard/ui";
import { useAdmin } from "./admin-shell";
import { day, ErrorCard, Pager, when, words } from "./admin-views";

/*
 * Money and platform pages of the staff console (residem/admin.html #settlements, #health):
 * settlements and the fees stores owe on offline payments, refunds, failed background jobs, and
 * the email log.
 */

type Mode = "test" | "live";

const lagosDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(d);
const daysAgo = (n: number) => lagosDay(new Date(Date.now() - n * 86_400_000));

function RangeBar({ mode, setMode, from, setFrom, to, setTo }: { mode: Mode; setMode: (m: Mode) => void; from: string; setFrom: (v: string) => void; to: string; setTo: (v: string) => void }) {
  return (
    <div className="d-card-head flex-wrap gap-2">
      <div className="d-pills">
        <button type="button" className={mode === "live" ? "active" : undefined} onClick={() => setMode("live")}>Live</button>
        <button type="button" className={mode === "test" ? "active" : undefined} onClick={() => setMode("test")}>Test</button>
      </div>
      <div className="d-filters">
        <input type="date" className="d-input" aria-label="From" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        <input type="date" className="d-input" aria-label="To" value={to} min={from} max={lagosDay(new Date())} onChange={(e) => e.target.value && setTo(e.target.value)} />
      </div>
    </div>
  );
}

// ==================================================================== SETTLEMENTS

interface Payout {
  id: string;
  date: string | null;
  subaccount: string | null;
  merchantId: string | null;
  merchant: string | null;
  currency: string;
  amountKobo: string;
  processedKobo: string | null;
  status: string;
}

interface CardSums {
  count: number;
  amountKobo: string;
  paystackFeeKobo: string;
  pvFeeKobo: string;
  merchantNetKobo: string;
  refundedKobo: string;
}

interface SettlementList {
  mode: Mode;
  from: string;
  to: string;
  merchants: { merchantId: string; merchant: string; currency: string; card: CardSums; offline: { count: number; amountKobo: string; pvFeeKobo: string }; feesOwed: { kobo: string; payments: number } }[];
  totals: { currency: string; card: CardSums; offline: { count: number; amountKobo: string; pvFeeKobo: string }; feesOwedKobo: string }[];
  payouts: Payout[];
  payoutsError: string | null;
}

const PAYOUT_TONE: Record<string, string> = { success: "green", processing: "amber", pending: "amber", failed: "red" };
const PayoutStatus = ({ s }: { s: string }) => <span className={`d-badge ${PAYOUT_TONE[s] ?? ""}`}>{words(s)}</span>;

export function SettlementsView() {
  const [mode, setMode] = useState<Mode>("live");
  const [from, setFrom] = useState(daysAgo(29));
  const [to, setTo] = useState(lagosDay(new Date()));
  const { data, error } = useLoad<SettlementList>(`/v1/admin/settlements?${new URLSearchParams({ mode, from, to })}`);

  return (
    <>
      <Head title="Settlements" text="Payouts to merchant bank accounts through their Paystack subaccounts, and the fees stores owe on payments they recorded by hand." />
      <div className="d-card mb-3">
        <RangeBar mode={mode} setMode={setMode} from={from} setFrom={setFrom} to={to} setTo={setTo} />
      </div>
      {error && <ErrorCard message={error} />}
      {!data && !error && <Loading />}
      {data && (
        <>
          {data.totals.length === 0 && (
            <div className="row g-3 mb-3">
              <div className="col-xl-3 col-sm-6"><Stat label="Card payments" icon="fa-credit-card" value={money(0)} sub="0 payment(s)" /></div>
            </div>
          )}
          {data.totals.map((t) => (
            <div key={t.currency} className="mb-3">
              {data.totals.length > 1 && <div className="d-label mb-2">{t.currency}</div>}
              <div className="row g-3">
                <div className="col-xl-3 col-sm-6"><Stat label="Card payments" icon="fa-credit-card" value={money(t.card.amountKobo, t.currency)} sub={`${t.card.count} payment(s)`} /></div>
                <div className="col-xl-3 col-sm-6"><Stat label="Merchant share" icon="fa-building-columns" value={money(t.card.merchantNetKobo, t.currency)} sub="paid out by Paystack" /></div>
                <div className="col-xl-3 col-sm-6"><Stat label="Platform fees" icon="fa-coins" value={money(t.card.pvFeeKobo, t.currency)} sub="taken by the split" /></div>
                <div className="col-xl-3 col-sm-6"><Stat label="Offline fees owed" icon="fa-hand-holding-dollar" value={money(t.feesOwedKobo, t.currency)} sub="not collected yet, all dates" /></div>
              </div>
            </div>
          ))}

          <div className="d-card mb-3">
            <div className="d-card-head"><h4>By merchant</h4><span className="fs-13">{data.from} to {data.to}</span></div>
            {data.merchants.length ? (
              <Table head={["Merchant", "Card payments", "Paystack fees", "Platform fee", "Merchant share", "Offline", "Fees owed"]}>
                {data.merchants.map((m) => (
                  <tr key={m.merchantId}>
                    <td className="strong"><Link className="d-link" href={`/admin/settlements/${m.merchantId}?mode=${mode}`}>{m.merchant}</Link></td>
                    <td className="num">{money(m.card.amountKobo, m.currency)}<div className="fs-13">{m.card.count} payment(s){BigInt(m.card.refundedKobo) > BigInt(0) && ` · ${money(m.card.refundedKobo, m.currency)} refunded`}</div></td>
                    <td className="num">{money(m.card.paystackFeeKobo, m.currency)}</td>
                    <td className="num">{money(m.card.pvFeeKobo, m.currency)}</td>
                    <td className="num">{money(m.card.merchantNetKobo, m.currency)}</td>
                    <td className="num">{m.offline.count ? <>{money(m.offline.amountKobo, m.currency)}<div className="fs-13">{m.offline.count} payment(s)</div></> : "-"}</td>
                    <td className="num">{BigInt(m.feesOwed.kobo) > BigInt(0) ? <span className="d-badge amber">{money(m.feesOwed.kobo, m.currency)}</span> : "-"}</td>
                  </tr>
                ))}
              </Table>
            ) : (
              <Empty icon="fa-money-bill-transfer" title="No payments in these dates" text="Pick other dates, or wait for merchants to take payments." />
            )}
          </div>

          <div className="d-card">
            <div className="d-card-head"><h4>Paystack payouts</h4><span className="fs-13">What Paystack sent to each merchant&apos;s bank</span></div>
            {data.payoutsError && <div className="d-card-body"><div className="d-note warn mb-0"><i className="fa-regular fa-triangle-exclamation"></i><span>Paystack couldn&apos;t be asked: {data.payoutsError}</span></div></div>}
            <PayoutsTable payouts={data.payouts} withMerchant />
          </div>
        </>
      )}
    </>
  );
}

function PayoutsTable({ payouts, withMerchant }: { payouts: Payout[]; withMerchant?: boolean }) {
  if (!payouts.length) return <Empty compact icon="fa-money-bill-transfer" title="No settlements yet" text="Merchant payouts will be listed here." />;
  return (
    <Table head={["Date", ...(withMerchant ? ["Merchant"] : []), "Subaccount", "Amount", "Status"]}>
      {payouts.map((p) => (
        <tr key={p.id}>
          <td>{p.date ?? "-"}</td>
          {withMerchant && <td>{p.merchantId ? <Link className="d-link" href={`/admin/merchants/${p.merchantId}`}>{p.merchant}</Link> : <span className="fs-13">not ours</span>}</td>}
          <td className="fs-13"><code>{p.subaccount ?? "-"}</code></td>
          <td className="num">{money(p.amountKobo, p.currency)}{p.processedKobo && <div className="fs-13">from {money(p.processedKobo, p.currency)} of payments</div>}</td>
          <td><PayoutStatus s={p.status} /></td>
        </tr>
      ))}
    </Table>
  );
}

interface SettlementDetail {
  merchantId: string;
  merchant: string;
  currency: string;
  subaccount: string | null;
  from: string;
  to: string;
  days: { day: string; count: number; amountKobo: string; paystackFeeKobo: string; pvFeeKobo: string; merchantNetKobo: string; refundedKobo: string; offlineCount: number; offlineAmountKobo: string; offlineFeeKobo: string }[];
  payouts: Payout[];
  payoutsError: string | null;
  feesOwed: { id: string; reference: string; paidAt: string | null; method: string | null; item: string | null; sequence: number | null; buyer: string; amountKobo: string; pvFeeKobo: string }[];
}

export function SettlementDetailView({ merchantId, initialMode }: { merchantId: string; initialMode?: string }) {
  const { can, toast } = useAdmin();
  const [mode, setMode] = useState<Mode>(initialMode === "test" ? "test" : "live");
  const [from, setFrom] = useState(daysAgo(29));
  const [to, setTo] = useState(lagosDay(new Date()));
  const { data, error, reload } = useLoad<SettlementDetail>(`/v1/admin/settlements/${merchantId}?${new URLSearchParams({ mode, from, to })}`);
  const [collecting, setCollecting] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const owed = data ? data.feesOwed.reduce((n, f) => n + BigInt(f.pvFeeKobo), BigInt(0)) : BigInt(0);

  const collect = async () => {
    setBusy(true);
    try {
      const r = await api<{ payments: number; kobo: string }>(`/v1/admin/settlements/${merchantId}/fees-collected`, { body: { mode, note: note.trim() } });
      setCollecting(false);
      reload();
      toast(`${money(r.kobo, data?.currency)} marked collected`);
    } catch (e) {
      void showError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="d-crumb"><Link href="/admin/settlements"><i className="fa-regular fa-arrow-left me-1"></i> Settlements</Link></div>
      <Head title={data?.merchant ?? "Settlements"} text={data ? `Subaccount ${data.subaccount ?? "not created"} · ${mode}` : ""}>
        <Link className="d-btn" href={`/admin/merchants/${merchantId}`}>Merchant</Link>
      </Head>
      <div className="d-card mb-3"><RangeBar mode={mode} setMode={setMode} from={from} setFrom={setFrom} to={to} setTo={setTo} /></div>
      {error && <ErrorCard message={error} />}
      {!data && !error && <Loading />}
      {data && (
        <div className="row g-3">
          <div className="col-xl-7">
            <div className="d-card mb-3">
              <div className="d-card-head"><h4>By day</h4></div>
              {data.days.length ? (
                <Table head={["Day", "Card payments", "Fees", "Merchant share", "Offline"]}>
                  {data.days.map((d) => (
                    <tr key={d.day}>
                      <td>{d.day}</td>
                      <td className="num">{money(d.amountKobo, data.currency)}<div className="fs-13">{d.count} payment(s)</div></td>
                      <td className="num fs-13">Paystack {money(d.paystackFeeKobo, data.currency)}<div>PennyVault {money(d.pvFeeKobo, data.currency)}</div></td>
                      <td className="num">{money(d.merchantNetKobo, data.currency)}{BigInt(d.refundedKobo) > BigInt(0) && <div className="fs-13">−{money(d.refundedKobo, data.currency)} refunded</div>}</td>
                      <td className="num">{d.offlineCount ? <>{money(d.offlineAmountKobo, data.currency)}<div className="fs-13">fee {money(d.offlineFeeKobo, data.currency)}</div></> : "-"}</td>
                    </tr>
                  ))}
                </Table>
              ) : (
                <Empty compact icon="fa-calendar" title="Nothing paid in these dates" text="Pick other dates." />
              )}
            </div>
            <div className="d-card">
              <div className="d-card-head"><h4>Paystack payouts</h4></div>
              {data.payoutsError && <div className="d-card-body"><div className="d-note warn mb-0"><i className="fa-regular fa-triangle-exclamation"></i><span>Paystack couldn&apos;t be asked: {data.payoutsError}</span></div></div>}
              {data.subaccount ? <PayoutsTable payouts={data.payouts} /> : <Empty compact icon="fa-building-columns" title="No subaccount" text={`This merchant has no ${mode} subaccount, so Paystack pays them nothing yet.`} />}
            </div>
          </div>
          <div className="col-xl-5">
            <div className="d-card">
              <div className="d-card-head">
                <h4>Offline fees owed</h4>
                {owed > BigInt(0) && can("fee") && <button type="button" className="d-btn sm primary" onClick={() => { setNote(""); setCollecting(true); }}>Mark collected</button>}
              </div>
              <div className="d-card-body pb-0"><p className="fs-13">Payments the store recorded by hand. The buyer paid the store directly, so PennyVault&apos;s fee was not split off; collect it from the store (invoice or transfer).</p></div>
              {data.feesOwed.length ? (
                <Table head={["Paid", "Buyer", "Amount", "Fee"]}>
                  {data.feesOwed.map((f) => (
                    <tr key={f.id}>
                      <td className="fs-13">{day(f.paidAt)}<div>{f.method ? words(f.method) : ""}</div></td>
                      <td className="fs-13">{f.buyer}<div>{f.item}{f.sequence ? ` · payment ${f.sequence}` : ""}</div></td>
                      <td className="num">{money(f.amountKobo, data.currency)}</td>
                      <td className="num strong">{money(f.pvFeeKobo, data.currency)}</td>
                    </tr>
                  ))}
                </Table>
              ) : (
                <Empty compact icon="fa-check" title="Nothing owed" text="Every offline fee has been collected." />
              )}
            </div>
          </div>
        </div>
      )}

      <Modal open={collecting} title="Mark offline fees collected" onClose={() => !busy && setCollecting(false)} footer={<button type="button" className="d-btn primary" disabled={busy || note.trim().length < 3} onClick={() => void collect()}>{busy ? "Saving..." : `Mark ${money(owed.toString(), data?.currency)} collected`}</button>}>
        <p className="fs-14">Do this once the store has paid. All {data?.feesOwed.length ?? 0} payment(s) listed are marked collected; after that the store can no longer undo them from its dashboard.</p>
        <div className="d-field mb-0">
          <label htmlFor="fc-note">How it was paid</label>
          <input id="fc-note" className="d-input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Transfer received 15 Dec, invoice INV-104" />
        </div>
      </Modal>
    </>
  );
}

// ==================================================================== REFUND (used on the payments page)

export interface RefundTarget {
  id: string;
  reference: string;
  amountKobo: string;
  refundedKobo: string;
  currency: string;
  needsReview: boolean;
  reviewNote: string | null;
  customer: { name: string };
}

export function RefundModal({ t, onClose, onDone }: { t: RefundTarget; onClose: () => void; onDone: () => void }) {
  const left = (BigInt(t.amountKobo) - BigInt(t.refundedKobo)).toString();
  const [amount, setAmount] = useState(groupDigits(fromMinor(left)));
  const [reason, setReason] = useState("");
  const [close, setClose] = useState(t.needsReview);
  const [busy, setBusy] = useState(false);
  const kobo = toMinor(amount);
  const ok = kobo !== null && BigInt(kobo) > BigInt(0) && BigInt(kobo) <= BigInt(left) && reason.trim().length >= 5;

  const submit = async () => {
    if (!kobo) return;
    if (!(await confirmAction(`Refund ${money(kobo, t.currency)}?`, `It goes back to ${t.customer.name}'s card through Paystack and can't be undone. The store's balance funds it.`, "Refund"))) return;
    setBusy(true);
    try {
      await api(`/v1/admin/transactions/${t.id}/refund`, { body: { amountKobo: kobo, reason: reason.trim(), closeReview: close } });
      onDone();
    } catch (e) {
      void showError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open title="Refund this payment" onClose={() => !busy && onClose()} footer={<button type="button" className="d-btn primary danger-fill" disabled={busy || !ok} onClick={() => void submit()}>{busy ? "Refunding..." : "Refund"}</button>}>
      {t.needsReview && t.reviewNote && <div className="d-note warn mb-3"><i className="fa-regular fa-triangle-exclamation"></i><span>{t.reviewNote}</span></div>}
      <p className="fs-14">Refunds this one payment to the buyer&apos;s card ({t.reference}). The plan is not changed: to stop a plan, the store cancels it. The buyer gets an email.</p>
      <div className="d-field">
        <label htmlFor="rf-amount">Amount ({t.currency}), up to {money(left, t.currency)}</label>
        <input id="rf-amount" className="d-input" inputMode="decimal" value={amount} onChange={(e) => setAmount(groupDigits(e.target.value))} />
      </div>
      <div className="d-field">
        <label htmlFor="rf-reason">Reason (kept on the payment)</label>
        <textarea id="rf-reason" className="d-input" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Charged twice for the same installment" />
      </div>
      {t.needsReview && (
        <label className="d-flex gap-2 align-items-center fs-14">
          <input type="checkbox" checked={close} onChange={(e) => setClose(e.target.checked)} /> Close the review on this payment
        </label>
      )}
    </Modal>
  );
}

// ==================================================================== SYSTEM HEALTH

interface FailedJob {
  queue: string;
  id: string;
  name: string;
  data: unknown;
  failedReason: string;
  attemptsMade: number;
  failedAt: string | null;
  createdAt: string;
}

interface Health {
  queue: "redis" | "inline";
  worker: { ok: boolean; lastSeen: string | null; host: string | null } | null;
  queues: Record<string, Record<string, number>> | null;
  failedJobs: FailedJob[];
  paystackEvents: { id: string; mode: Mode; event: string; error: string | null; receivedAt: string }[];
  lastWeek: { emails: Record<string, number>; webhooks: Record<string, number> };
}

export function HealthView({ initialTab }: { initialTab?: string }) {
  const [tab, setTab] = useState<"jobs" | "emails">(initialTab === "emails" ? "emails" : "jobs");
  return (
    <>
      <Head title="System health" text="Background jobs, Paystack events, emails and webhook delivery." />
      <div className="d-pills mb-3">
        <button type="button" className={tab === "jobs" ? "active" : undefined} onClick={() => setTab("jobs")}>Jobs and events</button>
        <button type="button" className={tab === "emails" ? "active" : undefined} onClick={() => setTab("emails")}>Emails</button>
      </div>
      {tab === "jobs" ? <JobsPanel /> : <EmailsPanel />}
    </>
  );
}

function Card({ title, icon, ok, children }: { title: string; icon: string; ok: boolean; children: React.ReactNode }) {
  return (
    <div className="col-md-6 col-xl">
      <div className="d-card d-card-body h-100">
        <div className="d-flex justify-content-between align-items-center mb-2">
          <h4 className="mb-0"><i className={`fa-regular ${icon} id-color me-2`}></i>{title}</h4>
          <span className={`d-badge ${ok ? "green" : "amber"}`}>{ok ? "OK" : "Look"}</span>
        </div>
        <p className="fs-14 mb-0">{children}</p>
      </div>
    </div>
  );
}

function JobsPanel() {
  const { can, toast } = useAdmin();
  const { data, error, reload } = useLoad<Health>("/v1/admin/health");
  const [busy, setBusy] = useState<string | null>(null);
  const [openJob, setOpenJob] = useState<string | null>(null);

  const call = async (key: string, path: string, done: string, method?: string) => {
    setBusy(key);
    try {
      const r = await api<{ processed?: boolean; error?: string | null }>(path, { body: {}, method });
      reload();
      if (r && r.processed === false) void showError(r.error ?? "It failed again.", "Still failing");
      else toast(done);
    } catch (e) {
      void showError((e as ApiError).message);
    } finally {
      setBusy(null);
    }
  };

  if (error) return <ErrorCard message={error} />;
  if (!data) return <Loading />;
  const e = data.lastWeek.emails;
  const w = data.lastWeek.webhooks;
  const failedCount = Object.values(data.queues ?? {}).reduce((n, q) => n + (q.failed ?? 0), 0);
  const waiting = Object.values(data.queues ?? {}).reduce((n, q) => n + (q.waiting ?? 0) + (q.delayed ?? 0), 0);

  return (
    <>
      <div className="row g-3 mb-3">
        <Card title="Job queue" icon="fa-gears" ok={failedCount === 0}>
          {data.queue === "inline" ? "No Redis: jobs run straight away inside the API (development)." : `${waiting} waiting · ${failedCount} failed`}
        </Card>
        <Card title="Worker" icon="fa-server" ok={!data.worker || data.worker.ok}>
          {!data.worker ? "Jobs run inside the API (no Redis)." : data.worker.lastSeen ? `${data.worker.ok ? "Running" : "Not seen lately"} · last seen ${when(data.worker.lastSeen)}${data.worker.host ? ` on ${data.worker.host}` : ""}` : "Never seen. Start it with npm run worker."}
        </Card>
        <Card title="Paystack events" icon="fa-bolt" ok={data.paystackEvents.length === 0}>{data.paystackEvents.length} not processed</Card>
        <Card title="Emails" icon="fa-envelope" ok={!e.failed}>Last 7 days: {e.sent ?? 0} sent · {e.failed ?? 0} failed · {e.queued ?? 0} queued</Card>
        <Card title="Merchant webhooks" icon="fa-paper-plane" ok={!w.failed}>Last 7 days: {w.delivered ?? 0} delivered · {w.failed ?? 0} failed · {w.pending ?? 0} retrying</Card>
      </div>

      <div className="d-card mb-3">
        <div className="d-card-head"><h4>Failed jobs</h4><span className="fs-13">Used up all their tries. Run again once the cause is fixed.</span></div>
        {data.failedJobs.length ? (
          <Table head={["Failed", "Job", "Reason", "Tries", ""]}>
            {data.failedJobs.map((j) => {
              const key = `${j.queue}/${j.id}`;
              return (
                <tr key={key}>
                  <td className="fs-13">{when(j.failedAt)}</td>
                  <td className="fs-13 strong">{j.name}<div className="fw-normal">{j.queue} · {j.id}</div>
                    <button type="button" className="d-link d-link-btn fs-13" onClick={() => setOpenJob(openJob === key ? null : key)}>{openJob === key ? "Hide data" : "Show data"}</button>
                    {openJob === key && <pre className="d-json">{JSON.stringify(j.data, null, 1)}</pre>}
                  </td>
                  <td className="fs-13" style={{ maxWidth: 360 }}>{j.failedReason}</td>
                  <td>{j.attemptsMade}</td>
                  <td className="text-nowrap">
                    {can("ops") && (
                      <div className="d-flex gap-1 justify-content-end">
                        <button type="button" className="d-btn sm" disabled={busy !== null} onClick={() => void call(key, `/v1/admin/health/jobs/${j.queue}/${encodeURIComponent(j.id)}/retry`, "Queued again")}>Run again</button>
                        <button type="button" className="d-btn sm" disabled={busy !== null} onClick={async () => { if (await confirmAction("Remove this failed job?", "Only if it was handled another way. It won't run again.", "Remove")) await call(key, `/v1/admin/health/jobs/${j.queue}/${encodeURIComponent(j.id)}`, "Removed", "DELETE"); }}>Remove</button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </Table>
        ) : (
          <Empty compact icon="fa-gears" title="No failed jobs" text={data.queue === "inline" ? "Without Redis, a failed job is logged and recorded on its payment, event or email instead." : "Every background job finished."} />
        )}
      </div>

      <div className="d-card">
        <div className="d-card-head"><h4>Paystack events not processed</h4><span className="fs-13">Kept as received. Processing again is safe.</span></div>
        {data.paystackEvents.length ? (
          <Table head={["Received", "Event", "Error", ""]}>
            {data.paystackEvents.map((ev) => (
              <tr key={ev.id}>
                <td className="fs-13">{when(ev.receivedAt)}<div>{ev.mode}</div></td>
                <td className="fs-13 strong">{ev.event}</td>
                <td className="fs-13" style={{ maxWidth: 380 }}>{ev.error}</td>
                <td>{can("ops") && <button type="button" className="d-btn sm" disabled={busy !== null} onClick={() => void call(ev.id, `/v1/admin/health/paystack-events/${ev.id}/retry`, "Processed")}>Process again</button>}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty compact icon="fa-bolt" title="All processed" text="Every Paystack event we received was applied." />
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- emails

interface EmailRow {
  id: string;
  mode: Mode;
  channel: string;
  template: string;
  to: string;
  status: "queued" | "sent" | "failed";
  error: string | null;
  planId: string | null;
  sentAt: string | null;
  createdAt: string;
  canResend: boolean;
}

const EMAIL_TONE = { queued: "amber", sent: "green", failed: "red" } as const;

function EmailsPanel() {
  const { can, toast } = useAdmin();
  const [status, setStatus] = useState<"" | EmailRow["status"]>("");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const params = new URLSearchParams({ page: String(page), ...(status ? { status } : {}), ...(search ? { q: search } : {}) });
  const { data, error, reload } = useLoad<{ emails: EmailRow[]; total: number; page: number; pages: number }>(`/v1/admin/emails?${params}`);

  const resend = async (id: string) => {
    try {
      const r = await api<{ status: string; error: string | null }>(`/v1/admin/emails/${id}/resend`, { body: {} });
      reload();
      if (r.status === "failed") void showError(r.error ?? "The email provider refused it again.", "Still failing");
      else toast(r.status === "sent" ? "Sent" : "Queued again");
    } catch (e) {
      void showError((e as ApiError).message);
    }
  };

  return (
    <div className="d-card">
      <div className="d-card-head flex-wrap gap-2">
        <div className="d-pills">
          {(["", "failed", "queued", "sent"] as const).map((s) => (
            <button type="button" key={s || "all"} className={status === s ? "active" : undefined} onClick={() => { setStatus(s); setPage(1); }}>{s ? words(s) : "All"}</button>
          ))}
        </div>
        <form className="d-filters" role="search" onSubmit={(e) => { e.preventDefault(); setSearch(q.trim()); setPage(1); }}>
          <input className="d-input" placeholder="Recipient, plan or email ID" aria-label="Search emails" value={q} onChange={(e) => setQ(e.target.value)} />
        </form>
      </div>
      {error && <div className="d-card-body"><p className="fs-14 mb-0">{error}</p></div>}
      {!data && !error && <div className="d-card-body fs-14">Loading...</div>}
      {data && (data.emails.length ? (
        <>
          <Table head={["Queued", "To", "Email", "Status", ""]}>
            {data.emails.map((n) => (
              <EmailRows key={n.id} n={n} open={open === n.id} onToggle={() => setOpen(open === n.id ? null : n.id)} onResend={can("ops") ? () => void resend(n.id) : undefined} />
            ))}
          </Table>
          <Pager page={data.page} pages={data.pages} total={data.total} onPage={setPage} />
        </>
      ) : (
        <Empty icon="fa-envelope" title="No emails" text={status === "failed" ? "No email has failed." : "No emails match."} />
      ))}
    </div>
  );
}

function EmailRows({ n, open, onToggle, onResend }: { n: EmailRow; open: boolean; onToggle: () => void; onResend?: () => void }) {
  const { data } = useLoad<{ subject: string; text: string; providerId: string | null }>(open ? `/v1/admin/emails/${n.id}` : null);
  return (
    <>
      <tr>
        <td className="fs-13">{when(n.createdAt)}<div>{n.mode}</div></td>
        <td className="fs-13">{n.to}</td>
        <td className="fs-13 strong">{words(n.template)}{n.error && <div className="fw-normal" style={{ maxWidth: 320 }}>{n.error}</div>}</td>
        <td><span className={`d-badge ${EMAIL_TONE[n.status]}`}>{words(n.status)}</span>{n.sentAt && <div className="fs-13">{when(n.sentAt)}</div>}</td>
        <td className="text-nowrap">
          <div className="d-flex gap-1 justify-content-end">
            <button type="button" className="d-btn sm" onClick={onToggle}>{open ? "Hide" : "View"}</button>
            {onResend && n.canResend && <button type="button" className="d-btn sm" onClick={onResend}>Send again</button>}
          </div>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={5}>
            {data ? (
              <div className="fs-14">
                <b>{data.subject}</b>
                <pre className="d-json mt-2" style={{ whiteSpace: "pre-wrap" }}>{data.text}</pre>
                {data.providerId && <div className="fs-13">Provider ID: {data.providerId}</div>}
              </div>
            ) : (
              <span className="fs-13">Loading...</span>
            )}
          </td>
        </tr>
      )}
    </>
  );
}
