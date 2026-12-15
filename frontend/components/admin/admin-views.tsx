"use client";

import { useState } from "react";
import Link from "next/link";
import { api, ApiError } from "@/lib/api";
import { money } from "@/lib/money";
import { confirmAction, showError } from "@/lib/alerts";
import Modal from "@/components/ui/modal";
import { Empty, Head, Loading, Stat, Table, useLoad } from "@/components/dashboard/ui";
import { useAdmin } from "./admin-shell";
import { RefundModal } from "./admin-ops";

/*
 * Staff console pages. Everything here reads /v1/admin; every change is checked by role on the
 * server and written to the audit log. Money from the API is minor units (kobo) as strings.
 */

type MerchantStatus = "ONBOARDING" | "PENDING_REVIEW" | "ACTIVE" | "SUSPENDED" | "REJECTED";

const STATUS: Record<MerchantStatus, { label: string; tone: string }> = {
  ONBOARDING: { label: "Setting up", tone: "blue" },
  PENDING_REVIEW: { label: "Waiting for review", tone: "amber" },
  ACTIVE: { label: "Approved", tone: "green" },
  SUSPENDED: { label: "Suspended", tone: "red" },
  REJECTED: { label: "Changes needed", tone: "red" },
};

const StatusBadge = ({ s }: { s: MerchantStatus }) => <span className={`d-badge ${STATUS[s].tone}`}>{STATUS[s].label}</span>;
const pct = (bps: number) => `${(bps / 100).toLocaleString("en", { maximumFractionDigits: 2 })}%`;
export const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "-");
export const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "-");
export const words = (s: string) => s.toLowerCase().replace(/_/g, " ");

export const ErrorCard = ({ message }: { message: string }) => (
  <div className="d-card d-card-body fs-14"><i className="fa-regular fa-circle-exclamation me-2" style={{ color: "var(--d-red)" }}></i>{message}</div>
);

// ==================================================================== OVERVIEW

interface Run {
  id: string;
  mode: "test" | "live";
  date: string;
  checked: number;
  mismatches: Mismatch[];
  ranAt: string;
}

interface Mismatch {
  kind: string;
  reference: string;
  transactionId: string;
  merchantId: string;
  detail: string;
}

interface Overview {
  merchants: { total: number; live: number; waitingForReview: number; byStatus: Partial<Record<MerchantStatus, number>> };
  live: { volumeKobo: string; pvRevenueKobo: string; paystackFeesKobo: string; volume30dKobo: string; pvRevenue30dKobo: string };
  paymentsNeedingReview: { test?: number; live?: number };
  lastWeek: { failedWebhookDeliveries: number; failedEmails: number };
  offlineFeesOwed: { kobo: string; payments: number };
  reconciliation: Run[];
}

