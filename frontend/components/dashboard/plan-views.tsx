"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { api, ApiError, type CatalogItem, type Minor } from "@/lib/api";
import { confirmAction, showError, showFieldErrors, type FieldIssue } from "@/lib/alerts";
import { currencySymbol, fromMinor, groupDigits, toMinor } from "@/lib/money";
import Modal from "@/components/ui/modal";
import { useDashboard } from "./dashboard-context";
import { Empty, Head, Loading, ProductOff, Stat, useLoad } from "./ui";

/*
 * Installments in the dashboard, fed by the merchant API (/v1/merchant/overview, plans, customers,
 * transactions, sandbox). Every list keeps its empty state for a store with no rows yet.
 */

// ==================================================================== shapes

type PlanStatus = "ACTIVE" | "OVERDUE" | "DEFAULTED" | "COMPLETED" | "PAID_OFF" | "CANCELLED" | "WRITTEN_OFF";
type InstallmentStatus = "UPCOMING" | "DUE" | "FAILED" | "OVERDUE" | "PAID" | "WAIVED" | "CANCELLED";
type TxnStatus = "PENDING" | "SUCCESS" | "FAILED" | "REFUNDED" | "PARTIALLY_REFUNDED";
type TxnKind = "FIRST_INSTALLMENT" | "INSTALLMENT" | "PAYOFF" | "CARD_CHECK";

export interface Activity {
  id: string;
  type: string;
  ok: boolean;
  title: string;
  text: string;
  at: string;
  planId: string | null;
}

interface Overview {
  collectedKobo: Minor;
  refundedKobo: Minor;
  paystackFeeKobo: Minor;
  pvFeeKobo: Minor;
  merchantNetKobo: Minor;
  payments: number;
  plans: { active: number; overdue: number; defaulted: number; completed: number; cancelled: number };
  outstandingKobo: Minor;
  dueNext30Kobo: Minor;
  upcoming: { installmentId: string; planId: string; customer: string; itemName: string; sequence: number; tenure: number; dueDate: string; amountKobo: Minor; status: InstallmentStatus }[];
  needsReview: number;
  activity: Activity[];
}

interface PlanRow {
  id: string;
  customer: { id: string; name: string; email: string; phone: string | null };
  itemName: string;
  merchantRef: string | null;
  totalKobo: Minor;
  amountPaidKobo: Minor;
  paidCount: number;
  tenure: number;
  nextDueDate: string | null;
  status: PlanStatus;
  releaseStatus: "NOT_RELEASED" | "RELEASED";
  createdAt: string;
}

type PlanFilter = "all" | "active" | "overdue" | "defaulted" | "completed" | "cancelled" | "written_off";

interface PlanList {
  plans: PlanRow[];
  page: number;
  pageSize: number;
  total: number;
  counts: Record<PlanFilter, number>;
}

interface Payment {
  id: string;
  reference: string;
  kind: TxnKind;
  sequence: number | null;
  status: TxnStatus;
  amountKobo: Minor;
  paystackFeeKobo: Minor;
  pvFeeKobo: Minor;
  merchantNetKobo: Minor;
  refundedKobo: Minor;
  failureReason: string | null;
  needsReview: boolean;
  reviewNote: string | null;
  /** set when the store recorded it by hand (the customer paid them directly) */
  offline?: { method: OfflineMethod | null; paidOn: string | null; reference: string | null; note: string | null; voided: boolean; canVoid: boolean } | null;
  paidAt: string | null;
  createdAt: string;
}

type OfflineMethod = "cash" | "bank_transfer" | "pos" | "other";
const OFFLINE_METHODS: { id: OfflineMethod; label: string }[] = [
  { id: "cash", label: "Cash" },
  { id: "bank_transfer", label: "Bank transfer to you" },
  { id: "pos", label: "POS" },
  { id: "other", label: "Other" },
];
const offlineLabel = (m: OfflineMethod | null) => OFFLINE_METHODS.find((x) => x.id === m)?.label ?? "Offline";

type DefaultAction = "KEEP_CHARGING" | "STOP_CHARGING" | "COLLECTIONS" | "WRITE_OFF";

interface PlanDetail {
  plan: {
    id: string;
    mode: "TEST" | "LIVE";
    status: PlanStatus;
    itemName: string;
    merchantRef: string | null;
    priceKobo: Minor;
    markupKobo: Minor;
    totalKobo: Minor;
    customerTotalKobo: Minor;
    feePaidBy: "MERCHANT" | "CUSTOMER";
    tenure: number;
    amountPaidKobo: Minor;
    remainingKobo: Minor;
    nextDueDate: string | null;
    autopay: boolean;
    releasePolicy: "ON_FIRST_PAYMENT" | "ON_FULL_PAYMENT" | "MERCHANT_DECIDES";
    releaseStatus: "NOT_RELEASED" | "RELEASED";
    notes: string;
    createdAt: string;
    completedAt: string | null;
    cancelledAt: string | null;
    chargesStopped: boolean;
    collectionsAt: string | null;
    writtenOffAt: string | null;
    writtenOffKobo: Minor | null;
    collectionsPartner: boolean;
    defaultAction: DefaultAction;
  };
  customer: { id: string; name: string; email: string; phone: string | null; verified: boolean };
  card: { brand: string | null; last4: string; expMonth: string; expYear: string; bank: string | null; active: boolean } | null;
  installments: { id: string; sequence: number; dueDate: string; amountKobo: Minor; chargeKobo: Minor; lateFeeKobo: Minor; status: InstallmentStatus; paidAt: string | null; attempts: number; nextAttemptAt: string | null }[];
  payments: Payment[];
  refundableKobo: Minor;
  activity: Activity[];
}

// ==================================================================== small helpers

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2027-01-14" or an ISO time -> "14 Jan 2027" (date-only values are not shifted by the time zone) */
export function dateText(v: string | null | undefined): string {
  if (!v) return "-";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (m) return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
  const d = new Date(v);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

const timeText = (v: string) => new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** "2348035551234" (how phones are stored) -> "0803 555 1234" */
export function phoneText(p: string | null | undefined): string {
  if (!p) return "-";
  const local = /^234(\d{10})$/.exec(p)?.[1];
  return local ? `0${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}` : p;
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");

const PLAN_BADGE: Record<PlanStatus, [string, string]> = {
  ACTIVE: ["green", "Active"],
  OVERDUE: ["amber", "Overdue"],
  DEFAULTED: ["red", "Defaulted"],
  COMPLETED: ["blue", "Completed"],
  PAID_OFF: ["blue", "Paid off"],
  CANCELLED: ["", "Cancelled"],
  WRITTEN_OFF: ["", "Written off"],
};

export function PlanBadge({ status }: { status: PlanStatus }) {
  const [tone, label] = PLAN_BADGE[status];
  return <span className={`d-badge ${tone}`}>{label}</span>;
}

const PAYMENT_BADGE: Record<TxnStatus, [string, string]> = {
  PENDING: ["", "Pending"],
  SUCCESS: ["green", "Paid"],
  FAILED: ["red", "Failed"],
  REFUNDED: ["", "Refunded"],
  PARTIALLY_REFUNDED: ["amber", "Part refunded"],
};

function PaymentBadge({ p }: { p: Pick<Payment, "status" | "needsReview" | "offline"> }) {
  if (p.needsReview) return <span className="d-badge amber">Needs review</span>;
  if (p.offline?.voided) return <span className="d-badge">Undone</span>;
  const [tone, label] = PAYMENT_BADGE[p.status];
  return <span className={`d-badge ${tone}`}>{label}</span>;
}

const KIND: Record<TxnKind, string> = { FIRST_INSTALLMENT: "Payment", INSTALLMENT: "Payment", PAYOFF: "Early payoff", CARD_CHECK: "Card check" };
const paymentLabel = (p: { kind: TxnKind; sequence: number | null }, tenure?: number | null) =>
  p.sequence ? `${KIND[p.kind]} ${p.sequence}${tenure ? ` of ${tenure}` : ""}` : KIND[p.kind];

const big = (v: Minor) => BigInt(v);
const fees = (p: { paystackFeeKobo: Minor; pvFeeKobo: Minor }) => (big(p.paystackFeeKobo) + big(p.pvFeeKobo)).toString();

function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return null;
  return (
    <div className="d-card-head d-pager">
      <span className="fs-13">
        {(page - 1) * pageSize + 1}-{Math.min(page * pageSize, total)} of {total}
      </span>
      <div className="d-flex gap-2">
        <button type="button" className="d-btn sm" disabled={page <= 1} onClick={() => onPage(page - 1)}><i className="fa-regular fa-chevron-left"></i> Previous</button>
        <button type="button" className="d-btn sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next <i className="fa-regular fa-chevron-right"></i></button>
      </div>
    </div>
  );
}

/** A search box that tells the page 300 ms after the person stops typing. */
function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  const [text, setText] = useState(value);
  const [shown, setShown] = useState(value);
  const first = useRef(true);
  // the address changed from outside (Back, the top search): show its text
  if (value !== shown) {
    setShown(value);
    setText(value);
  }
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = window.setTimeout(() => onChange(text.trim()), 300);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  return <input type="search" className="d-input d-search-input" placeholder={placeholder} aria-label={placeholder} value={text} onChange={(e) => setText(e.target.value)} />;
}

