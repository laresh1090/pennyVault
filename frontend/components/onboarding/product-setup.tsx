"use client";

import { currencySymbol } from "@/lib/money";

/*
 * The per-product setup steps of the onboarding wizard. Each product has:
 *   - a form state type and its defaults
 *   - validate(): which fields are missing (keys match the inputs)
 *   - toPayload(): the body for its PUT endpoint
 *   - a pane component (controlled: value + onChange + invalid/errors)
 * Styling is the template's form system (.d-field, .d-input, .pv-choices).
 */

type Invalid = Record<string, boolean>;
type Errors = Record<string, string>;

function FieldError({ errors, k }: { errors: Errors; k: string }) {
  return errors[k] ? <div className="pv-field-error">{errors[k]}</div> : null;
}

/** Single-choice tiles (.pv-choices) */
function Choices<T extends string | number>({
  options,
  value,
  onChange,
  invalid,
  compact,
}: {
  options: { v: T; label: string; icon: string }[];
  value: T;
  onChange: (v: T) => void;
  invalid?: boolean;
  /** for half-width columns: one column per option, icon beside the text */
  compact?: boolean;
}) {
  return (
    <div
      className={`pv-choices${compact ? " pv-choices-compact" : ""}${invalid ? " is-invalid" : ""}`}
      style={compact ? ({ "--n": options.length } as React.CSSProperties) : undefined}
    >
      {options.map((o) => (
        <button key={String(o.v)} type="button" className={value === o.v ? "active" : undefined} aria-pressed={value === o.v} onClick={() => onChange(o.v)}>
          <i className={`fa-regular ${o.icon}`}></i>
          {o.label}
        </button>
      ))}
    </div>
  );
}

const pct = (s: string) => Number(s.replace(/[^0-9.]/g, ""));
const toBps = (s: string) => Math.round(pct(s) * 100);

// ==================================================================== INSTALLMENTS

export type Release = "ON_FIRST_PAYMENT" | "ON_FULL_PAYMENT" | "MERCHANT_DECIDES";

export interface InstallmentsForm {
  tenures: number[];
  markup: Record<string, string>; // "3" -> "5" (percent)
  minFirstPct: number;
  feePaidBy: "MERCHANT" | "CUSTOMER";
  release: Release;
}

export const TENURE_OPTIONS = [2, 3, 4, 5, 6, 9, 12];

export const installmentsDefaults = (): InstallmentsForm => ({
  tenures: [3, 4, 5, 6],
  markup: {},
  minFirstPct: 0,
  feePaidBy: "MERCHANT",
  release: "ON_FULL_PAYMENT",
});

export function validateInstallments(f: InstallmentsForm): Invalid {
  return {
    tenures: f.tenures.length === 0,
    markup: Object.entries(f.markup).some(([t, v]) => f.tenures.includes(+t) && v.trim() !== "" && !(pct(v) >= 0 && pct(v) <= 50)),
  };
}

export const installmentsPayload = (f: InstallmentsForm) => ({
  allowedTenures: f.tenures,
  markupBpsByTenure: Object.fromEntries(f.tenures.map((t) => [String(t), f.markup[t]?.trim() ? toBps(f.markup[t]) : 0])),
  minFirstPaymentBps: f.minFirstPct * 100,
  feePaidBy: f.feePaidBy,
  releasePolicy: f.release,
});

/** Saved rules (GET /v1/merchant/rules) back into the form, for editing in Settings. */
export function installmentsFromRules(r: {
  allowedTenures: number[];
  markupBpsByTenure: Record<string, number>;
  minFirstPaymentBps: number;
  feePaidBy: "MERCHANT" | "CUSTOMER";
  releasePolicy: Release;
}): InstallmentsForm {
  return {
    tenures: [...r.allowedTenures].sort((a, b) => a - b),
    markup: Object.fromEntries(
      Object.entries(r.markupBpsByTenure ?? {})
        .filter(([, bps]) => bps > 0)
        .map(([t, bps]) => [t, String(bps / 100)]),
    ),
    minFirstPct: Math.round(r.minFirstPaymentBps / 100),
    feePaidBy: r.feePaidBy,
    release: r.releasePolicy,
  };
}