export function AdminOverview() {
  const { data, error } = useLoad<Overview>("/v1/admin/overview");
  if (error) return <ErrorCard message={error} />;
  if (!data) return <Loading />;
  const o = data;
  const reviewLive = o.paymentsNeedingReview.live ?? 0;
  const reviewTest = o.paymentsNeedingReview.test ?? 0;
  return (
    <>
      <Head title="Platform overview" text="Live money across every merchant, and what needs a person." />
      <div className="row g-3 mb-3">
        <div className="col-xl-3 col-sm-6"><Stat label="Merchants" icon="fa-store" value={o.merchants.total} sub={`${o.merchants.live} live`} /></div>
        <div className="col-xl-3 col-sm-6"><Stat label="Live volume" icon="fa-arrow-right-arrow-left" value={money(o.live.volumeKobo)} sub={`${money(o.live.volume30dKobo)} in 30 days`} /></div>
        <div className="col-xl-3 col-sm-6"><Stat label="PennyVault fees" icon="fa-coins" value={money(o.live.pvRevenueKobo)} sub={`${money(o.live.pvRevenue30dKobo)} in 30 days`} /></div>
        <div className="col-xl-3 col-sm-6"><Stat label="Paystack fees" icon="fa-building-columns" value={money(o.live.paystackFeesKobo)} sub="on live payments" /></div>
      </div>
      <div className="row g-3">
        <div className="col-xl-6">
          <div className="d-card d-card-body">
            <h4 className="mb-3">Needs a person</h4>
            <ul className="d-steps">
              <Todo done={o.merchants.waitingForReview === 0} title={`${o.merchants.waitingForReview} merchant(s) waiting for review`} href="/admin/merchants?status=PENDING_REVIEW" />
              <Todo done={reviewLive + reviewTest === 0} title={`${reviewLive} live and ${reviewTest} test payment(s) flagged for review`} href="/admin/payments" />
              <Todo done={o.lastWeek.failedWebhookDeliveries === 0} title={`${o.lastWeek.failedWebhookDeliveries} merchant webhook(s) failed for good this week`} text="Merchants can send them again from their dashboard." />
              <Todo done={o.lastWeek.failedEmails === 0} title={`${o.lastWeek.failedEmails} email(s) failed this week`} text="Check the email provider (Resend), then send them again." href="/admin/health?tab=emails" />
              <Todo done={o.offlineFeesOwed.payments === 0} title={`${money(o.offlineFeesOwed.kobo)} in fees owed on ${o.offlineFeesOwed.payments} offline payment(s)`} text="Stores recorded these by hand; collect the fee from them." href="/admin/settlements" />
            </ul>
          </div>
        </div>
        <div className="col-xl-6">
          <div className="d-card">
            <div className="d-card-head"><h4>Latest reconciliation</h4><Link href="/admin/reconciliation" className="d-link fs-13">All runs</Link></div>
            {o.reconciliation.length ? (
              <Table head={["Day", "Mode", "Checked", "Problems"]}>
                {o.reconciliation.map((r) => (
                  <tr key={r.id}>
                    <td>{r.date}</td>
                    <td>{r.mode}</td>
                    <td>{r.checked}</td>
                    <td>{r.mismatches.length ? <span className="d-badge amber">{r.mismatches.length}</span> : <span className="d-badge green">None</span>}</td>
                  </tr>
                ))}
              </Table>
            ) : (
              <Empty compact icon="fa-list-check" title="No runs yet" text="Reconciliation runs every night at 02:00 Lagos time." />
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function Todo({ done, title, text, href }: { done: boolean; title: string; text?: string; href?: string }) {
  return (
    <li className={done ? "done" : undefined}>
      <span className="d-dot">{done ? <i className="fa-regular fa-check"></i> : <i className="fa-regular fa-exclamation"></i>}</span>
      <div className="d-step-text"><b>{title}</b>{text && <span>{text}</span>}</div>
      {!done && href && <Link className="d-btn sm" href={href}>Open</Link>}
    </li>
  );
}

// ==================================================================== MERCHANTS

interface MerchantRow {
  id: string;
  businessName: string;
  email: string;
  industry: string | null;
  country: string;
  currency: string;
  status: MerchantStatus;
  liveEnabled: boolean;
  enabledProducts: string[];
  pvFeeBps: number;
  submittedAt: string | null;
  approvedAt: string | null;
  createdAt: string;
}

const FILTERS: { id: MerchantStatus | ""; label: string }[] = [
  { id: "PENDING_REVIEW", label: "Waiting for review" },
  { id: "", label: "All" },
  { id: "ACTIVE", label: "Approved" },
  { id: "ONBOARDING", label: "Setting up" },
  { id: "REJECTED", label: "Changes needed" },
  { id: "SUSPENDED", label: "Suspended" },
];

export function MerchantsList({ initialStatus }: { initialStatus?: string }) {
  const [status, setStatus] = useState<MerchantStatus | "">((initialStatus as MerchantStatus) ?? "PENDING_REVIEW");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ page: String(page), ...(status ? { status } : {}), ...(search ? { q: search } : {}) });
  const { data, error } = useLoad<{ merchants: MerchantRow[]; total: number; page: number; pages: number }>(`/v1/admin/merchants?${params}`);

  return (
    <>
      <Head title="Merchants" text="Every business, its review status and live mode." />
      <div className="d-card">
        <div className="d-card-head flex-wrap gap-2">
          <div className="d-pills d-pills-wrap">
            {FILTERS.map((f) => (
              <button type="button" key={f.id || "all"} className={status === f.id ? "active" : undefined} onClick={() => { setStatus(f.id); setPage(1); }}>{f.label}</button>
            ))}
          </div>
          <form className="d-filters" role="search" onSubmit={(e) => { e.preventDefault(); setSearch(q.trim()); setPage(1); }}>
            <input className="d-input" placeholder="Name, email or ID" aria-label="Search merchants" value={q} onChange={(e) => setQ(e.target.value)} />
          </form>
        </div>
        {error && <div className="d-card-body"><p className="fs-14 mb-0">{error}</p></div>}
        {!data && !error && <div className="d-card-body fs-14">Loading...</div>}
        {data && (data.merchants.length ? (
          <>
            <Table head={["Merchant", "Status", "Live", "Fee", "Submitted", "Signed up"]}>
              {data.merchants.map((m) => (
                <tr key={m.id}>
                  <td className="strong"><Link className="d-link" href={`/admin/merchants/${m.id}`}>{m.businessName}</Link><div className="fs-13">{m.email}</div></td>
                  <td><StatusBadge s={m.status} /></td>
                  <td>{m.liveEnabled ? "Yes" : "No"}</td>
                  <td>{pct(m.pvFeeBps)}</td>
                  <td>{day(m.submittedAt)}</td>
                  <td>{day(m.createdAt)}</td>
                </tr>
              ))}
            </Table>
            <Pager page={data.page} pages={data.pages} total={data.total} onPage={setPage} />
          </>
        ) : (
          <Empty icon="fa-store" title="Nobody here" text={status === "PENDING_REVIEW" ? "No business is waiting for review." : "No merchants match."} />
        ))}
      </div>
    </>
  );
}

export function Pager({ page, pages, total, onPage }: { page: number; pages: number; total: number; onPage: (p: number) => void }) {
  if (pages <= 1) return <div className="d-card-body fs-13 pt-2">{total} in total</div>;
  return (
    <div className="d-card-body d-flex align-items-center gap-2 fs-13 pt-2">
      <span className="me-auto">{total} in total · page {page} of {pages}</span>
      <button type="button" className="d-btn sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
      <button type="button" className="d-btn sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
    </div>
  );
}

// ==================================================================== ONE MERCHANT

interface AuditEntry {
  id: string;
  actorType: string;
  actorId: string | null;
  actorName?: string | null;
  merchantId: string | null;
  merchant?: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
  createdAt: string;
}

interface MerchantDetail extends MerchantRow {
  phone: string | null;
  rcNumber: string | null;
  supportEmail: string | null;
  reviewNote: string | null;
  pvFeeCapKobo: string | null;
  allowedDomains: string[];
  bank: { bankName: string | null; bankCode: string | null; accountName: string | null; accountNumberLast4: string } | null;
  subaccounts: { test: string | null; live: string | null };
  checklist: { profile: boolean; bank: boolean; domain: boolean; testPlan: boolean; missing: string[] };
  rules: {
    allowedTenures: number[];
    markupBpsByTenure: Record<string, number>;
    minFirstPaymentBps: number;
    releasePolicy: string;
    priceSource: string;
    graceDays: number;
    lateFeeKobo: string;
    termsText: string | null;
  } | null;
  users: { id: string; name: string; email: string; role: string; active: boolean; emailVerified: boolean; twoFactor: boolean; lastLoginAt: string | null }[];
  plans: { mode: string; status: string; count: number }[];
  paid: { mode: string; amountKobo: string; pvFeeKobo: string }[];
  activity: AuditEntry[];
}

type Dialog = null | "approve" | "reject" | "suspend" | "fee";

export function MerchantDetailView({ id }: { id: string }) {
  const { can, toast } = useAdmin();
  const { data, error, reload } = useLoad<MerchantDetail>(`/v1/admin/merchants/${id}`);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [text, setText] = useState("");
  const [fee, setFee] = useState("");
  const [cap, setCap] = useState("");
  const [busy, setBusy] = useState(false);

  if (error) return <ErrorCard message={error} />;
  if (!data) return <Loading />;
  const m = data;

  const open = (d: Dialog) => {
    setText("");
    setFee(String(m.pvFeeBps / 100));
    setCap(m.pvFeeCapKobo ? String(Number(m.pvFeeCapKobo) / 100) : "");
    setDialog(d);
  };

  const act = async (path: string, body: object, done: string, method?: string) => {
    setBusy(true);
    try {
      await api(`/v1/admin/merchants/${m.id}/${path}`, { body, method });
      setDialog(null);
      reload();
      toast(done);
    } catch (e) {
      void showError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  const feeBps = Math.round(Number(fee) * 100);
  const feeOk = fee.trim() !== "" && Number.isFinite(feeBps) && feeBps >= 0 && feeBps <= 1000;
  const capKobo = cap.trim() ? Math.round(Number(cap) * 100) : null;

  const reactivate = async () => {
    if (await confirmAction(`Reactivate ${m.businessName}?`, "Their dashboard, checkout and API work again. They get an email.", "Reactivate")) await act("reactivate", {}, "Reactivated");
  };

  const plansIn = (mode: string) => m.plans.filter((p) => p.mode === mode).reduce((n, p) => n + p.count, 0);
  const paidIn = (mode: string) => m.paid.find((p) => p.mode === mode);

  return (
    <>
      <div className="d-crumb"><Link href="/admin/merchants"><i className="fa-regular fa-arrow-left me-1"></i> Merchants</Link></div>
      <Head title={m.businessName} text={`${m.email} · ${m.id}`}>
        <div className="d-flex flex-wrap gap-2">
          {can("review") && m.status === "PENDING_REVIEW" && (
            <>
              <button type="button" className="d-btn primary" onClick={() => open("approve")}><i className="fa-regular fa-check"></i> Approve</button>
              <button type="button" className="d-btn" onClick={() => open("reject")}>Ask for changes</button>
            </>
          )}
          {can("fee") && <button type="button" className="d-btn" onClick={() => open("fee")}>Change fee</button>}
          {can("review") && m.status === "SUSPENDED" && <button type="button" className="d-btn" onClick={() => void reactivate()}>Reactivate</button>}
          {can("review") && m.status !== "SUSPENDED" && <button type="button" className="d-btn danger" onClick={() => open("suspend")}>Suspend</button>}
        </div>
      </Head>

      <div className="row g-3">
        <div className="col-xl-7">
          <div className="d-card d-card-body mb-3">
            <div className="d-flex align-items-center gap-2 mb-3"><StatusBadge s={m.status} />{m.liveEnabled && <span className="d-badge green">Live on</span>}</div>
            {m.reviewNote && <div className="d-note warn mb-3"><i className="fa-regular fa-note-sticky"></i><span>{m.reviewNote}</span></div>}
            <dl className="d-kv-list">
              <dt>Industry</dt><dd>{m.industry ?? "-"}</dd>
              <dt>Country / currency</dt><dd>{m.country} · {m.currency}</dd>
              <dt>Phone</dt><dd>{m.phone ?? "-"}</dd>
              <dt>RC / BN number</dt><dd>{m.rcNumber ?? "-"}</dd>
              <dt>Support email</dt><dd>{m.supportEmail ?? "-"}</dd>
              <dt>Websites</dt><dd>{m.allowedDomains.length ? m.allowedDomains.join(", ") : "-"}</dd>
              <dt>Products</dt><dd>{m.enabledProducts.join(", ") || "-"}</dd>
              <dt>Payout account</dt><dd>{m.bank ? `${m.bank.accountName ?? ""} · ${m.bank.bankName ?? m.bank.bankCode} •••• ${m.bank.accountNumberLast4}` : "-"}</dd>
              <dt>Subaccounts</dt><dd>test {m.subaccounts.test ?? "-"} · live {m.subaccounts.live ?? "-"}</dd>
              <dt>PennyVault fee</dt><dd>{pct(m.pvFeeBps)}{m.pvFeeCapKobo ? `, at most ${money(m.pvFeeCapKobo, m.currency)} per payment` : ""}</dd>
              <dt>Submitted</dt><dd>{when(m.submittedAt)}</dd>
              <dt>Approved</dt><dd>{when(m.approvedAt)}</dd>
            </dl>
          </div>

          {m.rules && (
            <div className="d-card d-card-body mb-3">
              <h4 className="mb-3">Installment rules</h4>
              <dl className="d-kv-list">
                <dt>Months</dt><dd>{m.rules.allowedTenures.join(", ")}</dd>
                <dt>Markup</dt><dd>{Object.entries(m.rules.markupBpsByTenure).map(([t, b]) => `${t} mo ${pct(b)}`).join(" · ") || "none"}</dd>
                <dt>Minimum first payment</dt><dd>{pct(m.rules.minFirstPaymentBps)}</dd>
                <dt>Item release</dt><dd>{words(m.rules.releasePolicy)}</dd>
                <dt>Prices from</dt><dd>{words(m.rules.priceSource)}</dd>
                <dt>Grace days / late fee</dt><dd>{m.rules.graceDays} days · {money(m.rules.lateFeeKobo, m.currency)}</dd>
                <dt>Extra terms</dt><dd>{m.rules.termsText || "-"}</dd>
              </dl>
            </div>
          )}

          <div className="d-card">
            <div className="d-card-head"><h4>Recent activity</h4><Link className="d-link fs-13" href={`/admin/audit?merchantId=${m.id}`}>Full log</Link></div>
            <AuditTable entries={m.activity} />
          </div>
        </div>

        <div className="col-xl-5">
          <div className="d-card d-card-body mb-3">
            <h4 className="mb-2">Ready for live?</h4>
            {m.checklist.missing.length ? (
              <ul className="fs-14 mb-0">{m.checklist.missing.map((x) => <li key={x}>{x}</li>)}</ul>
            ) : (
              <p className="fs-14 mb-0"><i className="fa-regular fa-circle-check id-color me-1"></i> Profile, bank, website and a test plan are all done.</p>
            )}
          </div>
          <div className="d-card d-card-body mb-3">
            <h4 className="mb-3">Plans and payments</h4>
            <dl className="d-kv-list">
              <dt>Test plans</dt><dd>{plansIn("test")} · {money(paidIn("test")?.amountKobo ?? 0, m.currency)} paid</dd>
              <dt>Live plans</dt><dd>{plansIn("live")} · {money(paidIn("live")?.amountKobo ?? 0, m.currency)} paid</dd>
              <dt>Our live fees</dt><dd>{money(paidIn("live")?.pvFeeKobo ?? 0, m.currency)}</dd>
            </dl>
            <Link className="d-link fs-14 d-inline-block mt-3" href={`/admin/payments?merchantId=${m.id}`}>See payments</Link>
          </div>
          <div className="d-card">
            <div className="d-card-head"><h4>Team</h4></div>
            <Table head={["Person", "Role", "2FA", "Last sign-in"]}>
              {m.users.map((u) => (
                <tr key={u.id}>
                  <td className="strong">{u.name}<div className="fs-13">{u.email}{!u.active && " (removed)"}</div></td>
                  <td>{words(u.role)}</td>
                  <td>{u.twoFactor ? "On" : "Off"}</td>
                  <td>{day(u.lastLoginAt)}</td>
                </tr>
              ))}
            </Table>
          </div>
        </div>
      </div>

      <Modal
        open={dialog === "approve"}
        title={`Approve ${m.businessName}`}
        onClose={() => setDialog(null)}
        footer={
          <button type="button" className="d-btn primary" disabled={busy || !feeOk} onClick={() => void act("approve", { note: text.trim() || undefined, ...(feeBps !== m.pvFeeBps ? { pvFeeBps: feeBps } : {}) }, "Approved: live mode is on")}>
            {busy ? "Approving..." : "Approve and turn on live"}
          </button>
        }
      >
        <p className="fs-14">We create their live Paystack subaccount and turn on live mode. They get an email and make their own live keys.</p>
        <div className="d-field">
          <label htmlFor="ap-fee">PennyVault fee (%)</label>
          <input id="ap-fee" className="d-input" inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} disabled={!can("fee")} />
          {!can("fee") && <div className="d-hint">Only finance can change the fee.</div>}
        </div>
        <div className="d-field mb-0">
          <label htmlFor="ap-note">Note (optional, kept on the business)</label>
          <textarea id="ap-note" className="d-input" rows={3} value={text} onChange={(e) => setText(e.target.value)} />
        </div>
      </Modal>

      <Modal
        open={dialog === "reject" || dialog === "suspend"}
        title={dialog === "reject" ? "Ask for changes" : `Suspend ${m.businessName}`}
        onClose={() => setDialog(null)}
        footer={
          <button
            type="button"
            className={`d-btn ${dialog === "suspend" ? "danger" : "primary"}`}
            disabled={busy || text.trim().length < 5}
            onClick={() => void act(dialog === "reject" ? "reject" : "suspend", { reason: text.trim() }, dialog === "reject" ? "Sent back for changes" : "Suspended")}
          >
            {dialog === "reject" ? "Send to the business" : "Suspend"}
          </button>
        }
      >
        <p className="fs-14">
          {dialog === "reject"
            ? "The business sees this in their dashboard and by email, then fixes it and submits again. Test mode keeps working."
            : "Their dashboard, widget, checkout and API stop at once, and everyone on their team is signed out. Existing plans keep collecting."}
        </p>
        <div className="d-field mb-0">
          <label htmlFor="rs-text">{dialog === "reject" ? "What needs to change" : "Reason"}</label>
          <textarea id="rs-text" className="d-input" rows={4} value={text} onChange={(e) => setText(e.target.value)} />
        </div>
      </Modal>

      <Modal
        open={dialog === "fee"}
        title="Change the PennyVault fee"
        onClose={() => setDialog(null)}
        footer={
          <button type="button" className="d-btn primary" disabled={busy || !feeOk} onClick={() => void act("fee", { pvFeeBps: feeBps, pvFeeCapKobo: capKobo === null ? null : String(capKobo) }, "Fee updated", "PUT")}>
            Save fee
          </button>
        }
      >
        <p className="fs-14">New payments use it straight away. Plans already running keep the fee of each payment as it is charged.</p>
        <div className="d-field">
          <label htmlFor="fe-fee">Fee (%), up to 10</label>
          <input id="fe-fee" className="d-input" inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} />
        </div>
        <div className="d-field mb-0">
          <label htmlFor="fe-cap">Most per payment ({m.currency}, empty = no cap)</label>
          <input id="fe-cap" className="d-input" inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value)} />
        </div>
      </Modal>
    </>
  );
}

