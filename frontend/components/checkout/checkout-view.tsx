"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { api, ApiError, type Agreement, type Minor } from "@/lib/api";
import { moneyExact } from "@/lib/money";
import AgreementView from "./agreement-view";

/*
 * The buyer's checkout, opened by the widget (overlay on the shop, or a new tab on phones).
 * A short journey, one decision per step:
 *   1. Plan       how many months, and what that costs
 *   2. Payments   every date and amount, and how they're collected
 *   3. Agreement  the key points in plain words, the full text, and consent
 *   4. Confirm    a last look before verifying and paying (verification and payment are M4)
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

const STEPS = ["Plan", "Payments", "Agreement", "Confirm"] as const;

function safeOrigin(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const LONG_DATE = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const shortDate = (iso: string) => DATE.format(new Date(`${iso}T00:00:00Z`));
const longDate = (iso: string) => LONG_DATE.format(new Date(`${iso}T00:00:00Z`));
const pct = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;
const minus = (a: Minor, b: Minor) => String(Number(a) - Number(b));

/** [3, 1] -> "3 days and 1 day" */
function days(list: number[], order: "asc" | "desc"): string {
  const sorted = [...list].sort((a, b) => (order === "asc" ? a - b : b - a)).map((d) => `${d} day${d === 1 ? "" : "s"}`);
  return sorted.length > 1 ? `${sorted.slice(0, -1).join(", ")} and ${sorted[sorted.length - 1]}` : (sorted[0] ?? "");
}

const RELEASE: Record<ReleasePolicy, { title: string; text: string }> = {
  ON_FIRST_PAYMENT: { title: "You get it after today's payment", text: "The store gives you the item once your first payment goes through. You keep paying the rest monthly." },
  ON_FULL_PAYMENT: { title: "You get it after your last payment", text: "The store keeps the item for you and hands it over once every payment is made." },
  MERCHANT_DECIDES: { title: "The store will tell you when", text: "The store decides when you can collect the item. Ask them before you pay if you're not sure." },
};