export function InstallmentsSetup({
  value: f,
  onChange,
  invalid,
  errors,
  laterHint = true,
}: {
  value: InstallmentsForm;
  onChange: (f: InstallmentsForm) => void;
  invalid: Invalid;
  errors: Errors;
  /** show "You can change all of this later in Settings" (not when already in Settings) */
  laterHint?: boolean;
}) {
  const set = <K extends keyof InstallmentsForm>(k: K, v: InstallmentsForm[K]) => onChange({ ...f, [k]: v });
  const toggleTenure = (t: number) =>
    set("tenures", f.tenures.includes(t) ? f.tenures.filter((x) => x !== t) : [...f.tenures, t].sort((a, b) => a - b));

  return (
    <div className="row g-3">
      <div className="col-12 d-field" data-field="tenures">
        <label>Plan lengths customers can choose</label>
        <div className={`pv-choices${invalid.tenures ? " is-invalid" : ""}`}>
          {TENURE_OPTIONS.map((t) => (
            <button key={t} type="button" className={f.tenures.includes(t) ? "active" : undefined} aria-pressed={f.tenures.includes(t)} onClick={() => toggleTenure(t)}>
              <i className="fa-regular fa-calendar"></i>
              {t} months
            </button>
          ))}
        </div>
        <FieldError errors={errors} k="tenures" />
      </div>

      {f.tenures.length > 0 && (
        <div className="col-12 d-field" data-field="markup">
          <label>Price increase per plan length (optional)</label>
          <div className="row g-2">
            {f.tenures.map((t) => (
              <div key={t} className="col-6 col-md-3">
                <div className={`pv-affix${invalid.markup && f.markup[t] ? " is-invalid" : ""}`}>
                  <span>{t} mo</span>
                  <input
                    inputMode="decimal"
                    placeholder="0"
                    aria-label={`Price increase for ${t}-month plans, in percent`}
                    value={f.markup[t] ?? ""}
                    onChange={(e) => set("markup", { ...f.markup, [t]: e.target.value.replace(/[^0-9.]/g, "") })}
                  />
                  <span>%</span>
                </div>
              </div>
            ))}
          </div>
          <div className="d-hint">Added to the item price for that plan length. Leave empty for no increase (max 50%).</div>
          <FieldError errors={errors} k="markup" />
        </div>
      )}

      <div className="col-md-6 d-field">
        <label htmlFor="i-first">Minimum first payment</label>
        <select id="i-first" className="d-input" value={f.minFirstPct} onChange={(e) => set("minFirstPct", Number(e.target.value))}>
          <option value={0}>Equal payments (no minimum)</option>
          {[10, 20, 25, 30, 40, 50].map((p) => (
            <option key={p} value={p}>
              At least {p}% of the total
            </option>
          ))}
        </select>
      </div>

      <div className="col-md-6 d-field">
        <label>Who pays the PennyVault fee?</label>
        <Choices
          compact
          value={f.feePaidBy}
          onChange={(v) => set("feePaidBy", v)}
          options={[
            { v: "MERCHANT", label: "My business", icon: "fa-briefcase" },
            { v: "CUSTOMER", label: "The customer", icon: "fa-user" },
          ]}
        />
      </div>

      <div className="col-12 d-field">
        <label>When does the customer get the item?</label>
        <Choices
          value={f.release}
          onChange={(v) => set("release", v)}
          options={[
            { v: "ON_FULL_PAYMENT", label: "After the last payment", icon: "fa-box-check" },
            { v: "ON_FIRST_PAYMENT", label: "After the first payment", icon: "fa-truck-fast" },
            { v: "MERCHANT_DECIDES", label: "I decide per plan", icon: "fa-hand-pointer" },
          ]}
        />
        {laterHint && <div className="d-hint">You can change all of this later in Settings.</div>}
      </div>
    </div>
  );
}