// ==================================================================== PAYMENTS

interface Txn {
  id: string;
  mode: "test" | "live";
  kind: string;
  status: string;
  reference: string;
  amountKobo: string;
  pvFeeKobo: string;
  refundedKobo: string;
  currency: string;
  merchantId: string;
  merchant: string;
  customer: { name: string; email: string };
  planId: string | null;
  offline: boolean;
  needsReview: boolean;
  reviewNote: string | null;
  failureReason: string | null;
  createdAt: string;
}

export function PaymentsView({ merchantId }: { merchantId?: string }) {
  const { can, toast } = useAdmin();
  const [review, setReview] = useState(!merchantId);
  const [mode, setMode] = useState<"" | "test" | "live">("");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [resolving, setResolving] = useState<Txn | null>(null);
  const [refunding, setRefunding] = useState<Txn | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const params = new URLSearchParams({ page: String(page), ...(review ? { review: "true" } : {}), ...(mode ? { mode } : {}), ...(search ? { q: search } : {}), ...(merchantId ? { merchantId } : {}) });
  const { data, error, reload } = useLoad<{ transactions: Txn[]; total: number; page: number; pages: number }>(`/v1/admin/transactions?${params}`);

  const resolve = async () => {
    if (!resolving) return;
    setBusy(true);
    try {
      await api(`/v1/admin/transactions/${resolving.id}/resolve`, { body: { note: note.trim() } });
      setResolving(null);
      reload();
      toast("Closed");
    } catch (e) {
      void showError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Head title="Payments" text={merchantId ? "This merchant's payments." : "Every payment through PennyVault. Flagged ones need a person: refund them here, or sort them out and close them."} />
      <div className="d-card">
        <div className="d-card-head flex-wrap gap-2">
          <div className="d-pills">
            <button type="button" className={review ? "active" : undefined} onClick={() => { setReview(true); setPage(1); }}>Flagged for review</button>
            <button type="button" className={!review ? "active" : undefined} onClick={() => { setReview(false); setPage(1); }}>All</button>
          </div>
          <form className="d-filters" role="search" onSubmit={(e) => { e.preventDefault(); setSearch(q.trim()); setPage(1); }}>
            <select className="d-input" aria-label="Mode" value={mode} onChange={(e) => { setMode(e.target.value as typeof mode); setPage(1); }}>
              <option value="">Test and live</option>
              <option value="live">Live only</option>
              <option value="test">Test only</option>
            </select>
            <input className="d-input" placeholder="Reference, payment or plan ID" aria-label="Search payments" value={q} onChange={(e) => setQ(e.target.value)} />
          </form>
        </div>
        {error && <div className="d-card-body"><p className="fs-14 mb-0">{error}</p></div>}
        {!data && !error && <div className="d-card-body fs-14">Loading...</div>}
        {data && (data.transactions.length ? (
          <>
            <Table head={["When", "Merchant", "Buyer", "Kind", "Amount", "Status", ""]}>
              {data.transactions.map((t) => (
                <tr key={t.id}>
                  <td className="fs-13">{when(t.createdAt)}<div>{t.mode}</div></td>
                  <td><Link className="d-link" href={`/admin/merchants/${t.merchantId}`}>{t.merchant}</Link></td>
                  <td className="fs-13">{t.customer.name}<div>{t.customer.email}</div></td>
                  <td className="fs-13">{words(t.kind)}{t.offline && " · offline"}<div className="text-truncate" style={{ maxWidth: 160 }} title={t.reference}>{t.reference}</div></td>
                  <td className="num">{money(t.amountKobo, t.currency)}</td>
                  <td>
                    <span className={`d-badge ${t.status === "SUCCESS" ? "green" : t.status === "FAILED" ? "red" : "amber"}`}>{words(t.status)}</span>
                    {t.needsReview && <div className="fs-13 mt-1" style={{ maxWidth: 260 }}>{t.reviewNote}</div>}
                    {!t.needsReview && t.failureReason && <div className="fs-13 mt-1">{t.failureReason}</div>}
                  </td>
                  <td className="text-nowrap">
                    <div className="d-flex gap-1 justify-content-end">
                      {can("payments") && !t.offline && (t.status === "SUCCESS" || t.status === "PARTIALLY_REFUNDED") && t.kind !== "CARD_CHECK" && <button type="button" className="d-btn sm" onClick={() => setRefunding(t)}>Refund</button>}
                      {t.needsReview && can("payments") && <button type="button" className="d-btn sm" onClick={() => { setNote(""); setResolving(t); }}>Close</button>}
                    </div>
                  </td>
                </tr>
              ))}
            </Table>
            <Pager page={data.page} pages={data.pages} total={data.total} onPage={setPage} />
          </>
        ) : (
          <Empty icon="fa-scale-balanced" title={review ? "Nothing flagged" : "No payments"} text={review ? "No payment is waiting for a person." : "No payments match."} />
        ))}
      </div>

      {refunding && (
        <RefundModal
          t={refunding}
          onClose={() => setRefunding(null)}
          onDone={() => {
            setRefunding(null);
            reload();
            toast("Refund started");
          }}
        />
      )}

      <Modal
        open={resolving !== null}
        title="Close this flagged payment"
        onClose={() => setResolving(null)}
        footer={<button type="button" className="d-btn primary" disabled={busy || note.trim().length < 5} onClick={() => void resolve()}>Close it</button>}
      >
        {resolving && (
          <>
            <div className="d-note warn mb-3"><i className="fa-regular fa-triangle-exclamation"></i><span>{resolving.reviewNote}</span></div>
            <p className="fs-14">Use Refund on the payment to send money back. For anything else (an adjustment with the store, a refund done in Paystack), do it first; this only records what was done.</p>
            <div className="d-field mb-0">
              <label htmlFor="rv-note">What was done</label>
              <textarea id="rv-note" className="d-input" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Refunded ₦5,000 in Paystack on 15 Dec" />
            </div>
          </>
        )}
      </Modal>
    </>
  );
}

// ==================================================================== RECONCILIATION

const KIND_TEXT: Record<string, string> = {
  missed_webhook: "Paid, but we missed Paystack's message (now applied)",
  amount_mismatch: "Amount differs from Paystack",
  currency_mismatch: "Currency differs from Paystack",
  not_paid_at_paystack: "We show it paid, Paystack doesn't",
  needs_review: "Waiting for a person",
  charge_stuck: "Automatic charge stuck as pending",
  verify_error: "Paystack couldn't be asked",
};

export function ReconciliationView() {
  const { can, toast } = useAdmin();
  const [mode, setMode] = useState<"test" | "live">("live");
  const { data, error, reload } = useLoad<Run[]>(`/v1/admin/reconciliation?mode=${mode}`);
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      const r = await api<Run>("/v1/admin/reconciliation/run", { body: { mode } });
      reload();
      setOpenId(r.id);
      toast(`Checked ${r.checked} payment(s)`);
    } catch (e) {
      void showError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Head title="Reconciliation" text="Every night at 02:00 Lagos time we compare our payments with Paystack's. Problems are emailed to the ops address.">
        {can("payments") && <button type="button" className="d-btn primary" disabled={busy} onClick={() => void run()}><i className="fa-regular fa-play"></i> {busy ? "Running..." : "Run now"}</button>}
      </Head>
      <div className="d-card">
        <div className="d-card-head">
          <div className="d-pills">
            <button type="button" className={mode === "live" ? "active" : undefined} onClick={() => setMode("live")}>Live</button>
            <button type="button" className={mode === "test" ? "active" : undefined} onClick={() => setMode("test")}>Test</button>
          </div>
        </div>
        {error && <div className="d-card-body"><p className="fs-14 mb-0">{error}</p></div>}
        {!data && !error && <div className="d-card-body fs-14">Loading...</div>}
        {data && (data.length ? (
          <Table head={["Day", "Checked", "Problems", ""]}>
            {data.map((r) => (
              <RunRows key={r.id} run={r} open={openId === r.id} onToggle={() => setOpenId(openId === r.id ? null : r.id)} />
            ))}
          </Table>
        ) : (
          <Empty icon="fa-list-check" title="No runs yet" text={`No ${mode} reconciliation has run yet.`} />
        ))}
      </div>
    </>
  );
}