function ErrorCard({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="d-card">
      <Empty icon="fa-plug-circle-exclamation" title="We couldn't load this" text={message}>
        {onRetry && <button type="button" className="d-btn" onClick={onRetry}>Try again</button>}
      </Empty>
    </div>
  );
}

export function ActivityList({ events, empty }: { events: Activity[]; empty?: string }) {
  const router = useRouter();
  if (!events.length) return <Empty compact icon="fa-wave-square" title="No activity yet" text={empty ?? "Payments, new plans and plan changes will show up here."} />;
  return (
    <ul className="d-activity">
      {events.map((e) => (
        <li key={e.id} className={e.planId ? "click" : undefined} onClick={e.planId ? () => router.push(`/dashboard/installments/${e.planId}`) : undefined}>
          <span className={`d-act-icon${e.ok ? "" : " bad"}`}><i className={`fa-regular ${e.ok ? "fa-check" : "fa-xmark"}`}></i></span>
          <div className="d-act-text">
            <b>{e.title}</b>
            <span>{e.text}</span>
          </div>
          <time className="fs-13" dateTime={e.at}>{timeText(e.at)}</time>
        </li>
      ))}
    </ul>
  );
}

// ==================================================================== OVERVIEW pieces

/** The "Recent activity" card body on the overview tab. */
export function RecentActivity() {
  const { data, error } = useLoad<Overview>("/v1/merchant/overview");
  if (error) return <Empty compact icon="fa-plug-circle-exclamation" title="Couldn't load activity" text={error} />;
  if (!data) return <div className="p-4 text-center"><i className="fa-regular fa-spinner fa-spin id-color"></i></div>;
  return <ActivityList events={data.activity} />;
}