// ==================================================================== AFFILIATES

export type CommissionType = "PERCENT" | "FIXED" | "PER_INSTALLMENT";
export type Structure = "DIRECT" | "NESTED";

/** Most levels that can earn on one sale (the seller plus 4 above them). */
export const MAX_LEVELS = 5;

export interface AffiliatesForm {
  programName: string;
  commissionType: CommissionType;
  percent: string;
  fixedNaira: string;
  approval: "MANUAL" | "AUTO";
  payoutSchedule: "WEEKLY" | "MONTHLY";
  holdDays: number;
  cookieDays: number;
  structure: Structure;
  levels: number;
  /** what level 2, 3... earn: percent of the sale, or an amount for fixed programs */
  levelRates: string[];
}

/** The saved program, as GET /v1/merchant/affiliates/program returns it. */
export interface AffiliateProgram {
  programName: string;
  commissionType: CommissionType;
  commissionBps: number;
  commissionKobo: string;
  approval: "MANUAL" | "AUTO";
  payoutSchedule: "WEEKLY" | "MONTHLY";
  holdDays: number;
  cookieDays: number;
  structure: Structure;
  levels: number;
  levelBps: number[];
  levelKobo: string[];
  attribution: "LAST_CLICK" | "FIRST_CLICK";
  minPayoutKobo: string;
  terms: string | null;
  landingUrl: string | null;
  paused: boolean;
}

const grouped = (n: number) => (n ? n.toLocaleString("en-NG") : "");
const pctString = (bps: number) => (bps ? String(bps / 100) : "");

export function affiliatesFromProgram(p: AffiliateProgram): AffiliatesForm {
  const fixed = p.commissionType === "FIXED";
  return {
    programName: p.programName,
    commissionType: p.commissionType,
    percent: fixed ? "5" : pctString(p.commissionBps),
    fixedNaira: fixed ? grouped(Number(p.commissionKobo) / 100) : "",
    approval: p.approval,
    payoutSchedule: p.payoutSchedule,
    holdDays: p.holdDays,
    cookieDays: p.cookieDays,
    structure: p.structure,
    levels: p.structure === "NESTED" ? p.levels : 2,
    levelRates: fixed ? p.levelKobo.map((k) => grouped(Number(k) / 100)) : p.levelBps.map(pctString),
  };
}

export const affiliatesDefaults = (businessName = ""): AffiliatesForm => ({
  programName: businessName ? `${businessName} Partners` : "",
  commissionType: "PERCENT",
  percent: "5",
  fixedNaira: "",
  approval: "MANUAL",
  payoutSchedule: "WEEKLY",
  holdDays: 14,
  cookieDays: 30,
  structure: "DIRECT",
  levels: 2,
  levelRates: [],
});

/** The upline rates the form currently needs (level 2..levels), padded with blanks. */
const uplineRates = (f: AffiliatesForm) => Array.from({ length: Math.max(0, f.levels - 1) }, (_, i) => f.levelRates[i] ?? "");

const naira = (s: string) => Number(s.replace(/[^0-9.]/g, ""));

export function validateAffiliates(f: AffiliatesForm): Invalid {
  const fixed = f.commissionType === "FIXED";
  const nested = f.structure === "NESTED";
  const rates = uplineRates(f);
  const total = pct(f.percent) + (nested ? rates.reduce((a, r) => a + pct(r), 0) : 0);
  return {
    programName: f.programName.trim().length < 2,
    percent: !fixed && !(pct(f.percent) > 0 && pct(f.percent) <= 50),
    fixedNaira: fixed && !(naira(f.fixedNaira) > 0),
    levelRates: nested && (rates.some((r) => !((fixed ? naira(r) : pct(r)) > 0)) || (!fixed && total > 50)),
  };
}