function RunRows({ run, open, onToggle }: { run: Run; open: boolean; onToggle: () => void }) {
  return (
    <>
      <tr>
        <td className="strong">{run.date}<div className="fs-13">ran {when(run.ranAt)}</div></td>
        <td>{run.checked}</td>
        <td>{run.mismatches.length ? <span className="d-badge amber">{run.mismatches.length}</span> : <span className="d-badge green">None</span>}</td>
        <td>{run.mismatches.length > 0 && <button type="button" className="d-btn sm" onClick={onToggle}>{open ? "Hide" : "Show"}</button>}</td>
      </tr>
      {open && (
        <tr>
          <td colSpan={4}>
            <Table head={["Problem", "Reference", "Detail", ""]}>
              {run.mismatches.map((x, i) => (
                <tr key={`${x.transactionId}-${x.kind}-${i}`}>
                  <td className="fs-13">{KIND_TEXT[x.kind] ?? words(x.kind)}</td>
                  <td className="fs-13">{x.reference}</td>
                  <td className="fs-13">{x.detail}</td>
                  <td><Link className="d-link fs-13" href={`/admin/payments?merchantId=${x.merchantId}`}>Merchant</Link></td>
                </tr>
              ))}
            </Table>
          </td>
        </tr>
      )}
    </>
  );
}

