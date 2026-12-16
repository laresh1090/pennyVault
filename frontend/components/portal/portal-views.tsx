"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { ApiError, type Minor } from "@/lib/api";
import { confirmAction, showError } from "@/lib/alerts";
import { moneyExact } from "@/lib/money";
import { closeEmbed, PortalShell, SignInFrame, usePortalUi } from "./portal-shell";
import { downloadPdf, portalApi, setToken, usePortalCtx, usePortalLoad } from "./portal-session";

/*
 * The customer portal pages (residem/account.html), fed by /v1/portal:
 *   /account                 the buyer's plans with every store (or one store's: ?store=<slug>)
 *   /account/plans/<id>      one plan: pay the next payment early, pay off, change card,
 *                            automatic payments on/off, receipts and statement
 *   /account/profile         name, phone, reminders
 *   /m/<token>               the sign-in link from emails: signs in and opens the plan
 */

// ==================================================================== shapes

type PlanStatus = "ACTIVE" | "OVERDUE" | "DEFAULTED" | "COMPLETED" | "PAID_OFF" | "CANCELLED" | "WRITTEN_OFF";
type InstallmentStatus = "UPCOMING" | "DUE" | "FAILED" | "OVERDUE" | "PAID" | "WAIVED" | "CANCELLED";

interface Card {
  label: string;
  last4: string;
  brand: string;
  expires: string;
  usable: boolean;
}

interface PlanSummary {
  id: string;
  mode: "TEST" | "LIVE";
  store: { name: string; slug: string; logoUrl: string | null; contact: string };
  item: string;
  status: PlanStatus;
  tenure: number;
  currency: string;
  startedAt: string;
  totalKobo: Minor;
  paidKobo: Minor;
  remainingKobo: Minor;
  paidCount: number;
  next: { sequence: number; dueDate: string; status: InstallmentStatus; amountKobo: Minor; lateFeeKobo: Minor } | null;
  autopay: boolean;
  card: Card | null;
}

interface PlanList {
  plans: PlanSummary[];
  store: { name: string; logoUrl: string | null } | null;
}

interface PlanDetail {
  plan: PlanSummary & { priceKobo: Minor; release: string; earlyPayoffDiscountBps: number };
  installments: { sequence: number; dueDate: string; status: InstallmentStatus; amountKobo: Minor; lateFeeKobo: Minor; paidAt: string | null }[];
  payments: {
    id: string;
    reference: string;
    kind: "FIRST_INSTALLMENT" | "INSTALLMENT" | "PAYOFF" | "CARD_CHECK";
    label: string;
    status: "SUCCESS" | "FAILED" | "REFUNDED" | "PARTIALLY_REFUNDED" | "REVIEW";
    amountKobo: Minor;
    refundedKobo: Minor;
    at: string;
    failureReason: string | null;
    receipt: boolean;
  }[];
  payoff: { chargeKobo: Minor; discountKobo: Minor; lateFeesKobo: Minor; feeKobo: Minor; scheduledKobo: Minor; savingKobo: Minor; payments: number } | null;
  can: { pay: boolean; payoff: boolean; changeCard: boolean; autopay: boolean };
  chargeInProgress: boolean;
}

interface PaymentResult {
  reference: string;
  kind: PlanDetail["payments"][number]["kind"];
  status: "PENDING" | "SUCCESS" | "FAILED" | "REVIEW" | "REFUNDED" | "PARTIALLY_REFUNDED";
  message: string | null;
  cardSaved?: boolean;
  card?: string | null;
}

interface Profile {
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  remindEmail: boolean;
  remindSms: boolean;
  hasTestPlans: boolean;
}

interface Started {
  reference: string;
  authorizationUrl: string;
}

