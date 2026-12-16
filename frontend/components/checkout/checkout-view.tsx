"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { api, ApiError, type Agreement, type Minor } from "@/lib/api";
import { moneyExact } from "@/lib/money";
import AgreementView from "./agreement-view";

/*
 * The buyer's checkout, opened by the widget (overlay on the shop, or a new tab on phones).
 * Two short steps, so it fits without scrolling:
 *   1. Choose a plan            (all payment dates in a pop-up)
 *   2. Your details and agree   (key terms, consent; the full agreement in a pop-up)
 * "Agree and pay" emails a 6-digit code (pop-up), then opens Paystack for the first payment.
 * Paystack sends the buyer back here with ?reference=..., and we wait for the plan.
 */

interface PlanView {
  tenure: number;
  markupBps: number;
  firstChargeKobo: Minor;
  monthlyChargeKobo: Minor;
  customerTotalKobo: Minor;
  convenienceFeeKobo: Minor;
  schedule: { sequence: number; dueDate: string; chargeKobo: Minor }[];
}

type ReleasePolicy = "ON_FIRST_PAYMENT" | "ON_FULL_PAYMENT" | "MERCHANT_DECIDES";
type Status = "OPEN" | "VERIFIED" | "PAYMENT_PENDING" | "COMPLETED" | "EXPIRED";

interface CheckoutData {
  session: {
    id: string;
    status: Status;
    mode: "test" | "live";
    itemName: string;
    itemImageUrl: string | null;
    priceKobo: Minor;
    currency: string;
    priceFromPage: boolean;
    expiresAt: string;
    /** where "Back to the store" goes: a web page, or an app link (myapp://) */
    returnUrl: string | null;
    /** the store page that opened the checkout (the overlay's messages go there) */
    pageUrl: string | null;
    /** the buyer's details the store's server already has: the form starts filled in */
    prefill: { firstName?: string; lastName?: string; email?: string; phone?: string } | null;
  };
  store: { name: string; logoUrl: string | null; releasePolicy: ReleasePolicy; contact: string };
  terms: {
    lateFeeKobo: Minor;
    graceDays: number;
    earlyPayoffDiscountBps: number;
    reminderDaysBefore: number[];
    retryDays: number[];
    hasStoreTerms: boolean;
  };
  plans: PlanView[];
  tenure: number | null;
  agreement: Agreement | null;
}

interface Details {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
}

interface CodeSent {
  sentTo: string;
  resendAfter: number;
  testCode?: string;
}

interface PayStarted {
  reference: string;
  authorizationUrl: string;
  accessCode: string;
  mock: boolean;
}

const STEP_TITLES = ["Choose your plan", "Your details"] as const;
const EMPTY: Details = { firstName: "", lastName: "", email: "", phone: "" };

/** A web page's origin ("https://shop.com"); null for anything else (an app link has none). */
function safeOrigin(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const shortDate = (iso: string) => DATE.format(new Date(`${iso}T00:00:00Z`));
const pct = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;
const minus = (a: Minor, b: Minor) => String(Number(a) - Number(b));

const RELEASE: Record<ReleasePolicy, string> = {
  ON_FIRST_PAYMENT: "You get the item after today's payment.",
  ON_FULL_PAYMENT: "The store hands over the item after your last payment.",
  MERCHANT_DECIDES: "The store will tell you when you can collect the item.",
};

// What this tab remembers about the checkout, so a refresh or a return from Paystack picks up
// where the buyer was. Kept per tab (sessionStorage), never sent anywhere but our API.
interface Saved {
  details?: Details;
  token?: string;
  tokenEmail?: string;
  /** the payment we're waiting for (Paystack's pop-up doesn't put it in the address) */
  reference?: string;
}

interface StatusAnswer {
  status: Status;
  planId: string | null;
  payment: { reference: string; status: "PENDING" | "SUCCESS" | "FAILED" | "REVIEW" | string; message: string | null } | null;
}
const storeKey = (id: string) => `pv:checkout:${id}`;
function readSaved(id: string): Saved {
  try {
    return JSON.parse(sessionStorage.getItem(storeKey(id)) ?? "{}") as Saved;
  } catch {
    return {};
  }
}
function writeSaved(id: string, patch: Saved) {
  try {
    sessionStorage.setItem(storeKey(id), JSON.stringify({ ...readSaved(id), ...patch }));
  } catch {
    /* private mode: the buyer just types again */
  }
}

function checkDetails(d: Details): Partial<Record<keyof Details, string>> {
  const e: Partial<Record<keyof Details, string>> = {};
  if (!d.firstName.trim()) e.firstName = "Enter your first name";
  if (!d.lastName.trim()) e.lastName = "Enter your last name";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email.trim())) e.email = "Enter a valid email";
  if (d.phone.replace(/\D/g, "").length < 10) e.phone = "Enter a valid phone number";
  return e;
}