/** The Installments tab of the overview: totals and the next payments due. */
export function InstallmentsNumbers() {
  const { money } = useDashboard();
  const router = useRouter();
  const { data, error } = useLoad<Overview>("/v1/merchant/overview");
  if (error) return <ErrorCard message={error} />;
  if (!data) return <Loading />;
  const open = data.plans.active + data.plans.overdue + data.plans.defaulted;
  return (
    <>
      {data.needsReview > 0 && (
        <div className="d-note warn mb-3">
          <i className="fa-regular fa-triangle-exclamation"></i>
          <span>{data.needsReview === 1 ? "1 payment needs" : `${data.needsReview} payments need`} a check by PennyVault before anything else happens. We&apos;ll contact you.</span>
        </div>
      )}
      <div className="row g-3 mb-3">
        <div className="col-xl-3 col-sm-6"><Stat label="Total collected" icon="fa-sack-dollar" value={money(data.collectedKobo)} sub={`${data.payments} payment${data.payments === 1 ? "" : "s"}${big(data.refundedKobo) > BigInt(0) ? `, ${money(data.refundedKobo)} refunded` : ""}`} /></div>
        <div className="col-xl-3 col-sm-6"><Stat label="Open plans" icon="fa-calendar-check" value={String(open)} sub={`${data.plans.overdue} overdue · ${data.plans.completed} completed`} /></div>
        <div className="col-xl-3 col-sm-6"><Stat label="Due in next 30 days" icon="fa-clock" value={money(data.dueNext30Kobo)} sub="expected collections" /></div>
        <div className="col-xl-3 col-sm-6"><Stat label="Outstanding" icon="fa-hourglass-half" value={money(data.outstandingKobo)} sub="still to be paid on open plans" /></div>
      </div>
      <div className="d-card mb-4">
        <div className="d-card-head">
          <h4>Upcoming payments</h4>
          <Link href="/dashboard/installments" className="d-link fs-13">View all plans</Link>
        </div>
        {data.upcoming.length ? (
          <div className="d-table-wrap">
            <table className="d-table">
              <thead><tr><th>Due</th><th>Customer</th><th>Item</th><th>Payment</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {data.upcoming.map((u) => (
                  <tr key={u.installmentId} className="click" onClick={() => router.push(`/dashboard/installments/${u.planId}`)}>
                    <td className="strong">{dateText(u.dueDate)}{u.status === "OVERDUE" && <span className="d-badge amber ms-2">Overdue</span>}</td>
                    <td>{u.customer}</td>
                    <td>{u.itemName}</td>
                    <td>{u.sequence} of {u.tenure}</td>
                    <td className="num strong">{money(u.amountKobo)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty compact icon="fa-calendar" title="Nothing due" text="Upcoming customer payments will appear here." />
        )}
      </div>
    </>
  );
}

// ==================================================================== PLANS LIST

const FILTERS: { key: PlanFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "active", label: "Active" },
  { key: "overdue", label: "Overdue" },
  { key: "defaulted", label: "Defaulted" },
  { key: "completed", label: "Completed" },
  { key: "cancelled", label: "Cancelled" },
  { key: "written_off", label: "Written off" },
];

export function InstallmentsView() {
  const { me, money } = useDashboard();
  const router = useRouter();
  const params = useSearchParams();
  const on = me.merchant.enabledProducts.includes("installments");
  const filter = (FILTERS.find((f) => f.key === params.get("status"))?.key ?? "all") as PlanFilter;
  const q = params.get("q") ?? "";
  const page = Math.max(1, Number(params.get("page")) || 1);
  const qs = new URLSearchParams({ status: filter, page: String(page), ...(q ? { q } : {}) }).toString();
  const { data, error, reload } = useLoad<PlanList>(on ? `/v1/merchant/plans?${qs}` : null);

  // filters live in the address, so Back and shared links work
  const go = (next: { status?: PlanFilter; q?: string; page?: number }) => {
    const p = new URLSearchParams();
    const st = next.status ?? filter;
    const text = next.q ?? q;
    const pg = next.page ?? 1;
    if (st !== "all") p.set("status", st);
    if (text) p.set("q", text);
    if (pg > 1) p.set("page", String(pg));
    router.replace(`/dashboard/installments${p.size ? `?${p}` : ""}`, { scroll: false });
  };

  const head = <Head title="Installments" text="Every customer plan, its payments and what's due next." />;
  if (!on) return <>{head}<ProductOff product="installments" /></>;

  return (
    <>
      {head}
      <div className="d-card">
        <div className="d-card-head flex-wrap gap-2">
          <div className="d-pills d-pills-wrap" role="tablist" aria-label="Plan status">
            {FILTERS.map((f) => (
              <button type="button" role="tab" aria-selected={filter === f.key} key={f.key} className={filter === f.key ? "active" : undefined} onClick={() => go({ status: f.key })}>
                {f.label}
                {data && data.counts[f.key] > 0 && <span className="d-pill-n">{data.counts[f.key]}</span>}
              </button>
            ))}
          </div>
          <SearchBox value={q} onChange={(v) => go({ q: v })} placeholder="Search customer, item or plan ID" />
        </div>
        {error ? (
          <Empty icon="fa-plug-circle-exclamation" title="We couldn't load your plans" text={error}><button type="button" className="d-btn" onClick={reload}>Try again</button></Empty>
        ) : !data ? (
          <div className="p-5 text-center"><i className="fa-regular fa-spinner fa-spin id-color"></i></div>
        ) : data.plans.length ? (
          <>
            <div className="d-table-wrap">
              <table className="d-table">
                <thead><tr><th>Customer</th><th>Item</th><th className="num">Total</th><th>Progress</th><th>Next due</th><th>Status</th></tr></thead>
                <tbody>
                  {data.plans.map((p) => (
                    <tr key={p.id} className="click" onClick={() => router.push(`/dashboard/installments/${p.id}`)}>
                      <td>
                        <Link href={`/dashboard/installments/${p.id}`} className="strong text-dark d-block" onClick={(e) => e.stopPropagation()}>{p.customer.name}</Link>
                        <span className="fs-13">{p.customer.phone ? phoneText(p.customer.phone) : p.customer.email}</span>
                      </td>
                      <td>{p.itemName}<div className="fs-13">{p.merchantRef ?? p.id}</div></td>
                      <td className="num strong">{money(p.totalKobo)}</td>
                      <td style={{ minWidth: 150 }}>
                        <div className="d-progress mb-1"><span style={{ width: `${Math.round((p.paidCount / p.tenure) * 100)}%` }}></span></div>
                        <span className="fs-13">{p.paidCount} of {p.tenure} paid</span>
                      </td>
                      <td>{p.status === "CANCELLED" || p.status === "COMPLETED" || p.status === "PAID_OFF" || p.status === "WRITTEN_OFF" ? "-" : dateText(p.nextDueDate)}</td>
                      <td><PlanBadge status={p.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={(n) => go({ page: n })} />
          </>
        ) : q || filter !== "all" ? (
          <Empty icon="fa-magnifying-glass" title="No plans match" text={q ? `Nothing found for "${q}".` : `No ${filter} plans.`}>
            <button type="button" className="d-btn" onClick={() => go({ status: "all", q: "" })}>Show all plans</button>
          </Empty>
        ) : (
          <Empty icon="fa-calendar-check" title="No installment plans yet" text='Plans appear here when customers choose "Pay in installments" on your website.'>
            <Link href="/dashboard/sandbox" className="d-btn primary">Create a test plan</Link>
          </Empty>
        )}
      </div>
    </>
  );
}

// ==================================================================== PLAN DETAIL

const RELEASE_TEXT: Record<PlanDetail["plan"]["releasePolicy"], string> = {
  ON_FIRST_PAYMENT: "after the first payment",
  ON_FULL_PAYMENT: "after the last payment",
  MERCHANT_DECIDES: "when you decide",
};

const SCHEDULE_STATE: Record<InstallmentStatus, string> = {
  PAID: "Paid",
  WAIVED: "Waived",
  UPCOMING: "Upcoming",
  DUE: "Due today",
  FAILED: "Charge failed",
  OVERDUE: "Overdue",
  CANCELLED: "Cancelled",
};

const SIM_BUTTONS: { action: string; label: string; icon: string; hint: string; autopay?: boolean }[] = [
  { action: "jump", label: "Jump to next payment date", icon: "fa-forward", hint: "Moves this plan's dates so the next payment is due today, then runs the day's jobs: charge, retries, reminders." },
  { action: "pay_next", label: "Charge next payment now", icon: "fa-credit-card", hint: "Charges the saved card for the next payment, as if the buyer paid early.", autopay: true },
  { action: "fail_next", label: "Decline next charge", icon: "fa-ban", hint: "The next charge of the saved card fails, so you see the retry and the email the buyer gets.", autopay: true },
  { action: "mark_overdue", label: "Make next payment overdue", icon: "fa-clock", hint: "Moves the dates so the next payment was due yesterday, then runs the overdue job." },
];

/** Sandbox only: move a test plan through time to see charges, failures, reminders and overdue. */
function PlanSimulator({ planId, autopay, onDone }: { planId: string; autopay: boolean; onDone: () => void }) {
  const { toast } = useDashboard();
  const [busy, setBusy] = useState<string | null>(null);
  const go = async (action: string) => {
    setBusy(action);
    try {
      const r = await api<{ message: string }>("/v1/merchant/sandbox/simulate", { body: { planId, action } });
      toast(r.message);
      onDone();
    } catch (e) {
      void showError((e as ApiError).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="d-card mb-3 d-sim">
      <div className="d-card-head">
        <h4><i className="fa-regular fa-flask me-2"></i>Sandbox: move this plan through time</h4>
        <Link href="/dashboard/sandbox" className="d-link fs-13">Event log</Link>
      </div>
      <div className="d-card-body">
        <div className="d-sim-grid">
          {SIM_BUTTONS.filter((b) => autopay || !b.autopay).map((b) => (
            <button key={b.action} type="button" className="d-btn" title={b.hint} disabled={busy !== null} onClick={() => void go(b.action)}>
              <i className={`fa-regular ${busy === b.action ? "fa-spinner fa-spin" : b.icon}`}></i> {b.label}
            </button>
          ))}
        </div>
        <p className="fs-13 mb-0 mt-2">Test plans only. Emails go to the test inbox (your API terminal) and show in the event log.</p>
      </div>
    </div>
  );
}

export function PlanDetailView({ id }: { id: string }) {
  const { me, money, toast, refreshBadges } = useDashboard();
  const role = me.user.role;
  const canWrite = ["OWNER", "ADMIN", "SUPPORT"].includes(role);
  const canCancel = ["OWNER", "ADMIN", "FINANCE"].includes(role);
  const canRecord = canCancel;
  const { data, error, reload } = useLoad<PlanDetail>(`/v1/merchant/plans/${encodeURIComponent(id)}`);
  const [busy, setBusy] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [writeOffOpen, setWriteOffOpen] = useState(false);
  const [offlineOpen, setOfflineOpen] = useState(false);
  const [undoing, setUndoing] = useState<Payment | null>(null);
  const [notes, setNotes] = useState<string | null>(null);

  const crumb = (
    <div className="d-crumb"><Link href="/dashboard/installments"><i className="fa-regular fa-arrow-left me-1"></i> Installments</Link></div>
  );
  if (error) {
    return (
      <>
        {crumb}
        <div className="d-card">
          <Empty icon="fa-circle-question" title="Plan not found" text={error.includes("not found") ? "It may belong to the other mode, or to another business." : error} />
        </div>
      </>
    );
  }
  if (!data) return <>{crumb}<Loading /></>;

  const { plan, customer, card, installments, payments } = data;
  const open = plan.status === "ACTIVE" || plan.status === "OVERDUE" || plan.status === "DEFAULTED";
  const nextUnpaid = installments.find((i) => ["UPCOMING", "DUE", "FAILED", "OVERDUE"].includes(i.status));
  const paidCount = installments.filter((i) => i.status === "PAID" || i.status === "WAIVED").length;
  const noteText = notes ?? plan.notes;

  const run = async (key: string, path: string, done: string, body: object = {}) => {
    setBusy(key);
    try {
      await api(`/v1/merchant/plans/${plan.id}/${path}`, { body });
      toast(done);
      reload();
      refreshBadges();
    } catch (e) {
      void showError((e as ApiError).message);
    } finally {
      setBusy(null);
    }
  };

  const stopCharges = async () => {
    const ok = await confirmAction("Stop automatic charges?", `${customer.name}'s card won't be charged again for this plan. They can still pay from their link, and you can record payments made to you.`, "Stop charges");
    if (ok) await run("stop", "charges/stop", "Automatic charges stopped");
  };

  const sendToCollections = async () => {
    const ok = await confirmAction("Send to your collections partner?", `We email your collections partner ${customer.name}'s details and what is still owed (${money(plan.remainingKobo)}). Automatic charges stop.`, "Send");
    if (ok) await run("collections", "collections", "Sent to your collections partner");
  };

  const release = async () => {
    const ok = await confirmAction("Mark the item as released?", `Record that ${customer.name} has received ${plan.itemName}. This can't be undone from the dashboard.`, "Mark as released");
    if (ok) await run("release", "release", "Item marked as released");
  };

  const saveNotes = async () => {
    setBusy("notes");
    try {
      const r = await api<{ notes: string }>(`/v1/merchant/plans/${plan.id}/notes`, { body: { notes: noteText } });
      setNotes(r.notes);
      toast("Notes saved");
    } catch (e) {
      void showError((e as ApiError).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {crumb}
      <div className="d-head">
        <div>
          <h2>{plan.itemName}</h2>
          <p>Plan {plan.id} · started {dateText(plan.createdAt)}{plan.merchantRef ? ` · your reference ${plan.merchantRef}` : ""}</p>
        </div>
        <div className="d-flex gap-2 align-items-center flex-wrap">
          <PlanBadge status={plan.status} />
          {open && canWrite && nextUnpaid && (
            <button type="button" className="d-btn" disabled={busy !== null} onClick={() => run("remind", "remind", `Reminder emailed to ${customer.email}`)}>
              <i className={`fa-regular ${busy === "remind" ? "fa-spinner fa-spin" : "fa-paper-plane"}`}></i> Send reminder
            </button>
          )}
          {plan.status !== "CANCELLED" && plan.releaseStatus === "NOT_RELEASED" && canWrite && (
            <button type="button" className="d-btn" disabled={busy !== null} onClick={release}>
              <i className={`fa-regular ${busy === "release" ? "fa-spinner fa-spin" : "fa-box-open"}`}></i> Mark item released
            </button>
          )}
          {open && canRecord && nextUnpaid && (
            <button type="button" className="d-btn" disabled={busy !== null} onClick={() => setOfflineOpen(true)}>
              <i className="fa-regular fa-hand-holding-dollar"></i> Record offline payment
            </button>
          )}
          {open && canCancel && !plan.chargesStopped && plan.autopay && (
            <button type="button" className="d-btn" disabled={busy !== null} onClick={() => void stopCharges()}>
              <i className={`fa-regular ${busy === "stop" ? "fa-spinner fa-spin" : "fa-circle-pause"}`}></i> Stop charges
            </button>
          )}
          {open && canCancel && plan.chargesStopped && !plan.collectionsAt && (
            <button type="button" className="d-btn" disabled={busy !== null} onClick={() => void run("resume", "charges/resume", "Automatic charges are back on")}>
              <i className={`fa-regular ${busy === "resume" ? "fa-spinner fa-spin" : "fa-circle-play"}`}></i> Resume charges
            </button>
          )}
          {plan.status === "DEFAULTED" && canCancel && !plan.collectionsAt && (
            <button
              type="button"
              className="d-btn"
              disabled={busy !== null}
              title={plan.collectionsPartner ? undefined : "Add your collections partner's email in Settings → Installments first"}
              onClick={() => (plan.collectionsPartner ? void sendToCollections() : void showError("Add your collections partner's email in Settings → Installments first.", "No collections partner"))}
            >
              <i className={`fa-regular ${busy === "collections" ? "fa-spinner fa-spin" : "fa-handshake"}`}></i> Send to collections
            </button>
          )}
          {plan.status === "DEFAULTED" && canCancel && (
            <button type="button" className="d-btn danger" disabled={busy !== null} onClick={() => setWriteOffOpen(true)}>Write off</button>
          )}
          {open && canCancel && (
            <button type="button" className="d-btn danger" disabled={busy !== null} onClick={() => setCancelOpen(true)}>Cancel plan</button>
          )}
        </div>
      </div>

      {(plan.chargesStopped || plan.collectionsAt || plan.writtenOffAt || plan.status === "DEFAULTED") && (
        <div className={`d-note ${plan.writtenOffAt ? "" : "warn"} mb-3`}>
          <i className="fa-regular fa-circle-info"></i>
          <span>
            {plan.writtenOffAt
              ? `Written off ${dateText(plan.writtenOffAt)}: ${money(plan.writtenOffKobo ?? "0")} was not paid. The plan is closed.`
              : plan.collectionsAt
                ? `Sent to your collections partner ${dateText(plan.collectionsAt)}. Automatic charges are stopped; payments the buyer still makes are recorded here.`
                : plan.chargesStopped
                  ? "Automatic charges are stopped. The buyer can still pay from their link, and you can record payments made to you."
                  : `This plan defaulted. ${DEFAULT_TEXT[plan.defaultAction]}`}
          </span>
        </div>
      )}

      <div className="row g-3">
        <div className="col-lg-4">
          <div className="d-card d-card-body mb-3">
            <h4 className="mb-3">Customer</h4>
            <div className="d-flex align-items-center gap-3 mb-3">
              <span className="d-avatar">{initials(customer.name)}</span>
              <div>
                <b className="text-dark d-block">{customer.name}</b>
                <span className="fs-13">{customer.verified ? "Email confirmed by code" : "Email not confirmed"}</span>
              </div>
            </div>
            <div className="d-kv">
              <div><small>Phone</small><b>{phoneText(customer.phone)}</b></div>
              <div><small>Email</small><b>{customer.email}</b></div>
            </div>
            <Link className="d-link fs-14 d-inline-block mt-3" href={`/dashboard/customers/${customer.id}`}>View customer <i className="fa-regular fa-arrow-right"></i></Link>
          </div>

          <div className="d-card d-card-body mb-3">
            <h4 className="mb-3">Summary</h4>
            <div className="d-kv d-kv-2">
              <div><small>Item price</small><b>{money(plan.priceKobo)}</b></div>
              <div><small>Your markup</small><b>{money(plan.markupKobo)}</b></div>
              <div><small>Plan total</small><b>{money(plan.totalKobo)}</b></div>
              <div><small>Paid so far</small><b>{money(plan.amountPaidKobo)}</b></div>
              <div><small>Still to pay</small><b>{money(plan.remainingKobo)}</b></div>
              <div><small>Next payment</small><b>{open ? dateText(plan.nextDueDate) : "-"}</b></div>
              <div><small>Automatic payments</small><b>{plan.autopay && card ? `${card.brand ? card.brand[0].toUpperCase() + card.brand.slice(1) : "Card"} •••• ${card.last4}` : "Off"}</b></div>
              <div><small>Item</small><b>{plan.releaseStatus === "RELEASED" ? "Released" : `Not released (${RELEASE_TEXT[plan.releasePolicy]})`}</b></div>
            </div>
            {plan.feePaidBy === "CUSTOMER" && <p className="fs-13 mt-3 mb-0">The customer also pays a convenience fee: {money(plan.customerTotalKobo)} in total.</p>}
          </div>

          <div className="d-card d-card-body">
            <h4 className="mb-1">Notes</h4>
            <p className="fs-13 mb-2">Only your team sees these.</p>
            <textarea className="d-input" maxLength={2000} rows={4} value={noteText} disabled={!canWrite} placeholder="e.g. Collect at the Ikeja branch" onChange={(e) => setNotes(e.target.value)} aria-label="Notes" />
            {canWrite && (
              <button type="button" className="d-btn sm mt-2" disabled={busy !== null || noteText === plan.notes} onClick={saveNotes}>
                {busy === "notes" ? "Saving..." : "Save notes"}
              </button>
            )}
          </div>
        </div>

        <div className="col-lg-8">
          <div className="d-card mb-3">
            <div className="d-card-head"><h4>Payment schedule</h4><span className="fs-13">{paidCount} of {plan.tenure} paid</span></div>
            <div className="d-card-body">
              <ul className="d-timeline">
                {installments.map((i) => {
                  const state = i.status === "PAID" || i.status === "WAIVED" ? "paid" : i === nextUnpaid && open ? "next" : i.status === "CANCELLED" ? "cancelled" : "upcoming";
                  return (
                    <li key={i.id} className={state}>
                      <span className="d-tl-dot">{state === "paid" && <i className="fa-regular fa-check"></i>}</span>
                      <div className="d-tl-text">
                        <b>Payment {i.sequence} of {plan.tenure}</b>
                        <span>
                          {i.paidAt
                            ? `${SCHEDULE_STATE[i.status]} ${dateText(i.paidAt)}`
                            : `${i === nextUnpaid && open && i.status === "UPCOMING" ? "Next payment" : SCHEDULE_STATE[i.status]} · due ${dateText(i.dueDate)}`}
                          {big(i.lateFeeKobo) > BigInt(0) && ` · late fee ${money(i.lateFeeKobo)}`}
                          {open && (i.status === "FAILED" || i.status === "OVERDUE") && (i.nextAttemptAt ? ` · card tried again ${dateText(i.nextAttemptAt)}` : plan.autopay && i.attempts > 0 ? " · no more automatic tries" : "")}
                        </span>
                      </div>
                      <span className="d-tl-amt">{money(i.amountKobo)}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>

          {plan.mode === "TEST" && open && canWrite && <PlanSimulator planId={plan.id} autopay={plan.autopay} onDone={() => { reload(); refreshBadges(); }} />}

          <div className="d-card mb-3">
            <div className="d-card-head"><h4>Payments</h4><span className="fs-13">Fees are taken by the split before the money reaches you.</span></div>
            {payments.length ? (
              <div className="d-table-wrap">
                <table className="d-table">
                  <thead><tr><th>Date</th><th>Payment</th><th className="num">Amount</th><th className="num">Fees</th><th className="num">You receive</th><th>Status</th></tr></thead>
                  <tbody>
                    {payments.map((p) => (
                      <tr key={p.id}>
                        <td className="text-nowrap">{dateText(p.paidAt ?? p.createdAt)}</td>
                        <td>
                          <span className="text-nowrap">{paymentLabel(p, plan.tenure)}</span>
                          {p.offline ? (
                            <div className="fs-13">
                              Offline · {offlineLabel(p.offline.method)}{p.offline.reference ? ` · ${p.offline.reference}` : ""}
                              {p.offline.note && <div>{p.offline.note}</div>}
                            </div>
                          ) : (
                            <div className="fs-13"><code>{p.reference}</code></div>
                          )}
                          {p.failureReason && <div className="fs-13">{p.failureReason}</div>}
                        </td>
                        <td className="num strong">{money(p.amountKobo)}</td>
                        {p.offline ? (
                          <>
                            <td className="num">{p.offline.voided ? "-" : <>{money(p.pvFeeKobo)}<div className="fs-13">owed to PennyVault</div></>}</td>
                            <td className="num">{p.offline.voided ? "-" : <>{money(p.amountKobo)}<div className="fs-13">paid to you directly</div></>}</td>
                          </>
                        ) : (
                          <>
                            <td className="num">{p.status === "FAILED" ? "-" : money(fees(p))}</td>
                            <td className="num">{p.status === "FAILED" ? "-" : money(p.merchantNetKobo)}{big(p.refundedKobo) > BigInt(0) && <div className="fs-13">−{money(p.refundedKobo)} refunded</div>}</td>
                          </>
                        )}
                        <td>
                          <PaymentBadge p={p} />
                          {p.offline?.canVoid && open && canRecord && (
                            <div className="mt-1"><button type="button" className="d-link d-link-btn fs-13" onClick={() => setUndoing(p)}>Undo</button></div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty compact icon="fa-receipt" title="No payments yet" text="Payments on this plan will be listed here." />
            )}
          </div>

          <div className="d-card">
            <div className="d-card-head"><h4>Activity</h4></div>
            <ActivityList events={data.activity} empty="Reminders, payments and changes to this plan will show up here." />
          </div>
        </div>
      </div>

      {offlineOpen && (
        <OfflinePaymentModal
          detail={data}
          onClose={() => setOfflineOpen(false)}
          onDone={() => {
            setOfflineOpen(false);
            reload();
            refreshBadges();
          }}
        />
      )}
      {undoing && (
        <UndoOfflineModal
          planId={plan.id}
          payment={undoing}
          label={paymentLabel(undoing, plan.tenure)}
          onClose={() => setUndoing(null)}
          onDone={() => {
            setUndoing(null);
            reload();
            refreshBadges();
          }}
        />
      )}
      {writeOffOpen && (
        <WriteOffModal
          planId={plan.id}
          remaining={money(plan.remainingKobo)}
          onClose={() => setWriteOffOpen(false)}
          onDone={() => {
            setWriteOffOpen(false);
            reload();
            refreshBadges();
          }}
        />
      )}
      {cancelOpen && (
        <CancelPlanModal
          open
          onClose={() => setCancelOpen(false)}
          detail={data}
          onDone={() => {
            setCancelOpen(false);
            reload();
            refreshBadges();
          }}
        />
      )}
    </>
  );
}

const DEFAULT_TEXT: Record<DefaultAction, string> = {
  KEEP_CHARGING: "Your settings keep trying the card. You can stop charges, send it to collections or write it off.",
  STOP_CHARGING: "Your settings stopped automatic charges.",
  COLLECTIONS: "Your settings send it to your collections partner.",
  WRITE_OFF: "Your settings write it off.",
};

function WriteOffModal({ planId, remaining, onClose, onDone }: { planId: string; remaining: string; onClose: () => void; onDone: () => void }) {
  const { toast } = useDashboard();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await api(`/v1/merchant/plans/${planId}/write-off`, { body: { reason: reason.trim() } });
      toast("Plan written off");
      onDone();
    } catch (e) {
      void showError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title="Write off this plan"
      onClose={onClose}
      footer={<button type="button" className="d-btn danger" disabled={busy || reason.trim().length < 3} onClick={() => void submit()}>{busy ? "Writing off..." : `Write off ${remaining}`}</button>}
    >
      <p className="fs-14">The plan closes and {remaining} still unpaid is recorded as a loss. Automatic charges stop and the buyer gets no more reminders. Payments already made stay yours. This can&apos;t be undone.</p>
      <div className="d-field mb-0">
        <label htmlFor="wo-reason">Reason (only your team sees it)</label>
        <textarea id="wo-reason" className="d-input" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
    </Modal>
  );
}

/** "2026-12-15" in Lagos (the business day the API uses) */
const lagosToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());

/** The customer paid the store directly (cash, transfer, POS): mark one installment paid. */
function OfflinePaymentModal({ detail, onClose, onDone }: { detail: PlanDetail; onClose: () => void; onDone: () => void }) {
  const { money, toast } = useDashboard();
  const unpaid = detail.installments.filter((i) => ["UPCOMING", "DUE", "FAILED", "OVERDUE"].includes(i.status));
  const [sequence, setSequence] = useState(unpaid[0]?.sequence ?? 0);
  const [method, setMethod] = useState<OfflineMethod>("cash");
  const [paidOn, setPaidOn] = useState(lagosToday());
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const inst = unpaid.find((i) => i.sequence === sequence);
  const amount = inst ? (big(inst.chargeKobo) + big(inst.lateFeeKobo)).toString() : "0";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paidOn) {
      void showFieldErrors([{ field: "off-date", label: "Date", message: "Enter the date the customer paid" }]);
      return;
    }
    setBusy(true);
    try {
      await api(`/v1/merchant/plans/${detail.plan.id}/payments/offline`, { body: { sequence, method, paidOn, reference: reference.trim() || undefined, note: note.trim() || undefined } });
      toast(`Payment ${sequence} recorded. ${detail.customer.name} gets a receipt.`);
      onDone();
    } catch (err) {
      void showError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title="Record an offline payment"
      width={560}
      onClose={() => !busy && onClose()}
      footer={
        <>
          <button type="button" className="d-btn" onClick={onClose} disabled={busy}>Close</button>
          <button type="submit" form="offline-form" className="d-btn primary" disabled={busy || !inst}>{busy ? "Recording..." : `Record ${money(amount)}`}</button>
        </>
      }
    >
      <form id="offline-form" noValidate onSubmit={submit}>
        <p className="fs-14">
          Use this when {detail.customer.name} paid you directly, for example cash at your shop or a transfer to your account. The payment is marked paid and they get a receipt.
          The money never went through PennyVault, so it can&apos;t be refunded to a card from here, and PennyVault&apos;s fee on it is billed to you.
        </p>
        <div className="row g-3">
          <div className="col-sm-6">
            <div className="d-field mb-0">
              <label htmlFor="off-seq">Payment</label>
              <select id="off-seq" className="d-input" value={sequence} onChange={(e) => setSequence(Number(e.target.value))}>
                {unpaid.map((i) => (
                  <option key={i.sequence} value={i.sequence}>Payment {i.sequence} of {detail.plan.tenure} · due {dateText(i.dueDate)}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="col-sm-6">
            <div className="d-field mb-0">
              <label htmlFor="off-amount">Amount</label>
              <input id="off-amount" className="d-input" value={money(amount)} readOnly />
            </div>
          </div>
          <div className="col-sm-6">
            <div className="d-field mb-0">
              <label htmlFor="off-method">How they paid</label>
              <select id="off-method" className="d-input" value={method} onChange={(e) => setMethod(e.target.value as OfflineMethod)}>
                {OFFLINE_METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </div>
          </div>
          <div className="col-sm-6">
            <div className="d-field mb-0" data-field="off-date">
              <label htmlFor="off-date">Date paid</label>
              <input id="off-date" type="date" className="d-input" value={paidOn} max={lagosToday()} min={detail.plan.createdAt.slice(0, 10)} onChange={(e) => setPaidOn(e.target.value)} />
            </div>
          </div>
          <div className="col-12">
            <div className="d-field mb-0">
              <label htmlFor="off-ref">Your receipt or transfer reference <span className="fw-normal fs-13">(optional)</span></label>
              <input id="off-ref" className="d-input" maxLength={100} value={reference} onChange={(e) => setReference(e.target.value)} />
            </div>
          </div>
          <div className="col-12">
            <div className="d-field mb-0">
              <label htmlFor="off-note">Note for your team <span className="fw-normal fs-13">(optional)</span></label>
              <input id="off-note" className="d-input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Paid at the Ikeja branch" />
            </div>
          </div>
        </div>
      </form>
    </Modal>
  );
}

/** A payment recorded by mistake: undo it, so the installment is unpaid again. */
function UndoOfflineModal({ planId, payment, label, onClose, onDone }: { planId: string; payment: Payment; label: string; onClose: () => void; onDone: () => void }) {
  const { money, toast } = useDashboard();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await api(`/v1/merchant/plans/${planId}/payments/${payment.id}/void`, { body: { reason: reason.trim() } });
      toast(`${label} is unpaid again`);
      onDone();
    } catch (err) {
      void showError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title="Undo this offline payment"
      onClose={() => !busy && onClose()}
      footer={
        <>
          <button type="button" className="d-btn" onClick={onClose} disabled={busy}>Keep it</button>
          <button type="button" className="d-btn primary danger-fill" disabled={busy || reason.trim().length < 3} onClick={() => void submit()}>{busy ? "Undoing..." : "Undo payment"}</button>
        </>
      }
    >
      <p className="fs-14">{label} ({money(payment.amountKobo)}) goes back to unpaid. If its due date has passed, it counts as overdue again and reminders restart.</p>
      <div className="d-field mb-0">
        <label htmlFor="undo-reason">Why</label>
        <textarea id="undo-reason" className="d-input" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Recorded on the wrong plan" />
      </div>
    </Modal>
  );
}

function CancelPlanModal({ open, onClose, detail, onDone }: { open: boolean; onClose: () => void; detail: PlanDetail; onDone: () => void }) {
  const { me, money, toast } = useDashboard();
  const currency = me.merchant.currency;
  const [refund, setRefund] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState<{ refund?: boolean; reason?: boolean }>({});
  const max = big(detail.refundableKobo);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const refundKobo = refund.trim() ? toMinor(refund) : "0";
    const issues: FieldIssue[] = [];
    if (refundKobo === null || BigInt(refundKobo) > max) issues.push({ field: "cancel-refund", label: "Refund", message: refundKobo === null ? "Enter the refund as an amount, e.g. 50,000" : `You can refund at most ${money(detail.refundableKobo)}` });
    if (reason.trim().length < 3) issues.push({ field: "cancel-reason", label: "Reason", message: "Tell the customer why you're cancelling" });
    setInvalid({ refund: issues.some((i) => i.field === "cancel-refund"), reason: issues.some((i) => i.field === "cancel-reason") });
    if (issues.length) {
      void showFieldErrors(issues);
      return;
    }
    setBusy(true);
    try {
      await api(`/v1/merchant/plans/${detail.plan.id}/cancel`, { body: { refundKobo, reason: reason.trim() } });
      toast(refundKobo !== "0" ? `Plan cancelled and ${money(refundKobo!)} refunded` : "Plan cancelled");
      onDone();
    } catch (err) {
      const e = err as ApiError;
      void showError(e.message, e.code === "refund_failed" ? "The refund didn't go through" : undefined);
      if (e.code === "refund_failed") onDone(); // part of it may have gone through: show the latest
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Cancel this plan"
      width={560}
      onClose={() => !busy && onClose()}
      footer={
        <>
          <button type="button" className="d-btn" onClick={onClose} disabled={busy}>Keep the plan</button>
          <button type="submit" form="cancel-form" className="d-btn primary danger-fill" disabled={busy}>{busy ? "Cancelling..." : "Cancel plan"}</button>
        </>
      }
    >
      <form id="cancel-form" noValidate onSubmit={submit}>
        <div className="d-note warn mb-3">
          <i className="fa-regular fa-triangle-exclamation"></i>
          <span>
            {detail.customer.name} won&apos;t be charged again and the remaining {money(detail.plan.remainingKobo)} is cancelled. We email them to say so. This can&apos;t be undone.
          </span>
        </div>
        <div className="d-field" data-field="cancel-refund">
          <label htmlFor="cancel-refund">Refund to their card <span className="fw-normal fs-13">(optional)</span></label>
          <div className={`pv-affix${invalid.refund ? " is-invalid" : ""}`}>
            <span>{currencySymbol(currency)}</span>
            <input id="cancel-refund" inputMode="decimal" placeholder="0" value={refund} onChange={(e) => setRefund(groupDigits(e.target.value))} disabled={max === BigInt(0)} />
          </div>
          <div className="d-hint">
            {max > BigInt(0) ? (
              <>
                Up to {money(detail.refundableKobo)} of what they paid.{" "}
                <button type="button" className="d-link d-link-btn fs-13" onClick={() => setRefund(groupDigits(fromMinor(detail.refundableKobo)))}>Refund everything</button>
                {" · "}The refund comes from your Paystack balance and PennyVault&apos;s fee isn&apos;t returned.
              </>
            ) : (
              "Nothing left to refund on this plan."
            )}
          </div>
        </div>
        <div className="d-field mb-0" data-field="cancel-reason">
          <label htmlFor="cancel-reason">Reason</label>
          <textarea id="cancel-reason" className={`d-input${invalid.reason ? " is-invalid" : ""}`} rows={3} maxLength={300} placeholder="e.g. The item is out of stock" value={reason} onChange={(e) => setReason(e.target.value)} />
          <div className="d-hint">The customer sees this in the cancellation email.</div>
        </div>
      </form>
    </Modal>
  );
}

// ==================================================================== CUSTOMERS

interface CustomerRow {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  plans: number;
  paidKobo: Minor;
  outstandingKobo: Minor;
  lastPlanAt: string;
}

export function CustomersView() {
  const { me, money } = useDashboard();
  const router = useRouter();
  const params = useSearchParams();
  const on = me.merchant.enabledProducts.includes("installments");
  const q = params.get("q") ?? "";
  const page = Math.max(1, Number(params.get("page")) || 1);
  const qs = new URLSearchParams({ page: String(page), ...(q ? { q } : {}) }).toString();
  const { data, error, reload } = useLoad<{ customers: CustomerRow[]; page: number; pageSize: number; total: number }>(on ? `/v1/merchant/customers?${qs}` : null);
  const go = (next: { q?: string; page?: number }) => {
    const p = new URLSearchParams();
    const text = next.q ?? q;
    if (text) p.set("q", text);
    if ((next.page ?? 1) > 1) p.set("page", String(next.page));
    router.replace(`/dashboard/customers${p.size ? `?${p}` : ""}`, { scroll: false });
  };

  const head = <Head title="Customers" text="People who have checked out with PennyVault. Each confirmed their email with a one-time code." />;
  if (!on) return <>{head}<ProductOff product="installments" /></>;
  return (
    <>
      {head}
      <div className="d-card">
        <div className="d-card-head flex-wrap gap-2">
          <span className="fs-13">{data ? `${data.total} customer${data.total === 1 ? "" : "s"}` : ""}</span>
          <SearchBox value={q} onChange={(v) => go({ q: v })} placeholder="Search name, email or phone" />
        </div>
        {error ? (
          <Empty icon="fa-plug-circle-exclamation" title="We couldn't load your customers" text={error}><button type="button" className="d-btn" onClick={reload}>Try again</button></Empty>
        ) : !data ? (
          <div className="p-5 text-center"><i className="fa-regular fa-spinner fa-spin id-color"></i></div>
        ) : data.customers.length ? (
          <>
            <div className="d-table-wrap">
              <table className="d-table">
                <thead><tr><th>Customer</th><th>Phone</th><th>Email</th><th className="num">Plans</th><th className="num">Total paid</th><th className="num">Outstanding</th></tr></thead>
                <tbody>
                  {data.customers.map((c) => (
                    <tr key={c.id} className="click" onClick={() => router.push(`/dashboard/customers/${c.id}`)}>
                      <td className="strong">
                        <span className="d-avatar me-2" style={{ width: 32, height: 32, fontSize: 12 }}>{initials(c.name)}</span>
                        <Link href={`/dashboard/customers/${c.id}`} className="text-dark" onClick={(e) => e.stopPropagation()}>{c.name}</Link>
                      </td>
                      <td>{phoneText(c.phone)}</td>
                      <td>{c.email}</td>
                      <td className="num">{c.plans}</td>
                      <td className="num strong">{money(c.paidKobo)}</td>
                      <td className="num">{money(c.outstandingKobo)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={(n) => go({ page: n })} />
          </>
        ) : q ? (
          <Empty icon="fa-magnifying-glass" title="No customers match" text={`Nothing found for "${q}".`}><button type="button" className="d-btn" onClick={() => go({ q: "" })}>Show everyone</button></Empty>
        ) : (
          <Empty icon="fa-users" title="No customers yet" text="Customers are added automatically when they start a payment plan." />
        )}
      </div>
    </>
  );
}

interface CustomerDetail {
  customer: { id: string; name: string; email: string; phone: string | null; verified: boolean; since: string };
  plans: PlanRow[];
  payments: (Payment & { planId: string | null; itemName: string | null })[];
}

export function CustomerDetailView({ id }: { id: string }) {
  const { money } = useDashboard();
  const router = useRouter();
  const { data, error } = useLoad<CustomerDetail>(`/v1/merchant/customers/${encodeURIComponent(id)}`);
  const crumb = <div className="d-crumb"><Link href="/dashboard/customers"><i className="fa-regular fa-arrow-left me-1"></i> Customers</Link></div>;
  if (error) return <>{crumb}<div className="d-card"><Empty icon="fa-user" title="Customer not found" text={error.includes("not found") ? "They may only have plans in the other mode." : error} /></div></>;
  if (!data) return <>{crumb}<Loading /></>;
  const { customer, plans, payments } = data;
  const paid = plans.reduce((n, p) => n + big(p.amountPaidKobo), BigInt(0));
  return (
    <>
      {crumb}
      <div className="d-head">
        <div className="d-flex align-items-center gap-3">
          <span className="d-avatar" style={{ width: 56, height: 56, fontSize: 18 }}>{initials(customer.name)}</span>
          <div>
            <h2>{customer.name}</h2>
            <p>{[customer.phone && phoneText(customer.phone), customer.email].filter(Boolean).join(" · ")}</p>
          </div>
        </div>
      </div>
      <div className="row g-3 mb-3">
        <div className="col-sm-4"><Stat label="Plans" icon="fa-calendar-check" value={String(plans.length)} sub="with your business" /></div>
        <div className="col-sm-4"><Stat label="Paid so far" icon="fa-sack-dollar" value={money(paid.toString())} sub="across all plans" /></div>
        <div className="col-sm-4"><Stat label="Email" icon="fa-envelope-circle-check" value={customer.verified ? "Confirmed" : "Not confirmed"} sub={`first checkout ${dateText(customer.since)}`} /></div>
      </div>
      <div className="d-card mb-3">
        <div className="d-card-head"><h4>Plans</h4></div>
        <div className="d-table-wrap">
          <table className="d-table">
            <thead><tr><th>Item</th><th className="num">Total</th><th>Paid</th><th>Next due</th><th>Status</th></tr></thead>
            <tbody>
              {plans.map((p) => (
                <tr key={p.id} className="click" onClick={() => router.push(`/dashboard/installments/${p.id}`)}>
                  <td className="strong">{p.itemName}<div className="fs-13 fw-normal">{p.id}</div></td>
                  <td className="num">{money(p.totalKobo)}</td>
                  <td>{p.paidCount} of {p.tenure}</td>
                  <td>{p.status === "ACTIVE" || p.status === "OVERDUE" || p.status === "DEFAULTED" ? dateText(p.nextDueDate) : "-"}</td>
                  <td><PlanBadge status={p.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="d-card">
        <div className="d-card-head"><h4>Payments</h4></div>
        {payments.length ? (
          <div className="d-table-wrap">
            <table className="d-table">
              <thead><tr><th>Date</th><th>Item</th><th>Payment</th><th>Reference</th><th className="num">Amount</th><th>Status</th></tr></thead>
              <tbody>
                {payments.map((p) => (
                  <tr key={p.id}>
                    <td className="text-nowrap">{dateText(p.paidAt ?? p.createdAt)}</td>
                    <td>{p.itemName ?? "-"}</td>
                    <td>{paymentLabel(p)}</td>
                    <td><code>{p.reference}</code></td>
                    <td className="num strong">{money(p.amountKobo)}</td>
                    <td><PaymentBadge p={p} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty compact icon="fa-receipt" title="No payments yet" text="Their payments will be listed here." />
        )}
      </div>
    </>
  );
}

// ==================================================================== PAYOUTS

type PaymentFilter = "paid" | "refunded" | "failed" | "all";

interface PaymentList {
  payments: (Payment & { customer: string; customerEmail: string; planId: string | null; itemName: string | null; tenure: number | null })[];
  page: number;
  pageSize: number;
  total: number;
  totals: { amountKobo: Minor; paystackFeeKobo: Minor; pvFeeKobo: Minor; merchantNetKobo: Minor; refundedKobo: Minor };
}

export function PayoutsView() {
  const { me, money } = useDashboard();
  const router = useRouter();
  const params = useSearchParams();
  const { merchant } = me;
  const bank = merchant.bank;
  const filter = (["paid", "refunded", "failed", "all"].includes(params.get("status") ?? "") ? params.get("status") : "paid") as PaymentFilter;
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  const page = Math.max(1, Number(params.get("page")) || 1);
  const query = new URLSearchParams({ status: filter, ...(from ? { from } : {}), ...(to ? { to } : {}) });
  const { data, error, reload } = useLoad<PaymentList>(`/v1/merchant/transactions?${query}&page=${page}`);
  const go = (next: { status?: PaymentFilter; from?: string; to?: string; page?: number }) => {
    const p = new URLSearchParams();
    const st = next.status ?? filter;
    const f = next.from ?? from;
    const t = next.to ?? to;
    if (st !== "paid") p.set("status", st);
    if (f) p.set("from", f);
    if (t) p.set("to", t);
    if ((next.page ?? 1) > 1) p.set("page", String(next.page));
    router.replace(`/dashboard/payouts${p.size ? `?${p}` : ""}`, { scroll: false });
  };
  const csvHref = `/api/v1/merchant/transactions?${query}&format=csv`;

  return (
    <>
      <Head title="Payouts" text="Your share of each payment is settled to your bank through your Paystack subaccount.">
        <a className="d-btn" href={csvHref} download><i className="fa-regular fa-download"></i> Export CSV</a>
      </Head>
      <div className="row g-3 mb-3">
        <div className="col-lg-4">
          <div className="d-card d-card-body d-hero-card h-100">
            <div className="fs-14">Settlement account</div>
            <h3 className="mt-1 mb-1">{bank?.bankName ?? "No bank added"}</h3>
            <div className="fs-14 mb-3">{bank ? `•••• ${bank.accountNumberLast4} · ${bank.accountName ?? merchant.businessName}` : merchant.onboarding.needsBank ? "Add your bank to receive payouts" : "Not needed for Harjota on its own"}</div>
            <div className="d-flex justify-content-between fs-14"><span>Paystack subaccount</span><b className="text-white">{merchant.onboarding.bankDone ? "Created (test)" : "Pending"}</b></div>
            <div className="d-flex justify-content-between fs-14 mt-1"><span>Settlement</span><b className="text-white">Automatic, by Paystack</b></div>
          </div>
        </div>
        <div className="col-lg-8">
          <div className="row g-3 h-100">
            <div className="col-sm-4"><Stat label="Collected" icon="fa-arrow-down" value={data ? money(data.totals.amountKobo) : "-"} sub={filter === "failed" ? "failed payments bring in nothing" : "paid by customers"} /></div>
            <div className="col-sm-4"><Stat label="Fees" icon="fa-percent" value={data ? money((big(data.totals.paystackFeeKobo) + big(data.totals.pvFeeKobo)).toString()) : "-"} sub={data ? `Paystack ${money(data.totals.paystackFeeKobo)} · PennyVault ${money(data.totals.pvFeeKobo)}` : "Paystack + PennyVault"} /></div>
            <div className="col-sm-4"><Stat label="You receive" icon="fa-building-columns" value={data ? money(data.totals.merchantNetKobo) : "-"} sub={data && big(data.totals.refundedKobo) > BigInt(0) ? `before ${money(data.totals.refundedKobo)} refunded` : "settled to your bank"} /></div>
          </div>
        </div>
      </div>
      <div className="d-card">
        <div className="d-card-head flex-wrap gap-2">
          <div className="d-pills" role="tablist" aria-label="Payment status">
            {(["paid", "refunded", "failed", "all"] as PaymentFilter[]).map((f) => (
              <button type="button" role="tab" aria-selected={filter === f} key={f} className={filter === f ? "active" : undefined} onClick={() => go({ status: f })}>
                {f[0].toUpperCase() + f.slice(1)}
              </button>
            ))}
          </div>
          <div className="d-flex gap-2 align-items-center fs-13">
            <label htmlFor="po-from">From</label>
            <input id="po-from" type="date" className="d-input d-date" value={from} max={to || undefined} onChange={(e) => go({ from: e.target.value })} />
            <label htmlFor="po-to">to</label>
            <input id="po-to" type="date" className="d-input d-date" value={to} min={from || undefined} onChange={(e) => go({ to: e.target.value })} />
            {(from || to) && <button type="button" className="d-link d-link-btn fs-13" onClick={() => go({ from: "", to: "" })}>Clear</button>}
          </div>
        </div>
        {error ? (
          <Empty icon="fa-plug-circle-exclamation" title="We couldn't load your payments" text={error}><button type="button" className="d-btn" onClick={reload}>Try again</button></Empty>
        ) : !data ? (
          <div className="p-5 text-center"><i className="fa-regular fa-spinner fa-spin id-color"></i></div>
        ) : data.payments.length ? (
          <>
            <div className="d-table-wrap">
              <table className="d-table">
                <thead><tr><th>Date</th><th>Customer</th><th>Item</th><th>Reference</th><th className="num">Amount</th><th className="num">Fees</th><th className="num">You receive</th><th>Status</th></tr></thead>
                <tbody>
                  {data.payments.map((p) => (
                    <tr key={p.id} className={p.planId ? "click" : undefined} onClick={p.planId ? () => router.push(`/dashboard/installments/${p.planId}`) : undefined}>
                      <td className="text-nowrap">{dateText(p.paidAt ?? p.createdAt)}</td>
                      <td className="strong">{p.customer}</td>
                      <td>{p.itemName ?? "-"}<div className="fs-13">{paymentLabel(p, p.tenure)}</div></td>
                      <td><code>{p.reference}</code>{p.failureReason && <div className="fs-13">{p.failureReason}</div>}</td>
                      <td className="num strong">{money(p.amountKobo)}</td>
                      <td className="num">{p.status === "FAILED" ? "-" : money(fees(p))}</td>
                      <td className="num">{p.status === "FAILED" ? "-" : money(p.merchantNetKobo)}{big(p.refundedKobo) > BigInt(0) && <div className="fs-13">−{money(p.refundedKobo)} refunded</div>}</td>
                      <td><PaymentBadge p={p} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={(n) => go({ page: n })} />
          </>
        ) : (
          <Empty icon="fa-building-columns" title={filter === "paid" && !from && !to ? "No payouts yet" : "No payments match"} text={filter === "paid" && !from && !to ? "Settlements will be listed here once customers start paying." : "Try another filter or date range."} />
        )}
      </div>
    </>
  );
}

// ==================================================================== SANDBOX

export function SandboxView() {
  const { me, toast } = useDashboard();
  const inst = me.merchant.enabledProducts.includes("installments");
  const currency = me.merchant.currency;
  const { data: catalog } = useLoad<{ items: CatalogItem[] }>(inst ? "/v1/merchant/catalog?status=active" : null);
  const { data: log, reload } = useLoad<{ events: Activity[] }>(inst ? "/v1/merchant/sandbox/events" : null);
  const [pick, setPick] = useState("custom");
  const [name, setName] = useState("Toyota Corolla 2019");
  const [price, setPrice] = useState("1,000,000");
  const [busy, setBusy] = useState(false);
  const items = useMemo(() => (catalog?.items ?? []).filter((i) => i.active && !i.needsReview && !i.pendingPriceKobo), [catalog]);

  // keep the event log fresh while the page is open (a test checkout runs in another tab)
  useEffect(() => {
    if (!inst) return;
    const t = window.setInterval(() => document.visibilityState === "visible" && reload(), 5000);
    return () => window.clearInterval(t);
  }, [inst, reload]);

  const open = async () => {
    const body = pick === "custom" ? { name: name.trim(), priceKobo: toMinor(price) } : { productId: pick };
    if (pick === "custom" && (!body.name || !("priceKobo" in body) || !body.priceKobo || body.priceKobo === "0")) {
      void showFieldErrors([
        ...(!name.trim() ? [{ field: "t-item", label: "Item name", message: "Enter the item name" }] : []),
        ...(!toMinor(price) || toMinor(price) === "0" ? [{ field: "t-price", label: "Price", message: "Enter a price" }] : []),
      ]);
      return;
    }
    // Open the tab now, while the click still counts: browsers block pop-ups opened after a wait.
    const tab = window.open("", "_blank");
    setBusy(true);
    try {
      const r = await api<{ checkoutUrl: string }>("/v1/merchant/sandbox/checkout", { body });
      if (tab) tab.location.href = r.checkoutUrl;
      else window.location.href = r.checkoutUrl;
      toast("Test checkout opened in a new tab");
    } catch (e) {
      tab?.close();
      void showError((e as ApiError).message, "Couldn't open a test checkout");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Head title="Sandbox testing" text="Go through checkout exactly as your customer would, then watch what happens." />
      <div className="row g-3">
        <div className="col-xl-5">
          <div className="d-card d-card-body mb-3">
            <h4 className="mb-1">1. Test checkout</h4>
            <p className="fs-14">{inst ? "Opens the checkout page your customers see, in test mode. Pay with the test card below: no real money moves." : "Test checkout is part of Installments. Turn it on in Settings to try it."}</p>
            <div className="d-field">
              <label htmlFor="t-pick">Item</label>
              <select id="t-pick" className="d-input" value={pick} disabled={!inst} onChange={(e) => setPick(e.target.value)}>
                <option value="custom">Type an item and price</option>
                {items.map((i) => (
                  <option key={i.id} value={i.id}>{i.name}</option>
                ))}
              </select>
            </div>
            {pick === "custom" && (
              <div className="row g-3 mb-3">
                <div className="col-sm-7 d-field mb-0" data-field="t-item">
                  <label htmlFor="t-item">Item name</label>
                  <input id="t-item" className="d-input" value={name} maxLength={160} onChange={(e) => setName(e.target.value)} disabled={!inst} />
                </div>
                <div className="col-sm-5 d-field mb-0" data-field="t-price">
                  <label htmlFor="t-price">Price</label>
                  <div className="pv-affix">
                    <span>{currencySymbol(currency)}</span>
                    <input id="t-price" inputMode="decimal" value={price} onChange={(e) => setPrice(groupDigits(e.target.value))} disabled={!inst} />
                  </div>
                </div>
              </div>
            )}
            <button type="button" className="d-btn primary block" disabled={!inst || busy} onClick={open}>
              <i className={`fa-regular ${busy ? "fa-spinner fa-spin" : "fa-arrow-up-right-from-square"}`}></i> Open test checkout
            </button>
          </div>
          <div className="d-card d-card-body">
            <h4 className="mb-1">2. Pay with a test card</h4>
            <p className="fs-14">On the payment page, use Paystack&apos;s test card. Try &quot;Decline card&quot; too, to see what your customer sees when a payment fails.</p>
            <div className="d-kv"><div><small>Test card</small><b>4084 0840 8408 4081</b></div><div><small>Expiry / CVV</small><b>Any future date / 408</b></div></div>
            <p className="fs-13 mt-3 mb-0">After a test payment, open the plan from <Link href="/dashboard/installments" className="d-link">Payment plans</Link> to jump to the next payment date, decline a charge or make a payment overdue.</p>
          </div>
        </div>
        <div className="col-xl-7">
          <div className="d-card">
            <div className="d-card-head">
              <h4>Event log</h4>
              <span className="fs-13"><i className="fa-regular fa-arrows-rotate me-1"></i>Updates every few seconds</span>
            </div>
            <div className="d-card-body">
              <div className="d-log" aria-live="polite">
                {!log?.events.length ? (
                  <div className="none">No events yet. Open a test checkout to see payments, plans and emails appear.</div>
                ) : (
                  log.events.map((e) => (
                    <div className="ev" key={e.id}>
                      <span className="tm">{new Date(e.at).toLocaleTimeString("en-GB")}</span>
                      <span className="ty">{e.type}</span>
                      <span className="tx">{e.text}</span>
                      <span className={e.ok ? "ok" : "err"}>{e.ok ? "ok" : "failed"}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