export const affiliatesPayload = (f: AffiliatesForm) => ({
  programName: f.programName.trim(),
  commissionType: f.commissionType,
  commissionBps: f.commissionType === "FIXED" ? 0 : toBps(f.percent),
  commissionKobo: f.commissionType === "FIXED" ? Math.round(naira(f.fixedNaira) * 100) : 0,
  approval: f.approval,
  payoutSchedule: f.payoutSchedule,
  holdDays: f.holdDays,
  cookieDays: f.cookieDays,
  structure: f.structure,
  levels: f.structure === "NESTED" ? f.levels : 1,
  levelBps: f.structure === "NESTED" && f.commissionType !== "FIXED" ? uplineRates(f).map(toBps) : [],
  levelKobo: f.structure === "NESTED" && f.commissionType === "FIXED" ? uplineRates(f).map((r) => Math.round(naira(r) * 100)) : [],
});

const LEVEL_NAMES = ["", "The affiliate who made the sale", "The person who recruited them", "One level above that", "Two levels above", "Three levels above"];

/** "₦5,000 / ₦2,000 / ₦1,000" style example of what each level earns on a sale of `sale` (naira). */
function costExample(f: AffiliatesForm, sale: number) {
  const fixed = f.commissionType === "FIXED";
  const direct = fixed ? naira(f.fixedNaira) : (sale * pct(f.percent)) / 100;
  const ups = f.structure === "NESTED" ? uplineRates(f).map((r) => (fixed ? naira(r) : (sale * pct(r)) / 100)) : [];
  return { levels: [direct, ...ups].map((v) => (Number.isFinite(v) ? Math.round(v) : 0)), total: Math.round([direct, ...ups].reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0)) };
}

