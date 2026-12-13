"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { api, ApiError, type Agreement, type Minor } from "@/lib/api";
import { moneyExact } from "@/lib/money";
import AgreementView from "./agreement-view";

/*
 * The buyer's checkout, opened by the widget (overlay on the shop, or a new tab on phones).
 * Two short steps, so it fits without scrolling:
 *   1. Choose a plan   (all payment dates in a pop-up)
 *   2. Review & agree  (the key terms, consent; the full agreement in a pop-up)
 * Verifying the buyer and paying the first installment come next (M4).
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

interface CheckoutData {
  session: {
    id: string;
    status: "OPEN" | "VERIFIED" | "PAYMENT_PENDING" | "COMPLETED" | "EXPIRED";
    mode: "test" | "live";
    itemName: string;
    itemImageUrl: string | null;
    priceKobo: Minor;
    currency: string;
    priceFromPage: boolean;
    expiresAt: string;
    returnUrl: string | null;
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

const STEP_TITLES = ["Choose your plan", "Review and agree"] as const;

function safeOrigin(url: string): string | null {
  try {
    return new URL(url).origin;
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

export default function CheckoutView() {
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<CheckoutData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tenure, setTenure] = useState<number | null>(null);
  const [step, setStep] = useState<0 | 1>(0);
  const [agreed, setAgreed] = useState(false);
  const [popup, setPopup] = useState<"schedule" | "agreement" | null>(null);
  const [loadingPlan, setLoadingPlan] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [framed, setFramed] = useState(false);
  const headingRef = useRef<HTMLDivElement>(null);

  // Inside the shop's overlay the page is see-through, so the shop stays visible behind the card.
  useEffect(() => {
    const inFrame = window.self !== window.top;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- known only in the browser
    setFramed(inFrame);
    if (inFrame) document.documentElement.classList.add("pv-in-frame");
  }, []);

  // Tell the widget the checkout is up (it then hides its own fallback close button).
  const returnOrigin = data?.session.returnUrl ? safeOrigin(data.session.returnUrl) : null;
  useEffect(() => {
    if (framed && returnOrigin) window.parent.postMessage({ type: "pv:ready" }, returnOrigin);
  }, [framed, returnOrigin]);

  const load = useCallback(
    async (t?: number) => {
      try {
        const res = await api<CheckoutData>(`/v1/checkout/sessions/${encodeURIComponent(id)}${t ? `?tenure=${t}` : ""}`);
        setData(res);
        setTenure(res.tenure);
        setError(null);
      } catch (e) {
        setError((e as ApiError).status === 404 ? "This checkout link isn't valid." : (e as ApiError).message);
      } finally {
        setLoadingPlan(false);
      }
    },
    [id],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- first load
    void load();
  }, [load]);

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
      window.parent.postMessage({ type: "pv:close" }, (back && safeOrigin(back)) || "*");
    } else if (back) window.location.href = back;
    else window.history.back();
  };

  if (error) {
    return (
      <Shell onClose={close}>
        <div className="pv-co-state">
          <i className="fa-regular fa-link-slash"></i>
          <h3>Checkout not found</h3>
          <p>{error}</p>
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
  const first = rest[0];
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
            <button type="button" className="pv-co-back" onClick={() => setStep(0)} aria-label="Back to plans">
              <i className="fa-regular fa-arrow-left"></i>
            </button>
          )}
          {step === 0 ? (
            <button type="button" className="btn-main pv-co-next-btn" disabled={loadingPlan} onClick={() => setStep(1)}>
              Continue <i className="fa-regular fa-arrow-right ms-2"></i>
            </button>
          ) : (
            <button type="button" className="btn-main pv-co-next-btn" disabled={!agreed || loadingPlan || !data.agreement} onClick={() => setSubmitted(true)}>
              Agree and pay {m(plan.firstChargeKobo)}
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
          <dl className="pv-co-sum">
            <div>
              <dt>Item</dt>
              <dd>{s.itemName}</dd>
            </div>
            <div>
              <dt>Plan</dt>
              <dd>
                {plan.tenure} months · {m(plan.monthlyChargeKobo)}/mo
              </dd>
            </div>
            <div>
              <dt>Monthly from</dt>
              <dd>{first ? shortDate(first.dueDate) : "None"}</dd>
            </div>
            <div>
              <dt>Total ({pct(plan.markupBps)} added)</dt>
              <dd>{m(plan.customerTotalKobo)}</dd>
            </div>
            <div className="total">
              <dt>Pay today</dt>
              <dd>{m(plan.firstChargeKobo)}</dd>
            </div>
          </dl>

          <ul className="pv-co-points">
            <li>
              <i className="fa-regular fa-arrows-rotate"></i>
              <span>Monthly payments are charged automatically to the card you use today.</span>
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

      {submitted && (
        <Popup title="Next: confirm it's you, then pay" onClose={() => setSubmitted(false)}>
          <ol className="pv-co-todo">
            <li>
              <span>1</span>
              <div>
                <b>Confirm your email or phone</b>
                <small>A short code ties the plan to you.</small>
              </div>
            </li>
            <li>
              <span>2</span>
              <div>
                <b>Pay {m(plan.firstChargeKobo)} with Paystack</b>
                <small>Your card is saved for the monthly payments.</small>
              </div>
            </li>
          </ol>
          <p className="pv-co-building">
            <i className="fa-regular fa-person-digging"></i> These two steps are being built. This {test ? "test " : ""}checkout stops here.
          </p>
        </Popup>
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

function Thumb({ src }: { src: string | null }) {
  return src ? <img className="pv-co-thumb" src={src} alt="" /> : <span className="pv-co-thumb pv-co-ph"><i className="fa-regular fa-box"></i></span>;
}

/** A pop-up over the checkout card: Esc or the backdrop closes it. */
function Popup({ title, children, onClose, action }: { title: string; children: React.ReactNode; onClose: () => void; action?: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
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