// ==================================================================== FLAGS

interface Flag {
  key: string;
  enabled: boolean;
  description: string | null;
  updatedAt: string;
}

export function FlagsView() {
  const { can, toast } = useAdmin();
  const { data, error, reload } = useLoad<Flag[]>("/v1/admin/flags");

  const flip = async (f: Flag) => {
    const ok = await confirmAction(`${f.enabled ? "Turn off" : "Turn on"} ${f.key}?`, f.description ?? "This changes the platform for every merchant within a minute.", f.enabled ? "Turn off" : "Turn on");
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
      <Head title="Feature flags" text="Switches for the whole platform. Changes reach every server within a minute." />
      <div className="d-card">
        <Table head={["Flag", "What it does", "State", ""]}>
          {data.map((f) => (
            <tr key={f.key}>
              <td className="strong">{f.key}</td>
              <td className="fs-13">{f.description ?? "-"}</td>
              <td><span className={`d-badge ${f.enabled ? "green" : "red"}`}>{f.enabled ? "On" : "Off"}</span></td>
              <td>{can("flags") && <button type="button" className="d-btn sm" onClick={() => void flip(f)}>{f.enabled ? "Turn off" : "Turn on"}</button>}</td>
            </tr>
          ))}
        </Table>
      </div>
    </>
  );
}