export default function CheckoutView() {
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<CheckoutData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tenure, setTenure] = useState<number | null>(null);
  const [step, setStep] = useState(0);
  const [agreed, setAgreed] = useState(false);
  const [fullText, setFullText] = useState(false);
  const [loadingPlan, setLoadingPlan] = useState(false);
  const [framed, setFramed] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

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

  // Each step starts at the top, with its heading announced to screen readers.
  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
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
  const cur = s.currency;
  const m = (v: Minor) => moneyExact(v, cur);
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

  const today = plan.schedule[0];
  const rest = plan.schedule.slice(1);
  const added = minus(plan.customerTotalKobo, s.priceKobo);
  const shortest = Math.min(...data.plans.map((p) => p.tenure));
  const longest = Math.max(...data.plans.map((p) => p.tenure));
  const release = RELEASE[store.releasePolicy] ?? RELEASE.MERCHANT_DECIDES;

  const next = () => setStep((n) => Math.min(n + 1, STEPS.length - 1));
  const back = () => setStep((n) => Math.max(n - 1, 0));

  const footer = (() => {
    switch (step) {
      case 0:
        return { label: `Continue with ${plan.tenure} months`, onClick: next, disabled: loadingPlan };
      case 1:
        return { label: "Continue", onClick: next, disabled: false };
      case 2:
        return { label: "I agree, continue", onClick: next, disabled: !agreed || loadingPlan || !data.agreement };
      default:
        return { label: `Pay ${m(plan.firstChargeKobo)} today`, onClick: () => undefined, disabled: true };
    }
  })();

  return (
    <Shell
      onClose={close}
      store={store.name}
      test={test}
      bodyRef={bodyRef}
      progress={
        <div className="pv-co-steps" aria-label={`Step ${step + 1} of ${STEPS.length}: ${STEPS[step]}`}>
          {STEPS.map((label, i) => (
            <button
              key={label}
              type="button"
              className={i === step ? "now" : i < step ? "done" : undefined}
              disabled={i > step}
              aria-current={i === step ? "step" : undefined}
              onClick={() => i < step && setStep(i)}
            >
              <span className="pv-co-step-dot">{i < step ? <i className="fa-regular fa-check"></i> : i + 1}</span>
              <span className="pv-co-step-label">{label}</span>
            </button>
          ))}
        </div>
      }
      footer={
        <>
          {step > 0 && (
            <button type="button" className="pv-co-back" onClick={back}>
              <i className="fa-regular fa-arrow-left"></i> Back
            </button>
          )}
          <button type="button" className="btn-main pv-co-next-btn" disabled={footer.disabled} onClick={footer.onClick}>
            {footer.label}
            {step < 3 && <i className="fa-regular fa-arrow-right ms-2"></i>}
          </button>
        </>
      }
    >
      {step > 0 && (
        <div className="pv-co-mini">
          <Thumb src={s.itemImageUrl} small />
          <div>
            <b>{s.itemName}</b>
            <span>
              {m(plan.monthlyChargeKobo)}/month · {plan.tenure} months
            </span>
          </div>
          {step > 1 && (
            <button type="button" className="pv-co-link ms-auto" onClick={() => setStep(0)}>
              Change
            </button>
          )}
        </div>
      )}

      {/* ---------------------------------------------------------------- 1. plan */}
      {step === 0 && (
        <section>
          <div className="pv-co-item">
            <Thumb src={s.itemImageUrl} />
            <div>
              <span className="pv-co-kicker">You&apos;re buying</span>
              <b>{s.itemName}</b>
              <span className="pv-co-price">{m(s.priceKobo)}</span>
            </div>
          </div>

          <h2 className="pv-co-title" tabIndex={-1} ref={headingRef}>
            How would you like to pay?
          </h2>
          <p className="pv-co-lead">Pick the number of months. You pay the first part today and the rest is taken automatically each month.</p>

          <div className="pv-co-plans" role="radiogroup" aria-label="Plan length">
            {data.plans.map((p) => {
              const on = p.tenure === tenure;
              const extra = minus(p.customerTotalKobo, s.priceKobo);
              return (
                <button key={p.tenure} type="button" role="radio" aria-checked={on} className={on ? "active" : undefined} onClick={() => choose(p.tenure)}>
                  <span className="pv-co-radio"></span>
                  <span className="pv-co-plan-main">
                    <span className="pv-co-plan-top">
                      <b>{p.tenure} months</b>
                      {data.plans.length > 1 && p.tenure === longest && <em className="pv-co-tag">Lowest monthly</em>}
                      {data.plans.length > 1 && p.tenure === shortest && <em className="pv-co-tag green">Least extra cost</em>}
                    </span>
                    <span className="pv-co-plan-amount">
                      {m(p.monthlyChargeKobo)}
                      <small>/month</small>
                    </span>
                    <span className="pv-co-plan-detail">
                      {m(p.firstChargeKobo)} today, then {p.tenure - 1} × {m(p.monthlyChargeKobo)}
                    </span>
                    <span className="pv-co-plan-cost">
                      <span>
                        Extra cost <b>{Number(extra) > 0 ? `${m(extra)} (${pct(p.markupBps)})` : "None"}</b>
                      </span>
                      <span>
                        Total <b>{m(p.customerTotalKobo)}</b>
                      </span>
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="pv-co-callout">
            <i className="fa-regular fa-box-open"></i>
            <div>
              <b>{release.title}</b>
              <span>{release.text}</span>
            </div>
          </div>
        </section>
      )}

      {/* ---------------------------------------------------------------- 2. payments */}
      {step === 1 && (
        <section>
          <h2 className="pv-co-title" tabIndex={-1} ref={headingRef}>
            Your payment schedule
          </h2>
          <p className="pv-co-lead">
            {plan.tenure} payments, one today and one each month until {shortDate(plan.schedule[plan.schedule.length - 1].dueDate)}.
          </p>

          <dl className="pv-co-sum">
            <div>
              <dt>Item price</dt>
              <dd>{m(s.priceKobo)}</dd>
            </div>
            <div>
              <dt>
                Added by {store.name} for {plan.tenure} months{plan.markupBps ? ` (${pct(plan.markupBps)})` : ""}
              </dt>
              <dd>{Number(added) > 0 ? `+ ${m(added)}` : m("0")}</dd>
            </div>
            <div className="total">
              <dt>Total you pay</dt>
              <dd>{m(plan.customerTotalKobo)}</dd>
            </div>
          </dl>

          <ol className="pv-co-timeline">
            <li className="today">
              <span className="pv-co-tl-dot"></span>
              <span className="pv-co-tl-when">
                <b>Today</b>
                <small>Payment 1 of {plan.tenure} · you pay now</small>
              </span>
              <b className="pv-co-tl-amt">{m(today.chargeKobo)}</b>
            </li>
            {rest.map((l) => (
              <li key={l.sequence}>
                <span className="pv-co-tl-dot"></span>
                <span className="pv-co-tl-when">
                  <b>{longDate(l.dueDate)}</b>
                  <small>
                    Payment {l.sequence} of {plan.tenure} · automatic
                  </small>
                </span>
                <b className="pv-co-tl-amt">{m(l.chargeKobo)}</b>
              </li>
            ))}
          </ol>

          <div className="pv-co-facts">
            <div>
              <i className="fa-regular fa-credit-card"></i>
              <span>Later payments are charged to the card or account you pay with today.</span>
            </div>
            {terms.reminderDaysBefore.length > 0 && (
              <div>
                <i className="fa-regular fa-bell"></i>
                <span>We email you {days(terms.reminderDaysBefore, "desc")} before each payment.</span>
              </div>
            )}
            <div>
              <i className="fa-regular fa-hand-holding-dollar"></i>
              <span>
                You can pay ahead or settle everything early at any time
                {terms.earlyPayoffDiscountBps > 0 ? `, and get ${pct(terms.earlyPayoffDiscountBps)} off what's left` : ""}.
              </span>
            </div>
          </div>
        </section>
      )}

      {/* ---------------------------------------------------------------- 3. agreement */}
      {step === 2 && (
        <section>
          <h2 className="pv-co-title" tabIndex={-1} ref={headingRef}>
            Before you agree
          </h2>
          <p className="pv-co-lead">The main points of your agreement with {store.name}, in plain words.</p>

          <ul className="pv-co-points">
            <li>
              <i className="fa-regular fa-arrows-rotate"></i>
              <div>
                <b>Payments are automatic</b>
                <span>
                  {rest.length} more payments of about {m(plan.monthlyChargeKobo)} are taken on their due dates.
                  {terms.retryDays.length > 0 && ` If one fails, we try again ${days(terms.retryDays, "asc")} later and let you know.`}
                </span>
              </div>
            </li>
            <li className="warn">
              <i className="fa-regular fa-triangle-exclamation"></i>
              <div>
                <b>If you pay late</b>
                <span>
                  {Number(terms.lateFeeKobo) > 0 ? `A ${m(terms.lateFeeKobo)} late fee is added to a missed payment. ` : "There's no late fee. "}
                  {terms.graceDays > 0
                    ? `If a payment is still unpaid ${terms.graceDays} days after its date, the store may cancel the plan.`
                    : "If a payment is missed, the store may cancel the plan."}
                </span>
              </div>
            </li>
            <li>
              <i className="fa-regular fa-box-open"></i>
              <div>
                <b>{release.title}</b>
                <span>{release.text}</span>
              </div>
            </li>
            <li>
              <i className="fa-regular fa-forward"></i>
              <div>
                <b>Paying early</b>
                <span>
                  Settle the balance any time
                  {terms.earlyPayoffDiscountBps > 0 ? ` and ${store.name} takes ${pct(terms.earlyPayoffDiscountBps)} off what's left.` : " at no extra cost."}
                </span>
              </div>
            </li>
            <li>
              <i className="fa-regular fa-rotate-left"></i>
              <div>
                <b>Returns and refunds</b>
                <span>
                  Handled by {store.name}
                  {terms.hasStoreTerms ? ", under its own terms" : ""}. Contact them at {store.contact}.
                </span>
              </div>
            </li>
            <li>
              <i className="fa-regular fa-shield-check"></i>
              <div>
                <b>Who you&apos;re dealing with</b>
                <span>
                  {store.name} sells the item and offers this plan. PennyVault runs the payments; it isn&apos;t the seller and isn&apos;t lending you money.
                </span>
              </div>
            </li>
          </ul>

          {data.agreement && (
            <div className="pv-co-terms">
              <button type="button" className="pv-co-terms-toggle" aria-expanded={fullText} onClick={() => setFullText((v) => !v)}>
                <i className="fa-regular fa-file-contract"></i> {fullText ? "Hide the full agreement" : "Read the full agreement"}
                <i className={`fa-regular fa-chevron-${fullText ? "up" : "down"} ms-auto`}></i>
              </button>
              {fullText && (
                <div className="pv-co-terms-body" tabIndex={0}>
                  <AgreementView agreement={data.agreement} />
                </div>
              )}
            </div>
          )}

          <label className={`pv-co-agree${agreed ? " on" : ""}`}>
            <input type="checkbox" checked={agreed} disabled={!data.agreement || loadingPlan} onChange={(e) => setAgreed(e.target.checked)} />
            <span>{data.agreement?.consent}</span>
          </label>
        </section>
      )}

      {/* ---------------------------------------------------------------- 4. confirm */}
      {step === 3 && (
        <section>
          <h2 className="pv-co-title" tabIndex={-1} ref={headingRef}>
            Check and confirm
          </h2>
          <p className="pv-co-lead">Here&apos;s everything in one place.</p>

          <dl className="pv-co-sum">
            <div>
              <dt>Item</dt>
              <dd>{s.itemName}</dd>
            </div>
            <div>
              <dt>Plan</dt>
              <dd>
                {plan.tenure} months · {m(plan.monthlyChargeKobo)}/month
              </dd>
            </div>
            <div>
              <dt>Next payment</dt>
              <dd>{rest[0] ? `${m(rest[0].chargeKobo)} on ${shortDate(rest[0].dueDate)}` : "None"}</dd>
            </div>
            <div>
              <dt>Total</dt>
              <dd>{m(plan.customerTotalKobo)}</dd>
            </div>
            <div className="total">
              <dt>Pay today</dt>
              <dd>{m(plan.firstChargeKobo)}</dd>
            </div>
          </dl>

          <ol className="pv-co-todo">
            <li>
              <span>1</span>
              <div>
                <b>Confirm your email or phone</b>
                <small>We send a short code so the plan is tied to you.</small>
              </div>
            </li>
            <li>
              <span>2</span>
              <div>
                <b>Pay {m(plan.firstChargeKobo)} securely</b>
                <small>By card or bank through Paystack. Your card is saved for the monthly payments.</small>
              </div>
            </li>
          </ol>

          <div className="pv-co-building">
            <i className="fa-regular fa-person-digging"></i>
            <span>Verification and payment are being built. This {test ? "test " : ""}checkout stops here.</span>
          </div>
        </section>
      )}
    </Shell>
  );
}

function Thumb({ src, small }: { src: string | null; small?: boolean }) {
  const cls = `pv-co-thumb${small ? " sm" : ""}`;
  return src ? <img className={cls} src={src} alt="" /> : <span className={`${cls} pv-co-ph`}><i className="fa-regular fa-box"></i></span>;
}

function Shell({
  children,
  onClose,
  store,
  test,
  progress,
  footer,
  bodyRef,
}: {
  children: React.ReactNode;
  onClose: () => void;
  store?: string;
  test?: boolean;
  progress?: React.ReactNode;
  footer?: React.ReactNode;
  bodyRef?: React.Ref<HTMLDivElement>;
}) {
  return (
    <div className="pv-co-wrap">
      <div className="pv-co-card">
        <div className="pv-co-head">
          <img src="/images/pv-icon.svg" alt="" width={28} height={28} />
          <div>
            <b>{store ?? "PennyVault"}</b>
            <span>Pay in installments with PennyVault{test && <em className="pv-co-test">TEST</em>}</span>
          </div>
          <button type="button" className="pv-co-close" aria-label="Close" onClick={onClose}>
            <i className="fa-regular fa-xmark"></i>
          </button>
        </div>
        {progress}
        <div className="pv-co-body" ref={bodyRef}>
          {children}
        </div>
        {footer && (
          <div className="pv-co-foot">
            <div className="pv-co-actions">{footer}</div>
            <p>
              <i className="fa-regular fa-lock"></i> Payments by Paystack. PennyVault never sees your full card number.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