// ==================================================================== helpers

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2027-01-14" or an ISO time -> "14 Jan 2027" (date-only values are not shifted by the time zone) */
function dateText(v: string | null | undefined): string {
  if (!v) return "-";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (m) return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
  const d = new Date(v);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

const isOpen = (s: PlanStatus) => s === "ACTIVE" || s === "OVERDUE" || s === "DEFAULTED";
const big = (v: Minor) => BigInt(v);
const ZERO = BigInt(0);
/** ₦50 in kobo, the card check payment (refunded at once) */
const CARD_CHECK = 5000;

const PLAN_BADGE: Record<PlanStatus, [string, string]> = {
  ACTIVE: ["green", "Active"],
  OVERDUE: ["amber", "Payment late"],
  DEFAULTED: ["red", "Payments missed"],
  COMPLETED: ["blue", "Completed"],
  PAID_OFF: ["blue", "Paid off"],
  CANCELLED: ["", "Cancelled"],
  WRITTEN_OFF: ["", "Closed"],
};

function PlanBadge({ status }: { status: PlanStatus }) {
  const [tone, label] = PLAN_BADGE[status];
  return <span className={`d-badge ${tone}`}>{label}</span>;
}

const TestBadge = () => <span className="d-badge amber ms-2">Test</span>;

const PAYMENT_BADGE: Record<PlanDetail["payments"][number]["status"], [string, string]> = {
  SUCCESS: ["green", "Paid"],
  FAILED: ["red", "Failed"],
  REFUNDED: ["blue", "Refunded"],
  PARTIALLY_REFUNDED: ["blue", "Part refunded"],
  REVIEW: ["amber", "Being checked"],
};

function Notice({ tone, icon, children }: { tone: "ok" | "warn" | "bad"; icon: string; children: React.ReactNode }) {
  const style =
    tone === "ok"
      ? { background: "rgba(14,143,98,.08)", color: "#0B5E41" }
      : tone === "bad"
        ? { background: "rgba(214,69,69,.08)", color: "#9B2C2C" }
        : { background: "#FFF6E0", color: "#7A5300" };
  return (
    <div className="d-card d-card-body mb-3 d-flex gap-2 align-items-start fs-14" style={{ ...style, border: 0 }}>
      <i className={`fa-regular ${icon} mt-1`}></i>
      <div>{children}</div>
    </div>
  );
}

const Loading = () => (
  <div className="d-card d-card-body text-center fs-14">
    <i className="fa-regular fa-spinner fa-spin id-color me-2"></i>Loading...
  </div>
);

function Failed({ text }: { text: string }) {
  return (
    <div className="d-card">
      <div className="d-empty">
        <div className="d-empty-icon"><i className="fa-regular fa-circle-exclamation"></i></div>
        <h4>Something went wrong</h4>
        <p>{text}</p>
      </div>
    </div>
  );
}

function StoreIcon({ logoUrl }: { logoUrl: string | null }) {
  return (
    <span className="c-plan-icon" style={logoUrl ? { overflow: "hidden", background: "#fff", border: "1px solid var(--d-line)" } : undefined}>
      {logoUrl ? <img src={logoUrl} alt="" width={40} height={40} style={{ objectFit: "contain" }} /> : <i className="fa-regular fa-bag-shopping"></i>}
    </span>
  );
}

/** Totals in each currency: "₦12,000" or "₦12,000 + $40". */
function sumText(rows: { currency: string; kobo: bigint }[]): string {
  const by = new Map<string, bigint>();
  for (const r of rows) by.set(r.currency, (by.get(r.currency) ?? ZERO) + r.kobo);
  if (!by.size) return moneyExact(0);
  return [...by].map(([c, k]) => moneyExact(k, c)).join(" + ");
}

// ==================================================================== /account

export function PortalHomePage() {
  return (
    <PortalShell active="plans" fromUrl>
      <PlansList />
    </PortalShell>
  );
}

function PlansList() {
  const { ctx } = usePortalUi();
  const path = `/plans${ctx.store ? `?store=${encodeURIComponent(ctx.store)}` : ""}`;
  const { data, error } = usePortalLoad<PlanList>(path);
  const profile = usePortalLoad<Profile>("/profile");

  if (error) return <Failed text={error} />;
  if (!data) return <Loading />;

  const open = data.plans.filter((p) => isOpen(p.status));
  const nexts = open
    .filter((p) => p.next)
    .sort((a, b) => a.next!.dueDate.localeCompare(b.next!.dueDate));
  const first = nexts[0];
  const name = profile.data?.firstName;

  return (
    <>
      <div className="d-head">
        <div>
          <h2>Hi {name || "there"}</h2>
          <p>{data.store ? `Your payment plans with ${data.store.name}.` : "Here are your payment plans."}</p>
        </div>
        {ctx.store && !ctx.embed && (
          <Link href="/account" className="d-btn sm">
            All my stores
          </Link>
        )}
      </div>

      <div className="row g-3 mb-4">
        <div className="col-md-4">
          <div className="d-card d-stat d-hero-card">
            <div className="d-stat-top">Total remaining</div>
            <div className="d-val">{sumText(open.map((p) => ({ currency: p.currency, kobo: big(p.remainingKobo) })))}</div>
            <div className="d-sub">across your open plans</div>
          </div>
        </div>
        <div className="col-md-4">
          <div className="d-card d-stat">
            <div className="d-stat-top">
              Next payment <span className="d-chip"><i className="fa-regular fa-calendar-day"></i></span>
            </div>
            <div className="d-val">{first ? moneyExact(first.next!.amountKobo, first.currency) : moneyExact(0)}</div>
            <div className="d-sub">{first ? `Due ${dateText(first.next!.dueDate)} · ${first.item}` : "Nothing due"}</div>
          </div>
        </div>
        <div className="col-md-4">
          <div className="d-card d-stat">
            <div className="d-stat-top">
              Open plans <span className="d-chip"><i className="fa-regular fa-layer-group"></i></span>
            </div>
            <div className="d-val">{open.length}</div>
            <div className="d-sub">{data.plans.length - open.length} finished</div>
          </div>
        </div>
      </div>

      {data.plans.length ? (
        data.plans.map((p) => {
          const pct = Math.round((p.paidCount / p.tenure) * 100);
          return (
            <Link key={p.id} className="c-plan" href={`/account/plans/${p.id}${ctx.suffix}`}>
              <StoreIcon logoUrl={p.store.logoUrl} />
              <div className="c-plan-main">
                <b>{p.item}</b>
                <span className="fs-13">
                  {p.store.name}
                  {p.mode === "TEST" && <TestBadge />}
                </span>
                <div className="d-progress mt-2" style={{ maxWidth: 280 }}>
                  <span style={{ width: `${pct}%` }}></span>
                </div>
              </div>
              <div className="c-plan-meta">
                <small>Paid</small>
                <b>
                  {p.paidCount} of {p.tenure}
                </b>
              </div>
              <div className="c-plan-meta">
                <small>Next payment</small>
                <b>{p.next ? `${moneyExact(p.next.amountKobo, p.currency)} · ${dateText(p.next.dueDate)}` : "-"}</b>
              </div>
              <PlanBadge status={p.status} />
            </Link>
          );
        })
      ) : (
        <div className="d-card">
          <div className="d-empty">
            <div className="d-empty-icon"><i className="fa-regular fa-receipt"></i></div>
            <h4>No payment plans {data.store ? `with ${data.store.name} ` : ""}yet</h4>
            <p>When you choose &quot;Pay in installments&quot; at a store that uses PennyVault, your plan will show up here.</p>
          </div>
        </div>
      )}
    </>
  );
}

// ==================================================================== /account/plans/<id>

export function PortalPlanPage() {
  return (
    <PortalShell active="plans">
      <PlanView />
    </PortalShell>
  );
}

/** Back from Paystack (?reference=...): ask the API until the payment is settled. */
function usePaymentReturn(onDone: () => void) {
  const search = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { ctx } = usePortalUi();
  const returned = search.get("reference") ?? search.get("trxref");
  const cancelled = search.get("payment") === "cancelled";
  const [result, setResult] = useState<PaymentResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!returned) return;
    let stop = false;
    let tries = 0;
    const tick = async () => {
      try {
        const r = await portalApi<PaymentResult>(`/payments/${encodeURIComponent(returned)}`);
        if (stop) return;
        if (r.status !== "PENDING" || ++tries > 20) {
          setResult(r);
          onDone();
          // a reload shouldn't ask again
          router.replace(`${pathname}${ctx.suffix}`);
          return;
        }
      } catch (e) {
        if (!stop) setError((e as ApiError).message);
        return;
      }
      setTimeout(() => void tick(), 2000);
    };
    void tick();
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per reference
  }, [returned]);

  return { checking: Boolean(returned) && !result && !error, result, error, cancelled: cancelled && !returned };
}