/** Paystack's own payment pop-up (inline v2), loaded only when needed. */
interface PaystackPopup {
  resumeTransaction(accessCode: string, callbacks: { onSuccess?: (t: { reference: string }) => void; onCancel?: () => void; onError?: (e: unknown) => void }): void;
}
function loadPaystack(): Promise<new () => PaystackPopup> {
  const w = window as unknown as { PaystackPop?: new () => PaystackPopup };
  if (w.PaystackPop) return Promise.resolve(w.PaystackPop);
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://js.paystack.co/v2/inline.js";
    s.async = true;
    s.onload = () => (w.PaystackPop ? resolve(w.PaystackPop) : reject(new Error("Paystack did not load")));
    s.onerror = () => reject(new Error("Paystack did not load"));
    document.head.appendChild(s);
  });
}

export default function CheckoutView() {
  const { id } = useParams<{ id: string }>();
  const search = useSearchParams();
  const [data, setData] = useState<CheckoutData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tenure, setTenure] = useState<number | null>(null);
  const [step, setStep] = useState<0 | 1>(0);
  const [details, setDetails] = useState<Details>(EMPTY);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof Details, string>>>({});
  const [agreed, setAgreed] = useState(false);
  const [popup, setPopup] = useState<"schedule" | "agreement" | null>(null);
  const [loadingPlan, setLoadingPlan] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [codeSent, setCodeSent] = useState<CodeSent | null>(null);
  const [phase, setPhase] = useState<"checkout" | "confirming" | "done">("checkout");
  // shown while confirming: payment flagged for a check, or taking longer than usual
  const [confirmNote, setConfirmNote] = useState<string | null>(null);
  const [framed, setFramed] = useState(false);
  const headingRef = useRef<HTMLDivElement>(null);

  // Inside the shop's overlay the page is see-through, so the shop stays visible behind the card.
  useEffect(() => {
    const inFrame = window.self !== window.top;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- known only in the browser
    setFramed(inFrame);
    if (inFrame) document.documentElement.classList.add("pv-in-frame");
  }, []);

  // Details typed earlier in this tab (refresh, or back from the payment page).
  useEffect(() => {
    const saved = readSaved(id);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sessionStorage is browser-only
    if (saved.details) setDetails(saved.details);
  }, [id]);

  const pageOf = data?.session.pageUrl ?? data?.session.returnUrl;
  const returnOrigin = pageOf ? safeOrigin(pageOf) : null;
  const tell = useCallback(
    (type: string, extra: object = {}) => {
      if (framed && returnOrigin) window.parent.postMessage({ type, ...extra }, returnOrigin);
    },
    [framed, returnOrigin],
  );
  // Tell the widget the checkout is up (it then hides its own fallback close button).
  useEffect(() => tell("pv:ready"), [tell]);

  const load = useCallback(
    async (t?: number) => {
      try {
        const res = await api<CheckoutData>(`/v1/checkout/sessions/${encodeURIComponent(id)}${t ? `?tenure=${t}` : ""}`);
        setData(res);
        setTenure(res.tenure);
        setError(null);
        return res;
      } catch (e) {
        setError((e as ApiError).status === 404 ? "This checkout link isn't valid." : (e as ApiError).message);
        return null;
      } finally {
        setLoadingPlan(false);
      }
    },
    [id],
  );

  // First load, and where to resume: back from Paystack, payment cancelled, or already paid.
  useEffect(() => {
    void (async () => {
      const res = await load();
      if (!res) return;
      // details from the store's server, unless the buyer already typed some in this tab
      const pre = res.session.prefill;
      if (pre && !readSaved(id).details) setDetails((d) => ({ firstName: d.firstName || pre.firstName || "", lastName: d.lastName || pre.lastName || "", email: d.email || pre.email || "", phone: d.phone || pre.phone || "" }));
      if (res.session.status === "COMPLETED") setPhase("done");
      else if (search.get("reference") || search.get("trxref")) {
        writeSaved(id, { reference: search.get("reference") ?? search.get("trxref") ?? undefined });
        setPhase("confirming");
      }
      else if (res.session.status === "PAYMENT_PENDING" || res.session.status === "VERIFIED") {
        setStep(1);
        if (search.get("payment") === "cancelled") setNotice("Payment was cancelled. You can try again.");
      }
    })();
  }, [load, search, id]);

  // After paying: wait for the plan to be set up.
  useEffect(() => {
    if (phase !== "confirming") return;
    let stop = false;
    let tries = 0;
    const reference = readSaved(id).reference;
    const tick = async () => {
      tries += 1;
      try {
        // With the reference, the API also asks Paystack itself (the webhook may be slow).
        const q = reference ? `?reference=${encodeURIComponent(reference)}` : "";
        const st = await api<StatusAnswer>(`/v1/checkout/sessions/${encodeURIComponent(id)}/status${q}`);
        if (st.status === "COMPLETED") {
          setPhase("done");
          return;
        }
        if (st.payment?.status === "FAILED") {
          setPhase("checkout");
          setStep(1);
          setBusy(false);
          setNotice(st.payment.message ?? "Your payment didn't go through. You can try again.");
          return;
        }
        if (st.payment?.status === "REVIEW") {
          setConfirmNote("We received your payment and are double-checking it. We'll email you as soon as your plan is ready. No need to pay again.");
          return;
        }
        if (st.status === "EXPIRED") {
          await load();
          setPhase("checkout");
          return;
        }
      } catch {
        /* keep waiting */
      }
      if (tries === 20) setConfirmNote("This is taking longer than usual. You'll get an email as soon as your plan is ready, so it's safe to close this page.");
      if (!stop) timer = window.setTimeout(tick, tries < 10 ? 2000 : 5000);
    };
    let timer = window.setTimeout(tick, 1500);
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [phase, id, load]);

  useEffect(() => {
    if (phase === "done") tell("pv:success");
  }, [phase, tell]);

  // Announce the new step to screen readers.
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [step]);

  const choose = (t: number) => {
    if (t === tenure) return;
    setTenure(t);
    setAgreed(false); // a different plan is a different agreement
    setLoadingPlan(true);
    void load(t);
  };

  const close = () => {
    const back = data?.session.returnUrl;
    if (framed) {
      window.parent.postMessage({ type: "pv:close" }, returnOrigin || "*");
    } else if (back) window.location.href = back;
    else window.history.back();
  };

  const setField = (k: keyof Details, v: string) => {
    setDetails((d) => ({ ...d, [k]: v }));
    setFieldErrors((e) => ({ ...e, [k]: undefined }));
  };

  /** Errors the buyer can act on, in plain words; a closed checkout reloads into its own screen. */
  const fail = async (e: unknown) => {
    const err = e as ApiError;
    if (err.status === 410 || err.status === 423) {
      setCodeSent(null);
      setNotice(null);
      await load();
      setError(err.message);
      return;
    }
    if (err.code === "agreement_changed" || err.code === "plan_unavailable") {
      setCodeSent(null);
      setAgreed(false);
      setStep(0);
      await load();
    }
    if (err.code === "invalid_input") {
      const fe = err.fieldErrors as Partial<Record<keyof Details, string>>;
      if (Object.keys(fe).length) {
        setFieldErrors(fe);
        return;
      }
    }
    setNotice(err.message);
  };

  /** Send the buyer to pay: Paystack's pop-up when we can, otherwise its page (or the test page). */
  const pay = async (token: string) => {
    if (!data?.agreement) return;
    const started = await api<PayStarted>(`/v1/checkout/sessions/${encodeURIComponent(id)}/pay`, {
      body: { agreementHash: data.agreement.hash, autopay: true },
      headers: { "X-Checkout-Token": token },
    });
    writeSaved(id, { reference: started.reference });
    setConfirmNote(null);
    if (started.mock || !started.accessCode) {
      window.location.href = started.authorizationUrl;
      return;
    }
    try {
      const Pop = await loadPaystack();
      new Pop().resumeTransaction(started.accessCode, {
        onSuccess: () => setPhase("confirming"),
        onCancel: () => {
          setBusy(false);
          setNotice("Payment was cancelled. You can try again.");
        },
      });
    } catch {
      window.location.href = started.authorizationUrl;
    }
  };

  const agreeAndPay = async () => {
    if (!data?.agreement || !tenure) return;
    const errs = checkDetails(details);
    setFieldErrors(errs);
    if (Object.keys(errs).length) return;
    setNotice(null);
    setBusy(true);
    const clean: Details = { firstName: details.firstName.trim(), lastName: details.lastName.trim(), email: details.email.trim().toLowerCase(), phone: details.phone.trim() };
    writeSaved(id, { details: clean });
    try {
      // Already confirmed this email in this tab (e.g. coming back from a cancelled payment)?
      const saved = readSaved(id);
      if (saved.token && saved.tokenEmail === clean.email && (data.session.status === "VERIFIED" || data.session.status === "PAYMENT_PENDING")) {
        try {
          await pay(saved.token);
          return;
        } catch (e) {
          if ((e as ApiError).code !== "not_verified") throw e;
        }
      }
      const sent = await api<CodeSent>(`/v1/checkout/sessions/${encodeURIComponent(id)}/start`, {
        body: { tenure, agreementHash: data.agreement.hash, ...clean },
      });
      setCodeSent(sent);
      setBusy(false);
    } catch (e) {
      setBusy(false);
      await fail(e);
    }
  };

  const verify = async (code: string) => {
    const res = await api<{ token: string }>(`/v1/checkout/sessions/${encodeURIComponent(id)}/verify`, { body: { code } });
    writeSaved(id, { token: res.token, tokenEmail: details.email.trim().toLowerCase() });
    await pay(res.token);
  };

  const resend = async () => {
    const sent = await api<CodeSent>(`/v1/checkout/sessions/${encodeURIComponent(id)}/resend`, { body: {} });
    setCodeSent(sent);
  };

  if (error) {
    return (
      <Shell onClose={close} store={data?.store.name}>
        <div className="pv-co-state">
          <i className="fa-regular fa-circle-exclamation"></i>
          <h3>This checkout can&apos;t continue</h3>
          <p>{error}</p>
          {data && (
            <button type="button" className="btn-main" onClick={close}>
              Back to {data.store.name}
            </button>
          )}
        </div>
      </Shell>
    );
  }
  if (!data) {
    return (
      <Shell onClose={close}>
        <div className="pv-co-state">
          <i className="fa-regular fa-spinner fa-spin"></i>
          <p>Loading your plan...</p>
        </div>
      </Shell>
    );
  }

  const { session: s, store, terms } = data;
  const m = (v: Minor) => moneyExact(v, s.currency);
  const plan = data.plans.find((p) => p.tenure === tenure) ?? null;
  const test = s.mode === "test";

  if (phase === "done") {
    return (
      <Shell onClose={close} store={store.name} test={test}>
        <div className="pv-co-state">
          <i className="fa-regular fa-circle-check"></i>
          <h3>You&apos;re all set</h3>
          <p>
            Your plan for {s.itemName} is active. We&apos;ve emailed your receipt and payment dates{details.email ? ` to ${details.email}` : ""}.
          </p>
          <button type="button" className="btn-main" onClick={close}>
            Back to {store.name}
          </button>
        </div>
      </Shell>
    );
  }

  if (phase === "confirming") {
    return (
      <Shell onClose={close} store={store.name} test={test}>
        <div className="pv-co-state">
          <i className="fa-regular fa-spinner fa-spin"></i>
          <h3>Confirming your payment</h3>
          <p>{confirmNote ?? "This usually takes a few seconds. You'll also get an email once your plan is set up."}</p>
        </div>
      </Shell>
    );
  }

  if (s.status === "EXPIRED" || !data.plans.length || !plan) {
    return (
      <Shell onClose={close} store={store.name} test={test}>
        <div className="pv-co-state">
          <i className="fa-regular fa-clock"></i>
          <h3>This checkout has expired</h3>
          <p>Go back to the store and press &quot;Pay in installments&quot; again.</p>
          <button type="button" className="btn-main" onClick={close}>Back to {store.name}</button>
        </div>
      </Shell>
    );
  }

  const rest = plan.schedule.slice(1);
  const last = rest[rest.length - 1];
  const longest = Math.max(...data.plans.map((p) => p.tenure));

  return (
    <Shell
      onClose={close}
      store={store.name}
      test={test}
      stepLabel={`Step ${step + 1} of 2 · ${STEP_TITLES[step]}`}
      headingRef={headingRef}
      footer={
        <>
          {step === 1 && (
            <button type="button" className="pv-co-back" onClick={() => setStep(0)} aria-label="Back to plans" disabled={busy}>
              <i className="fa-regular fa-arrow-left"></i>
            </button>
          )}
          {step === 0 ? (
            <button type="button" className="btn-main pv-co-next-btn" disabled={loadingPlan} onClick={() => setStep(1)}>
              Continue <i className="fa-regular fa-arrow-right ms-2"></i>
            </button>
          ) : (
            <button type="button" className="btn-main pv-co-next-btn" disabled={!agreed || loadingPlan || busy || !data.agreement} onClick={() => void agreeAndPay()}>
              {busy ? <i className="fa-regular fa-spinner fa-spin"></i> : `Agree and pay ${m(plan.firstChargeKobo)}`}
            </button>
          )}
        </>
      }
    >
      {step === 0 && (
        <>
          <div className="pv-co-item">
            <Thumb src={s.itemImageUrl} />
            <div>
              <b>{s.itemName}</b>
              <span>{m(s.priceKobo)}</span>
            </div>
          </div>
          <div className="pv-co-plans" role="radiogroup" aria-label="Plan length">
            {data.plans.map((p) => {
              const on = p.tenure === tenure;
              return (
                <button key={p.tenure} type="button" role="radio" aria-checked={on} className={on ? "active" : undefined} onClick={() => choose(p.tenure)}>
                  <span className="pv-co-radio"></span>
                  <span className="pv-co-plan-main">
                    <b>
                      {m(p.monthlyChargeKobo)}
                      <small>/mo</small>
                    </b>
                    <span>
                      {p.tenure} months · {p.markupBps ? `${pct(p.markupBps)} added` : "nothing added"}
                    </span>
                  </span>
                  <span className="pv-co-plan-total">
                    {data.plans.length > 1 && p.tenure === longest && <em className="pv-co-tag">Lowest monthly</em>}
                    <span>
                      Total <b>{m(p.customerTotalKobo)}</b>
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="pv-co-glance">
            <div>
              <span>Pay today</span>
              <b className="pv-co-hl">{m(plan.firstChargeKobo)}</b>
            </div>
            <div>
              <span>Then monthly</span>
              <b>
                {rest.length} × {m(plan.monthlyChargeKobo)}
              </b>
            </div>
            <div>
              <span>Last payment</span>
              <b>{last ? shortDate(last.dueDate) : "Today"}</b>
            </div>
          </div>
          <button type="button" className="pv-co-link" onClick={() => setPopup("schedule")}>
            <i className="fa-regular fa-calendar me-1"></i> See all {plan.tenure} payment dates
          </button>
        </>
      )}

      {step === 1 && (
        <>
          <div className="pv-co-mini">
            <Thumb src={s.itemImageUrl} small />
            <div>
              <b>{s.itemName}</b>
              <span>
                {plan.tenure} × {m(plan.monthlyChargeKobo)} · total {m(plan.customerTotalKobo)}
              </span>
            </div>
            <button type="button" className="pv-co-link inline ms-auto" onClick={() => setStep(0)}>
              Change
            </button>
          </div>

          {notice && (
            <p className="pv-co-notice" role="alert">
              <i className="fa-regular fa-circle-info"></i> {notice}
            </p>
          )}

          <div className="pv-co-form">
            <div className="pv-co-row">
              <Field label="First name" name="given-name" value={details.firstName} error={fieldErrors.firstName} onChange={(v) => setField("firstName", v)} />
              <Field label="Last name" name="family-name" value={details.lastName} error={fieldErrors.lastName} onChange={(v) => setField("lastName", v)} />
            </div>
            <Field label="Email" name="email" type="email" value={details.email} error={fieldErrors.email} onChange={(v) => setField("email", v)} hint="We send a code here" />
            <Field label="Phone" name="tel" type="tel" value={details.phone} error={fieldErrors.phone} onChange={(v) => setField("phone", v)} placeholder="0803 123 4567" />
          </div>

          <ul className="pv-co-points">
            <li>
              <i className="fa-regular fa-arrows-rotate"></i>
              <span>Monthly payments are charged automatically to the card you pay with today.</span>
            </li>
            <li>
              <i className="fa-regular fa-triangle-exclamation warn"></i>
              <span>
                {Number(terms.lateFeeKobo) > 0 ? `Late payments cost ${m(terms.lateFeeKobo)}. ` : "No late fees. "}
                {terms.graceDays > 0 ? `After ${terms.graceDays} days unpaid, the store may cancel the plan.` : "A missed payment may cancel the plan."}
              </span>
            </li>
            <li>
              <i className="fa-regular fa-box-open"></i>
              <span>
                {RELEASE[store.releasePolicy] ?? RELEASE.MERCHANT_DECIDES}
                {terms.earlyPayoffDiscountBps > 0 && ` Pay off early and get ${pct(terms.earlyPayoffDiscountBps)} off.`}
              </span>
            </li>
          </ul>

          <label className={`pv-co-agree${agreed ? " on" : ""}`}>
            <input type="checkbox" checked={agreed} disabled={!data.agreement || loadingPlan} onChange={(e) => setAgreed(e.target.checked)} />
            <span>
              I agree to the{" "}
              <button
                type="button"
                className="pv-co-link inline"
                onClick={(e) => {
                  e.preventDefault();
                  setPopup("agreement");
                }}
              >
                installment agreement
              </button>{" "}
              with {store.name} and allow the automatic payments.
            </span>
          </label>
        </>
      )}

      {codeSent && (
        <CodePopup
          sent={codeSent}
          test={test}
          onClose={() => {
            setCodeSent(null);
            setBusy(false);
          }}
          onVerify={verify}
          onResend={resend}
          onFail={fail}
        />
      )}

      {popup === "schedule" && (
        <Popup title={`Your ${plan.tenure} payments`} onClose={() => setPopup(null)}>
          <ol className="pv-co-schedule">
            {plan.schedule.map((l) => (
              <li key={l.sequence} className={l.sequence === 1 ? "today" : undefined}>
                <span>{l.sequence === 1 ? "Today" : shortDate(l.dueDate)}</span>
                <b>{m(l.chargeKobo)}</b>
              </li>
            ))}
          </ol>
          <p className="pv-co-popup-note">
            Total {m(plan.customerTotalKobo)}: the {m(s.priceKobo)} price plus {m(minus(plan.customerTotalKobo, s.priceKobo))} added by {store.name}.
          </p>
        </Popup>
      )}

      {popup === "agreement" && data.agreement && (
        <Popup
          title={`Installment agreement with ${store.name}`}
          onClose={() => setPopup(null)}
          action={
            <button
              type="button"
              className="btn-main w-100"
              onClick={() => {
                setAgreed(true);
                setPopup(null);
              }}
            >
              I agree
            </button>
          }
        >
          <AgreementView agreement={data.agreement} />
        </Popup>
      )}
    </Shell>
  );
}

function Field({
  label,
  name,
  value,
  onChange,
  error,
  type = "text",
  hint,
  placeholder,
}: {
  label: string;
  name: string;
  value: string;
  onChange: (v: string) => void;
  error?: string;
  type?: string;
  hint?: string;
  placeholder?: string;
}) {
  const fid = `pv-co-${name}`;
  return (
    <div className={`pv-co-field${error ? " bad" : ""}`}>
      <label htmlFor={fid}>
        {label}
        {hint && !error && <small> · {hint}</small>}
      </label>
      <input
        id={fid}
        type={type}
        autoComplete={name}
        inputMode={type === "tel" ? "tel" : type === "email" ? "email" : undefined}
        value={value}
        placeholder={placeholder}
        aria-invalid={Boolean(error)}
        onChange={(e) => onChange(e.target.value)}
      />
      {error && <small className="pv-co-err">{error}</small>}
    </div>
  );
}

/** The emailed code: 6 digits, a resend timer, and the code itself in test mode. */
function CodePopup({
  sent,
  test,
  onClose,
  onVerify,
  onResend,
  onFail,
}: {
  sent: CodeSent;
  test: boolean;
  onClose: () => void;
  onVerify: (code: string) => Promise<void>;
  onResend: () => Promise<void>;
  onFail: (e: unknown) => Promise<void>;
}) {
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(sent.resendAfter);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a new code restarts the timer
    setWait(sent.resendAfter);
    const t = window.setInterval(() => setWait((w) => (w > 0 ? w - 1 : 0)), 1000);
    return () => window.clearInterval(t);
  }, [sent]);

  const submit = async (value = code) => {
    if (value.length !== 6 || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await onVerify(value);
    } catch (e) {
      const ae = e as ApiError;
      setBusy(false);
      setCode("");
      // back to the box for another try (after React re-enables it)
      window.setTimeout(() => input.current?.focus(), 0);
      if (ae.code === "code_wrong" || ae.code === "code_expired") setErr(ae.message);
      else await onFail(e);
    }
  };

  return (
    <Popup title="Check your email" onClose={onClose}>
      <p className="pv-co-code-lead">
        We sent a 6-digit code to <b>{sent.sentTo}</b>. Enter it to confirm it&apos;s you.
      </p>
      <input
        ref={input}
        className={`pv-co-code${err ? " bad" : ""}`}
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        aria-label="6-digit code"
        value={code}
        disabled={busy}
        autoFocus
        onChange={(e) => {
          const v = e.target.value.replace(/\D/g, "").slice(0, 6);
          setCode(v);
          setErr(null);
          if (v.length === 6) void submit(v);
        }}
      />
      {err && <p className="pv-co-err center">{err}</p>}
      {test && sent.testCode && (
        <p className="pv-co-testcode">
          Test mode: your code is <b>{sent.testCode}</b>
        </p>
      )}
      <button type="button" className="btn-main w-100 pv-co-code-btn" disabled={code.length !== 6 || busy} onClick={() => void submit()}>
        {busy ? <i className="fa-regular fa-spinner fa-spin"></i> : "Confirm and pay"}
      </button>
      <p className="pv-co-resend">
        {wait > 0 ? (
          <>Didn&apos;t get it? Send again in {wait}s</>
        ) : (
          <button
            type="button"
            className="pv-co-link inline"
            onClick={async () => {
              setErr(null);
              try {
                await onResend();
              } catch (e) {
                setErr((e as ApiError).message);
              }
            }}
          >
            Send a new code
          </button>
        )}
      </p>
    </Popup>
  );
}

function Thumb({ src, small }: { src: string | null; small?: boolean }) {
  const cls = `pv-co-thumb${small ? " sm" : ""}`;
  return src ? <img className={cls} src={src} alt="" /> : <span className={`${cls} pv-co-ph`}><i className="fa-regular fa-box"></i></span>;
}

/** A pop-up over the checkout card: Esc or the backdrop closes it. */
function Popup({ title, children, onClose, action }: { title: string; children: React.ReactNode; onClose: () => void; action?: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div className="pv-co-popup" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="pv-co-popup-card" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}>
        <div className="pv-co-popup-head">
          <b>{title}</b>
          <button type="button" className="pv-co-close sm" aria-label="Close" onClick={onClose}>
            <i className="fa-regular fa-xmark"></i>
          </button>
        </div>
        <div className="pv-co-popup-body">{children}</div>
        {action && <div className="pv-co-popup-foot">{action}</div>}
      </div>
    </div>
  );
}

function Shell({
  children,
  onClose,
  store,
  test,
  stepLabel,
  footer,
  headingRef,
}: {
  children: React.ReactNode;
  onClose: () => void;
  store?: string;
  test?: boolean;
  stepLabel?: string;
  footer?: React.ReactNode;
  headingRef?: React.Ref<HTMLDivElement>;
}) {
  return (
    <div className="pv-co-wrap">
      <div className="pv-co-card">
        <div className="pv-co-head">
          <img src="/images/pv-icon.svg" alt="" width={28} height={28} />
          <div tabIndex={-1} ref={headingRef} className="pv-co-head-text">
            <b>
              {store ?? "PennyVault"}
              {test && <em className="pv-co-test">TEST</em>}
            </b>
            <span>{stepLabel ?? "Pay in installments with PennyVault"}</span>
          </div>
          <button type="button" className="pv-co-close" aria-label="Close" onClick={onClose}>
            <i className="fa-regular fa-xmark"></i>
          </button>
        </div>
        <div className="pv-co-body">{children}</div>
        {footer && (
          <div className="pv-co-foot">
            <div className="pv-co-actions">{footer}</div>
            <p>
              <i className="fa-regular fa-lock"></i> Secured by PennyVault · payments by Paystack
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