export function AffiliatesSetup({
  value: f,
  onChange,
  invalid,
  errors,
  currency = "NGN",
  installments = false,
}: {
  value: AffiliatesForm;
  onChange: (f: AffiliatesForm) => void;
  invalid: Invalid;
  errors: Errors;
  /** the merchant's currency, for the fixed-amount field */
  currency?: string;
  /** the store also has Installments: offer commission per installment */
  installments?: boolean;
}) {
  const set = <K extends keyof AffiliatesForm>(k: K, v: AffiliatesForm[K]) => onChange({ ...f, [k]: v });
  const isFixed = f.commissionType === "FIXED";
  const sym = currencySymbol(currency);
  const rates = uplineRates(f);
  const setRate = (i: number, v: string) => set("levelRates", rates.map((r, j) => (j === i ? v : r)));
  const SALE = 100_000;
  const example = costExample(f, SALE);

  return (
    <div className="row g-3">
      <div className="col-12 d-field" data-field="programName">
        <label htmlFor="a-name">Program name</label>
        <input id="a-name" className={`d-input${invalid.programName ? " is-invalid" : ""}`} placeholder="e.g. Adeola Motors Partners" value={f.programName} onChange={(e) => set("programName", e.target.value)} />
        <div className="d-hint">Shown on your affiliate sign-up page.</div>
        <FieldError errors={errors} k="programName" />
      </div>

      <div className="col-12 d-field">
        <label>How do affiliates earn?</label>
        <Choices
          value={f.commissionType}
          onChange={(v) => set("commissionType", v)}
          options={[
            { v: "PERCENT", label: "% of each sale", icon: "fa-percent" },
            { v: "FIXED", label: "Fixed amount per sale", icon: "fa-tag" },
            ...(installments || f.commissionType === "PER_INSTALLMENT" ? [{ v: "PER_INSTALLMENT" as const, label: "% of each installment", icon: "fa-calendar-check" }] : []),
          ]}
        />
      </div>

      <div className="col-md-6 d-field" data-field="commission">
        {isFixed ? (
          <>
            <label htmlFor="a-fixed">Amount per sale</label>
            <div className={`pv-affix${invalid.fixedNaira ? " is-invalid" : ""}`}>
              <span>{currencySymbol(currency)}</span>
              <input
                id="a-fixed"
                inputMode="numeric"
                placeholder="10,000"
                value={f.fixedNaira}
                onChange={(e) => {
                  const n = Number(e.target.value.replace(/\D/g, ""));
                  set("fixedNaira", n ? n.toLocaleString("en-NG") : "");
                }}
              />
            </div>
            <FieldError errors={errors} k="fixedNaira" />
          </>
        ) : (
          <>
            <label htmlFor="a-percent">Commission</label>
            <div className={`pv-affix${invalid.percent ? " is-invalid" : ""}`}>
              <input
                id="a-percent"
                inputMode="decimal"
                value={f.percent}
                onChange={(e) => set("percent", e.target.value.replace(/[^0-9.]/g, ""))}
              />
              <span>%</span>
            </div>
            <div className="d-hint">{f.commissionType === "PER_INSTALLMENT" ? "Paid as each installment is collected." : "Of the order value. Up to 50%."}</div>
            <FieldError errors={errors} k="percent" />
          </>
        )}
      </div>

      <div className="col-12 d-field" data-field="structure">
        <label>How is your program set up?</label>
        <Choices
          value={f.structure}
          onChange={(v) => set("structure", v)}
          options={[
            { v: "DIRECT", label: "Direct", icon: "fa-user" },
            { v: "NESTED", label: "Nested (network)", icon: "fa-sitemap" },
          ]}
        />
        <div className="d-hint">
          {f.structure === "DIRECT"
            ? "Each affiliate earns on the sales they bring in. Simple, and the most common."
            : "Affiliates can recruit their own sub-affiliates and also earn a share of their sales, like a real estate agency."}
        </div>
      </div>

      {f.structure === "NESTED" && (
        <div className="col-12 d-field" data-field="levelRates">
          <label htmlFor="a-levels">Levels that earn on a sale</label>
          <select id="a-levels" className="d-input mb-2" style={{ maxWidth: 260 }} value={f.levels} onChange={(e) => set("levels", Number(e.target.value))}>
            {Array.from({ length: MAX_LEVELS - 1 }, (_, i) => i + 2).map((n) => (
              <option key={n} value={n}>{n} levels{n === 2 ? " (affiliate + recruiter)" : ""}</option>
            ))}
          </select>
          <div className="pv-level-rates">
            <div className="pv-level-row">
              <span className="pv-level-n">1</span>
              <span className="pv-level-name">{LEVEL_NAMES[1]}</span>
              <b>{isFixed ? `${sym}${f.fixedNaira || "0"}` : `${f.percent || "0"}%`}</b>
            </div>
            {rates.map((r, i) => (
              <div className="pv-level-row" key={i}>
                <span className="pv-level-n">{i + 2}</span>
                <label className="pv-level-name" htmlFor={`a-level-${i + 2}`}>{LEVEL_NAMES[i + 2]}</label>
                <div className={`pv-affix pv-level-input${invalid.levelRates && !((isFixed ? naira(r) : pct(r)) > 0) ? " is-invalid" : ""}`}>
                  {isFixed && <span>{sym}</span>}
                  <input
                    id={`a-level-${i + 2}`}
                    inputMode="decimal"
                    placeholder={isFixed ? "2,000" : "2"}
                    value={r}
                    onChange={(e) => {
                      const n = Number(e.target.value.replace(/\D/g, ""));
                      setRate(i, isFixed ? (n ? n.toLocaleString("en-NG") : "") : e.target.value.replace(/[^0-9.]/g, ""));
                    }}
                  />
                  {!isFixed && <span>%</span>}
                </div>
              </div>
            ))}
          </div>
          <div className="d-hint">
            {isFixed ? "Paid per sale on top of the seller's amount." : `Of the sale, on top of the seller's commission. All levels together can be up to 50%.`} Commission is only ever earned on real sales, never for recruiting someone.
          </div>
          <FieldError errors={errors} k="levelRates" />
        </div>
      )}

      <div className="col-12">
        <div className="pv-cost-preview">
          <i className="fa-regular fa-calculator"></i>
          <span>
            On a {sym}{SALE.toLocaleString("en-NG")} sale you pay{" "}
            <b>{sym}{example.total.toLocaleString("en-NG")}</b> in commission
            {example.levels.length > 1 && <> ({example.levels.map((v) => `${sym}${v.toLocaleString("en-NG")}`).join(" + ")}, when every level is filled)</>}.
          </span>
        </div>
      </div>

      <div className="col-md-6 d-field">
        <label>Who can join?</label>
        <Choices
          compact
          value={f.approval}
          onChange={(v) => set("approval", v)}
          options={[
            { v: "MANUAL", label: "I approve each one", icon: "fa-user-check" },
            { v: "AUTO", label: "Anyone who applies", icon: "fa-users" },
          ]}
        />
      </div>

      <div className="col-md-4 d-field">
        <label htmlFor="a-payout">Pay affiliates</label>
        <select id="a-payout" className="d-input" value={f.payoutSchedule} onChange={(e) => set("payoutSchedule", e.target.value as AffiliatesForm["payoutSchedule"])}>
          <option value="WEEKLY">Every Friday</option>
          <option value="MONTHLY">Monthly (last working day)</option>
        </select>
      </div>
      <div className="col-md-4 d-field">
        <label htmlFor="a-hold">Hold commission for</label>
        <select id="a-hold" className="d-input" value={f.holdDays} onChange={(e) => set("holdDays", Number(e.target.value))}>
          {[0, 7, 14, 30].map((d) => (
            <option key={d} value={d}>{d === 0 ? "No hold" : `${d} days`}</option>
          ))}
        </select>
        <div className="d-hint">Covers your refund window.</div>
      </div>
      <div className="col-md-4 d-field">
        <label htmlFor="a-cookie">Credit a referral for</label>
        <select id="a-cookie" className="d-input" value={f.cookieDays} onChange={(e) => set("cookieDays", Number(e.target.value))}>
          {[7, 30, 60, 90].map((d) => (
            <option key={d} value={d}>{d} days after the click</option>
          ))}
        </select>
      </div>
    </div>
  );
}