function ResultNotice({ r, plan }: { r: PaymentResult; plan: PlanDetail["plan"] }) {
  const check = moneyExact(CARD_CHECK, plan.currency);
  if (r.status === "REVIEW") {
    return (
      <Notice tone="warn" icon="fa-circle-info">
        Your payment came in, but it needs a quick check (the plan may have changed while you paid). {plan.store.name} will contact you, or write to {plan.store.contact}.
      </Notice>
    );
  }
  if (r.status === "FAILED") {
    return (
      <Notice tone="bad" icon="fa-circle-xmark">
        {r.message ?? "Your payment didn't go through. No money was taken. You can try again."}
      </Notice>
    );
  }
  if (r.status === "PENDING") {
    return (
      <Notice tone="warn" icon="fa-clock">
        Paystack hasn&apos;t confirmed this payment yet. Refresh this page in a minute.
      </Notice>
    );
  }
  if (r.kind === "CARD_CHECK") {
    return r.cardSaved ? (
      <Notice tone="ok" icon="fa-circle-check">
        Done: {r.card ?? "your new card"} is now the card for this plan&apos;s automatic payments. The {check} check payment is being refunded to it.
      </Notice>
    ) : (
      <Notice tone="warn" icon="fa-circle-info">
        Your bank didn&apos;t allow this card to be charged automatically, so we kept your old setting. The {check} check payment is being refunded. Try another card.
      </Notice>
    );
  }
  if (r.kind === "PAYOFF") {
    return (
      <Notice tone="ok" icon="fa-circle-check">
        Your plan is paid off. Thank you! A receipt is on its way to your email.
      </Notice>
    );
  }
  return (
    <Notice tone="ok" icon="fa-circle-check">
      Payment received. A receipt is on its way to your email.
    </Notice>
  );
}