// ==================================================================== AUDIT LOG

export function AuditTable({ entries }: { entries: AuditEntry[] }) {
  if (!entries.length) return <Empty compact icon="fa-clipboard-list" title="Nothing recorded" text="Important actions show up here." />;
  return (
    <Table head={["When", "Who", "Action", "Details"]}>
      {entries.map((a) => (
        <tr key={a.id}>
          <td className="fs-13">{when(a.createdAt)}</td>
          <td className="fs-13">{a.actorName ?? words(a.actorType)}<div>{a.merchant ?? ""}</div></td>
          <td className="fs-13 strong">{a.action}</td>
          <td style={{ maxWidth: 360 }}>{a.after !== null && a.after !== undefined ? <pre className="d-json">{JSON.stringify(a.after, null, 1)}</pre> : <span className="fs-13">-</span>}</td>
        </tr>
      ))}
    </Table>
  );
}

export function AuditView({ merchantId }: { merchantId?: string }) {
  const [action, setAction] = useState("");
  const [filter, setFilter] = useState("");
  const [before, setBefore] = useState<string[]>([]);
  const cursor = before[before.length - 1];
  const params = new URLSearchParams({ ...(merchantId ? { merchantId } : {}), ...(filter ? { action: filter } : {}), ...(cursor ? { before: cursor } : {}) });
  const { data, error } = useLoad<{ entries: (AuditEntry & { actorName: string | null; merchant: string | null })[]; next: string | null }>(`/v1/admin/audit?${params}`);

  return (
    <>
      <Head title="Audit log" text={merchantId ? "Everything recorded for this merchant." : "Who changed what, and when. Newest first."} />
      <div className="d-card">
        <div className="d-card-head flex-wrap gap-2">
          <form className="d-filters" role="search" onSubmit={(e) => { e.preventDefault(); setFilter(action.trim()); setBefore([]); }}>
            <input className="d-input" placeholder="Action starts with, e.g. merchant." aria-label="Filter by action" value={action} onChange={(e) => setAction(e.target.value)} />
            <button type="submit" className="d-btn sm">Filter</button>
          </form>
          {merchantId && <Link className="d-link fs-13" href="/admin/audit">All merchants</Link>}
        </div>
        {error && <div className="d-card-body"><p className="fs-14 mb-0">{error}</p></div>}
        {!data && !error && <div className="d-card-body fs-14">Loading...</div>}
        {data && <AuditTable entries={data.entries} />}
        {data && (before.length > 0 || data.next) && (
          <div className="d-card-body d-flex gap-2 pt-2">
            <button type="button" className="d-btn sm" disabled={!before.length} onClick={() => setBefore((b) => b.slice(0, -1))}>Newer</button>
            <button type="button" className="d-btn sm" disabled={!data.next} onClick={() => data.next && setBefore((b) => [...b, data.next!])}>Older</button>
          </div>
        )}
      </div>
    </>
  );
}