// ==================================================================== HARJOTA

export type OutletKind = "SHOP" | "WEBSITE" | "SOCIAL" | "MARKETPLACE" | "PENNYVAULT" | "OTHER";

export const OUTLET_KINDS: { v: OutletKind; label: string; icon: string }[] = [
  { v: "SHOP", label: "Shop / POS", icon: "fa-store" },
  { v: "WEBSITE", label: "Website", icon: "fa-globe" },
  { v: "SOCIAL", label: "Social & WhatsApp", icon: "fa-comments" },
  { v: "MARKETPLACE", label: "Marketplace", icon: "fa-bag-shopping" },
  { v: "PENNYVAULT", label: "PennyVault", icon: "fa-vault" },
  { v: "OTHER", label: "Other", icon: "fa-ellipsis" },
];

export const COST_CATEGORIES = ["Stock", "Rent", "Salaries", "Marketing", "Delivery", "Utilities", "Bank fees", "Equipment"];

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export interface HarjotaForm {
  outlets: { name: string; kind: OutletKind }[];
  costCategories: string[];
  weekStartsOn: number;
  reportEmail: string;
}

export const harjotaDefaults = (email = "", withInstallments = false): HarjotaForm => ({
  outlets: [{ name: "Main shop", kind: "SHOP" }, ...(withInstallments ? [{ name: "PennyVault Installments", kind: "PENNYVAULT" as const }] : [])],
  costCategories: ["Stock", "Rent", "Salaries", "Marketing"],
  weekStartsOn: 1,
  reportEmail: email,
});

export function validateHarjota(f: HarjotaForm): Invalid {
  return {
    outlets: f.outlets.length === 0 || f.outlets.some((o) => !o.name.trim()),
    reportEmail: !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.reportEmail.trim()),
  };
}

export const harjotaPayload = (f: HarjotaForm) => ({
  outlets: f.outlets.map((o) => ({ name: o.name.trim(), kind: o.kind })),
  costCategories: f.costCategories,
  weekStartsOn: f.weekStartsOn,
  reportEmail: f.reportEmail.trim(),
});