function scheduleRow(i: PlanDetail["installments"][number], nextSeq: number | undefined): { cls: string; label: string } {
  switch (i.status) {
    case "PAID":
      return { cls: "paid", label: `Paid · ${dateText(i.paidAt)}` };
    case "WAIVED":
      return { cls: "paid", label: `Waived by the store · was due ${dateText(i.dueDate)}` };
    case "CANCELLED":
      return { cls: "", label: "Cancelled" };
    case "OVERDUE":
      return { cls: "next", label: `Late · was due ${dateText(i.dueDate)}` };
    case "FAILED":
      return { cls: "next", label: `Card payment failed · due ${dateText(i.dueDate)}` };
    case "DUE":
      return { cls: "next", label: `Due today · ${dateText(i.dueDate)}` };
    default:
      return { cls: i.sequence === nextSeq ? "next" : "", label: `${i.sequence === nextSeq ? "Next payment" : "Upcoming"} · ${dateText(i.dueDate)}` };
  }
}

function PlanView() {
  const { id } = useParams<{ id: string }>();
  const { ctx, toast } = usePortalUi();
  const { data, error, reload } = usePortalLoad<PlanDetail>(`/plans/${encodeURIComponent(id)}`);
  const back = usePaymentReturn(reload);
  const [busy, setBusy] = useState<string | null>(null);
  const [saveCardChoice, setSaveCardChoice] = useState<boolean | null>(null);

  if (error && !data) {
    return (
      <>
        <div className="d-crumb">
          <Link href={`/account${ctx.suffix}`}><i className="fa-regular fa-arrow-left me-1"></i> My plans</Link>
        </div>
        <Failed text={error} />
      </>
    );
  }
  if (!data) return <Loading />;

  const { plan, can, payoff } = data;
  const money = (k: Minor | number | bigint) => moneyExact(k, plan.currency);
  const open = isOpen(plan.status);
  const pct = Math.round((plan.paidCount / plan.tenure) * 100);
  const cardOk = Boolean(plan.card?.usable);
  // Paying with a new card: use it for the automatic payments too? Yes by default when there's no working card.
  const saveCard = saveCardChoice ?? !cardOk;

  const go = async (what: string, run: () => Promise<Started>) => {
    setBusy(what);
    try {
      const r = await run();
      window.location.href = r.authorizationUrl;
    } catch (e) {
      setBusy(null);
      await showError((e as ApiError).message, "We couldn't start the payment");
      reload();
    }
  };

  const payNext = () => void go("next", () => portalApi<Started>(`/plans/${plan.id}/pay`, { body: { what: "next", saveCard, embed: ctx.embed } }));

  const payOff = async () => {
    if (!payoff) return;
    const parts = [`You pay ${money(payoff.chargeKobo)} now and your plan is finished: no more payments.`];
    if (big(payoff.discountKobo) > ZERO) parts.push(`That includes ${plan.store.name}'s early payoff discount of ${money(payoff.discountKobo)}.`);
    if (big(payoff.lateFeesKobo) > ZERO) parts.push(`It also includes ${money(payoff.lateFeesKobo)} in late fees.`);
    if (!(await confirmAction("Pay off this plan?", parts.join(" "), `Pay ${money(payoff.chargeKobo)}`))) return;
    void go("payoff", () => portalApi<Started>(`/plans/${plan.id}/pay`, { body: { what: "payoff", embed: ctx.embed } }));
  };

  const changeCard = async () => {
    const ok = await confirmAction(
      "Change your card",
      `On Paystack's page you pay ${money(CARD_CHECK)} with the new card to check it works. We refund the ${money(CARD_CHECK)} right away, and the new card is used for this plan's automatic payments.`,
      "Continue",
    );
    if (ok) void go("card", () => portalApi<Started>(`/plans/${plan.id}/card`, { body: { embed: ctx.embed } }));
  };

  const setAutopay = async (on: boolean) => {
    setBusy("autopay");
    try {
      await portalApi(`/plans/${plan.id}/autopay`, { body: { on } });
      toast(on ? "Automatic payments are on" : "Automatic payments are off");
      reload();
    } catch (e) {
      await showError((e as ApiError).message);
    } finally {
      setBusy(null);
    }
  };

  const download = async (key: string, path: string, name: string) => {
    setBusy(key);
    try {
      await downloadPdf(path, name);
    } catch (e) {
      await showError((e as ApiError).message, "Download failed");
    } finally {
      setBusy(null);
    }
  };

  const spin = (key: string, icon: string) => <i className={`fa-regular ${busy === key ? "fa-spinner fa-spin" : icon}`}></i>;

  return (
    <>
      <div className="d-crumb">
        <Link href={`/account${ctx.suffix}`}><i className="fa-regular fa-arrow-left me-1"></i> My plans</Link>
      </div>
      <div className="d-head">
        <div>
          <h2>
            {plan.item}
            {plan.mode === "TEST" && <TestBadge />}
          </h2>
          <p>
            {plan.store.name} &middot; started {dateText(plan.startedAt)}
          </p>
        </div>
        <div className="d-flex align-items-center gap-2">
          <button type="button" className="d-btn sm" disabled={busy !== null} onClick={() => void download("statement", `/plans/${plan.id}/statement`, "statement.pdf")}>
            {spin("statement", "fa-file-lines")} Statement
          </button>
          <PlanBadge status={plan.status} />
        </div>
      </div>

      {back.checking && (
        <Notice tone="warn" icon="fa-spinner fa-spin">
          Confirming your payment with Paystack...
        </Notice>
      )}
      {back.error && (
        <Notice tone="bad" icon="fa-circle-exclamation">
          {back.error}
        </Notice>
      )}
      {back.result && <ResultNotice r={back.result} plan={plan} />}
      {back.cancelled && (
        <Notice tone="warn" icon="fa-circle-info">
          You left Paystack&apos;s page. Nothing was charged.
        </Notice>
      )}
      {data.chargeInProgress && (
        <Notice tone="warn" icon="fa-clock">
          We&apos;re charging your saved card for a payment right now. Check again in a few minutes before paying anything else.
        </Notice>
      )}

      <div className="row g-3">
        <div className="col-lg-5">
          <div className="d-card d-card-body mb-3 d-hero-card">
            <div className="fs-14">{open ? "Left to pay" : "Total paid"}</div>
            <div className="d-val" style={{ fontFamily: "var(--heading-font)", fontSize: 36, fontWeight: 600 }}>
              {money(open ? plan.remainingKobo : plan.paidKobo)}
            </div>
            <div className="d-progress my-3" style={{ background: "rgba(255,255,255,.2)" }}>
              <span style={{ width: `${pct}%`, background: "#6FE0B4" }}></span>
            </div>
            <div className="fs-14">
              {plan.paidCount} of {plan.tenure} payments made &middot; {money(plan.paidKobo)} paid
            </div>
          </div>

          <div className="d-card d-card-body mb-3">
            <div className="d-kv mb-3">
              <div>
                <small>Item price</small>
                <b>{money(plan.priceKobo)}</b>
              </div>
              <div>
                <small>Plan total</small>
                <b>{money(plan.totalKobo)}</b>
              </div>
              <div>
                <small>Next payment</small>
                <b>{plan.next ? `${money(plan.next.amountKobo)} · ${dateText(plan.next.dueDate)}` : "-"}</b>
              </div>
              <div>
                <small>Your item</small>
                <b className="fw-normal fs-14">{plan.release}</b>
              </div>
            </div>

            {open ? (
              <>
                {plan.next && (
                  <>
                    <button type="button" className="d-btn primary block mb-2" disabled={!can.pay || busy !== null} onClick={payNext}>
                      {spin("next", "fa-credit-card")} Pay payment {plan.next.sequence} now ({money(plan.next.amountKobo)})
                    </button>
                    <label className="d-flex align-items-center gap-2 fs-13 mb-3" style={{ cursor: "pointer" }}>
                      <input type="checkbox" checked={saveCard} onChange={(e) => setSaveCardChoice(e.target.checked)} />
                      Use the card I pay with for the automatic payments
                    </label>
                  </>
                )}
                {payoff && (
                  <>
                    <button type="button" className="d-btn block" disabled={!can.payoff || busy !== null} onClick={() => void payOff()}>
                      {spin("payoff", "fa-flag-checkered")} Pay off everything ({money(payoff.chargeKobo)})
                    </button>
                    <p className="fs-13 mt-2 mb-0">
                      {big(payoff.savingKobo) > ZERO
                        ? `Paying off now saves you ${money(payoff.savingKobo)} on the ${payoff.payments} payments left.`
                        : `Pays the ${payoff.payments} payment${payoff.payments === 1 ? "" : "s"} left in one go.`}
                    </p>
                  </>
                )}
              </>
            ) : (
              <div className="text-center fs-14">
                <i className={`fa-regular ${plan.status === "CANCELLED" || plan.status === "WRITTEN_OFF" ? "fa-circle-info" : "fa-circle-check id-color"} me-1`}></i>
                {plan.status === "CANCELLED" || plan.status === "WRITTEN_OFF"
                  ? `This plan was ${plan.status === "CANCELLED" ? "cancelled" : "closed by the store"}. Questions? Contact ${plan.store.name} at ${plan.store.contact}.`
                  : "This plan is fully paid. Thank you!"}
              </div>
            )}
          </div>

          {open && (
            <div className="d-card d-card-body mb-3">
              <h4 className="mb-3">Card and automatic payments</h4>
              {plan.card ? (
                <div className="d-key mb-2" style={{ fontFamily: "var(--body-font)" }}>
                  <i className="fa-regular fa-credit-card fs-18 me-1"></i>
                  <span>
                    <b>{plan.card.label}</b> &middot; expires {plan.card.expires}
                  </span>
                  {!plan.card.usable && <em className="d-badge red">Can&apos;t be used</em>}
                </div>
              ) : (
                <p className="fs-14 mb-2">No card is saved for this plan, so each payment is made by you from the email we send.</p>
              )}
              {plan.card && !plan.card.usable && <p className="fs-13 mb-2">This card has expired or was removed. Add a new card to keep automatic payments going.</p>}
              <button type="button" className="d-btn mb-2" disabled={!can.changeCard || busy !== null} onClick={() => void changeCard()}>
                {spin("card", "fa-pen")} {plan.card ? "Change card" : "Add a card"}
              </button>
              <div className="d-row-toggle">
                <div>
                  <b>Automatic payments</b>
                  <span>{plan.autopay ? "We charge your card on each due date and email you 3 days before." : "Nothing is charged automatically: you pay each payment yourself."}</span>
                </div>
                <label className="pv-switch">
                  <input
                    type="checkbox"
                    aria-label="Automatic payments"
                    checked={plan.autopay}
                    disabled={!can.autopay || busy !== null || (!plan.autopay && !cardOk)}
                    onChange={(e) => void setAutopay(e.target.checked)}
                  />
                  <span></span>
                </label>
              </div>
            </div>
          )}

          <p className="fs-13 px-1">
            Questions about your item or this plan? Contact {plan.store.name} at {plan.store.contact}.
          </p>
        </div>

        <div className="col-lg-7">
          <div className="d-card mb-3">
            <div className="d-card-head">
              <h4>Payment schedule</h4>
            </div>
            <div className="d-card-body">
              <ul className="d-timeline">
                {data.installments.map((i) => {
                  const row = scheduleRow(i, plan.next?.sequence);
                  return (
                    <li key={i.sequence} className={row.cls}>
                      <span className="d-tl-dot">{row.cls === "paid" && <i className="fa-regular fa-check"></i>}</span>
                      <div className="d-tl-text">
                        <b>
                          Payment {i.sequence} of {plan.tenure}
                        </b>
                        <span>
                          {row.label}
                          {big(i.lateFeeKobo) > ZERO && ` · includes a ${money(i.lateFeeKobo)} late fee`}
                        </span>
                      </div>
                      <span className="d-tl-amt">{money(i.amountKobo)}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>

          <div className="d-card">
            <div className="d-card-head">
              <h4>Payments</h4>
            </div>
            {data.payments.length ? (
              <div className="d-table-wrap">
                <table className="d-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Payment</th>
                      <th className="num">Amount</th>
                      <th>Status</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.payments.map((x) => {
                      const [tone, label] = PAYMENT_BADGE[x.status];
                      return (
                        <tr key={x.id}>
                          <td>{dateText(x.at)}</td>
                          <td>
                            <span className="strong">{x.label}</span>
                            <div className="fs-12">
                              <code>{x.reference}</code>
                            </div>
                            {x.failureReason && <div className="fs-12 text-danger">{x.failureReason}</div>}
                          </td>
                          <td className="num strong">{money(x.amountKobo)}</td>
                          <td>
                            <span className={`d-badge ${tone}`}>{label}</span>
                          </td>
                          <td className="num">
                            {x.receipt && (
                              <button type="button" className="d-btn sm" disabled={busy !== null} onClick={() => void download(x.id, `/receipts/${x.id}`, "receipt.pdf")}>
                                {spin(x.id, "fa-download")} Receipt
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="d-empty p-3">
                <div className="d-empty-icon"><i className="fa-regular fa-file-invoice"></i></div>
                <h4>No payments yet</h4>
                <p>Your receipts will appear here after your first payment.</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

// ==================================================================== /account/profile

export function PortalProfilePage() {
  return (
    <PortalShell active="profile">
      <ProfileView />
    </PortalShell>
  );
}

function ProfileView() {
  const { toast } = usePortalUi();
  const { data, error } = usePortalLoad<Profile>("/profile");
  if (error) return <Failed text={error} />;
  if (!data) return <Loading />;
  return <ProfileForm initial={data} toast={toast} />;
}

function ProfileForm({ initial, toast }: { initial: Profile; toast: (m: string) => void }) {
  const [p, setP] = useState(initial);
  const [form, setForm] = useState({ firstName: initial.firstName, lastName: initial.lastName, phone: initial.phone ?? "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      const body = { firstName: form.firstName, lastName: form.lastName, ...(form.phone.trim() ? { phone: form.phone } : {}) };
      setP(await portalApi<Profile>("/profile", { method: "PUT", body }));
      toast("Profile saved");
    } catch (err) {
      const fe = (err as ApiError).fieldErrors;
      if (Object.keys(fe).length) setErrors(fe);
      else await showError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (key: "remindEmail" | "remindSms", on: boolean) => {
    setP((x) => ({ ...x, [key]: on }));
    try {
      setP(await portalApi<Profile>("/profile", { method: "PUT", body: { [key]: on } }));
      toast(on ? "Reminders on" : "Reminders off");
    } catch (err) {
      setP((x) => ({ ...x, [key]: !on }));
      await showError((err as ApiError).message);
    }
  };

  const field = (key: "firstName" | "lastName" | "phone", label: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div className="d-field">
      <label htmlFor={`pv-p-${key}`}>{label}</label>
      <input
        id={`pv-p-${key}`}
        className={`d-input${errors[key] ? " is-invalid" : ""}`}
        value={form[key]}
        onChange={(e) => {
          setForm((f) => ({ ...f, [key]: e.target.value }));
          setErrors((x) => ({ ...x, [key]: "" }));
        }}
        {...extra}
      />
      {errors[key] && <div className="d-hint text-danger">{errors[key]}</div>}
    </div>
  );

  return (
    <>
      <div className="d-head">
        <div>
          <h2>Profile</h2>
          <p>Your contact details and reminder settings, for all your plans.</p>
        </div>
      </div>
      <div className="row g-3">
        <div className="col-lg-6">
          <form className="d-card d-card-body" onSubmit={(e) => void save(e)} noValidate>
            <h4 className="mb-3">Contact details</h4>
            <div className="row g-2">
              <div className="col-sm-6">{field("firstName", "First name", { autoComplete: "given-name" })}</div>
              <div className="col-sm-6">{field("lastName", "Last name", { autoComplete: "family-name" })}</div>
            </div>
            {field("phone", "Phone number", { autoComplete: "tel", inputMode: "tel" })}
            <div className="d-field">
              <label htmlFor="pv-p-email">Email</label>
              <input id="pv-p-email" className="d-input" value={p.email} readOnly />
              <div className="d-hint">You sign in with this email, so it can&apos;t be changed here. Ask the store if it needs to change.</div>
            </div>
            <button type="submit" className="d-btn primary" disabled={busy}>
              {busy ? <i className="fa-regular fa-spinner fa-spin"></i> : "Save changes"}
            </button>
          </form>
        </div>
        <div className="col-lg-6">
          <div className="d-card d-card-body">
            <h4 className="mb-2">Reminders</h4>
            <div className="d-row-toggle">
              <div>
                <b>Email reminders</b>
                <span>3 days before each payment. Receipts and failed-payment emails always come.</span>
              </div>
              <label className="pv-switch">
                <input type="checkbox" aria-label="Email reminders" checked={p.remindEmail} onChange={(e) => void toggle("remindEmail", e.target.checked)} />
                <span></span>
              </label>
            </div>
            <div className="d-row-toggle">
              <div>
                <b>Text message reminders</b>
                <span>Before each payment, to {p.phone ? "your phone" : "your phone number (add it on the left)"}.</span>
              </div>
              <label className="pv-switch">
                <input type="checkbox" aria-label="Text message reminders" checked={p.remindSms} onChange={(e) => void toggle("remindSms", e.target.checked)} />
                <span></span>
              </label>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

// ==================================================================== /m/<token>

/*
 * A link signs in once (the API refuses it the second time), so one request per link is shared:
 * React runs effects twice in development, and a second request would find the link used.
 */
const linkSignIns = new Map<string, Promise<{ token: string }>>();
const signInWithLink = (token: string) => {
  let p = linkSignIns.get(token);
  if (!p) {
    p = portalApi<{ token: string }>("/auth/link", { body: { token } });
    linkSignIns.set(token, p);
  }
  return p;
};

/** The sign-in link from emails: swap it for a session and open the plan. */
export function PortalLinkPage() {
  const { token } = useParams<{ token: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const ctx = usePortalCtx();
  const [error, setError] = useState<{ used: boolean; message: string } | null>(null);
  const plan = search.get("plan");

  useEffect(() => {
    let live = true;
    signInWithLink(token)
      .then((r) => {
        if (!live) return;
        setToken(r.token);
        router.replace(plan && /^[A-Za-z0-9_-]{1,64}$/.test(plan) ? `/account/plans/${plan}` : "/account");
      })
      .catch((e: ApiError) => live && setError({ used: e.code === "link_used", message: e.message }));
    return () => {
      live = false;
    };
  }, [token, plan, router]);

  return (
    <SignInFrame embed={ctx.embed}>
      {error ? (
        <>
          <h3 className="mb-1">{error.used ? "This link was already used" : "This link doesn't work"}</h3>
          <p className="fs-14 mb-4">{error.used ? "For your safety, each sign-in link works once. Sign in with your email and we'll send you a code." : error.message}</p>
          <Link href="/account" className="d-btn primary block">
            Sign in with your email
          </Link>
          {ctx.embed && (
            <button type="button" className="d-btn block mt-2" onClick={closeEmbed}>
              Close
            </button>
          )}
        </>
      ) : (
        <div className="text-center fs-14 py-3">
          <i className="fa-regular fa-spinner fa-spin id-color me-2"></i>Signing you in...
        </div>
      )}
    </SignInFrame>
  );
}