export function HarjotaSetup({
  value: f,
  onChange,
  invalid,
  errors,
}: {
  value: HarjotaForm;
  onChange: (f: HarjotaForm) => void;
  invalid: Invalid;
  errors: Errors;
}) {
  const set = <K extends keyof HarjotaForm>(k: K, v: HarjotaForm[K]) => onChange({ ...f, [k]: v });
  const setOutlet = (i: number, patch: Partial<HarjotaForm["outlets"][number]>) =>
    set("outlets", f.outlets.map((o, j) => (j === i ? { ...o, ...patch } : o)));
  const toggleCost = (c: string) =>
    set("costCategories", f.costCategories.includes(c) ? f.costCategories.filter((x) => x !== c) : [...f.costCategories, c]);

  return (
    <div className="row g-3">
      <div className="col-12 d-field" data-field="outlets">
        <label>Where do you sell?</label>
        {f.outlets.map((o, i) => (
          <div key={i} className="row g-2 align-items-center pv-outlet-row">
            <div className="col-md-6">
              <input
                className={`d-input${invalid.outlets && !o.name.trim() ? " is-invalid" : ""}`}
                placeholder="e.g. Lekki showroom"
                aria-label={`Outlet ${i + 1} name`}
                value={o.name}
                onChange={(e) => setOutlet(i, { name: e.target.value })}
              />
            </div>
            <div className="col-9 col-md-5">
              <select className="d-input" aria-label={`Outlet ${i + 1} type`} value={o.kind} onChange={(e) => setOutlet(i, { kind: e.target.value as OutletKind })}>
                {OUTLET_KINDS.map((k) => (
                  <option key={k.v} value={k.v}>{k.label}</option>
                ))}
              </select>
            </div>
            <div className="col-3 col-md-1 text-end">
              <button
                type="button"
                className="pv-icon-btn"
                aria-label={`Remove outlet ${i + 1}`}
                disabled={f.outlets.length === 1}
                onClick={() => set("outlets", f.outlets.filter((_, j) => j !== i))}
              >
                <i className="fa-regular fa-trash-can"></i>
              </button>
            </div>
          </div>
        ))}
        {f.outlets.length < 30 && (
          <button type="button" className="pv-textlink d-flex" onClick={() => set("outlets", [...f.outlets, { name: "", kind: "SHOP" }])}>
            <i className="fa-regular fa-plus me-1"></i> Add another outlet
          </button>
        )}
        <div className="d-hint">Shops, market stalls, your website, Instagram, WhatsApp, Jumia... each gets its own line in the report.</div>
        <FieldError errors={errors} k="outlets" />
      </div>

      <div className="col-12 d-field">
        <label>Costs you want to track</label>
        <div className="pv-choices">
          {COST_CATEGORIES.map((c) => (
            <button key={c} type="button" className={f.costCategories.includes(c) ? "active" : undefined} aria-pressed={f.costCategories.includes(c)} onClick={() => toggleCost(c)}>
              <i className="fa-regular fa-receipt"></i>
              {c}
            </button>
          ))}
        </div>
        <div className="d-hint">Pick the ones that apply. You can add your own later.</div>
      </div>

      <div className="col-md-6 d-field">
        <label htmlFor="h-week">Your week starts on</label>
        <select id="h-week" className="d-input" value={f.weekStartsOn} onChange={(e) => set("weekStartsOn", Number(e.target.value))}>
          {WEEKDAYS.map((d, i) => (
            <option key={d} value={i}>{d}</option>
          ))}
        </select>
      </div>
      <div className="col-md-6 d-field" data-field="reportEmail">
        <label htmlFor="h-email">Send the weekly report to</label>
        <input id="h-email" type="email" className={`d-input${invalid.reportEmail ? " is-invalid" : ""}`} placeholder="you@business.com" value={f.reportEmail} onChange={(e) => set("reportEmail", e.target.value)} />
        <FieldError errors={errors} k="reportEmail" />
      </div>
    </div>
  );
}
