"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { api, ApiError, type Me, type Merchant, type ProductKey, type Session } from "@/lib/api";
import { widgetSnippet } from "@/lib/snippet";
import CopyCode from "@/components/ui/copy-code";
import PasswordInput, { PasswordMatch } from "@/components/ui/password-input";
import PickerModal, { type PickerItem } from "@/components/ui/picker-modal";
import { accountNumberOk, cleanAccountNumber, COUNTRIES, CURRENCIES, countryByCode, currencyByCode, isPaystackCurrency, PAYSTACK_CURRENCIES, tenDigitAccounts } from "@/lib/geo";
import { showFieldErrors, type FieldIssue } from "@/lib/alerts";
import { currencySymbol } from "@/lib/money";
import FormAlert from "./form-alert";
import {
  AffiliatesSetup,
  affiliatesDefaults,
  affiliatesPayload,
  HarjotaSetup,
  harjotaDefaults,
  harjotaPayload,
  InstallmentsSetup,
  installmentsDefaults,
  installmentsPayload,
  validateAffiliates,
  validateHarjota,
  validateInstallments,
  WEEKDAYS,
  type AffiliatesForm,
  type HarjotaForm,
  type InstallmentsForm,
} from "@/components/onboarding/product-setup";

/*
 * React version of the residem onboarding wizard (onboarding.html + js/pennyvault.js), wired to the API.
 * The steps depend on the products picked:
 *   products                   pick one or more              (kept in the browser)
 *   business                   business + owner + password   POST /v1/auth/signup (creates the account, signs in)
 *   payout                     only for Installments/Affiliates: PUT /v1/merchant/profile + POST /v1/merchant/bank
 *   installments               plan lengths, markup, fees    PUT /v1/merchant/rules
 *   affiliates                 commission, approval, payouts PUT /v1/merchant/affiliates/program
 *   harjota                    outlets, costs, weekly report PUT /v1/merchant/harjota/setup
 *   install                    script tag with the merchant's real test public key
 * A signed-in merchant who left halfway is put back on the first unfinished step.
 */

type StepKey = "products" | "business" | "payout" | ProductKey | "install";

const PRODUCTS: Record<ProductKey, { name: string; icon: string; blurb: string; setup: string }> = {
  installments: { name: "Installments", icon: "fa-calendar-check", blurb: "Let customers pay over 2 to 12 months", setup: "Plan lengths and fees" },
  affiliates: { name: "Affiliates", icon: "fa-user-group", blurb: "Sign up, track and pay affiliates", setup: "Commission and payouts" },
  harjota: { name: "Harjota", icon: "fa-chart-line", blurb: "Weekly profit and loss across every outlet", setup: "Outlets and weekly report" },
};
const PRODUCT_KEYS = Object.keys(PRODUCTS) as ProductKey[];

const STEP_META: Record<Exclude<StepKey, ProductKey>, { icon: string; title: string; text: string }> = {
  products: { icon: "fa-layer-group", title: "Products", text: "Choose what you need" },
  business: { icon: "fa-briefcase", title: "Business profile", text: "Name, industry and currency" },
  payout: { icon: "fa-building-columns", title: "Payout account", text: "Where your money settles" },
  install: { icon: "fa-code", title: "Install", text: "Copy your script tag" },
};

const INDUSTRIES: { v: string; icon: string }[] = [
  { v: "Automotive", icon: "fa-car" },
  { v: "Real Estate", icon: "fa-building" },
  { v: "Furniture", icon: "fa-couch" },
  { v: "Retail", icon: "fa-bag-shopping" },
  { v: "Food & Drink", icon: "fa-utensils" },
  { v: "Fashion & Beauty", icon: "fa-shirt" },
  { v: "Services", icon: "fa-briefcase" },
  { v: "Other", icon: "fa-ellipsis" },
];

const COUNTRY_ITEMS: PickerItem[] = COUNTRIES.map((c) => ({ value: c.code, label: c.name, prefix: c.code, meta: c.currency, keywords: `+${c.dial}` }));
const CURRENCY_ITEMS: PickerItem[] = CURRENCIES.map((c) => ({ value: c.code, label: c.name, meta: c.code }));
const PAYSTACK_CURRENCY_ITEMS = CURRENCY_ITEMS.filter((c) => isPaystackCurrency(c.value));

/** What to say about each field when it's wrong. Keys match the data-field / name of the input. */
const ISSUES: Record<string, { label: string; message: string }> = {
  products: { label: "Products", message: "Choose at least one product to continue." },
  business: { label: "Business name", message: "Enter your business name (at least 2 characters)." },
  name: { label: "Your name", message: "Enter your full name." },
  email: { label: "Work email", message: "Enter a valid email address, like you@business.com." },
  password: { label: "Password", message: "Use at least 10 characters." },
  confirm: { label: "Confirm password", message: "Type the same password again. The two don't match yet." },
  industry: { label: "Industry", message: "Choose the industry closest to your business." },
  industryOther: { label: "Your industry", message: "Tell us what kind of business you run." },
  country: { label: "Country", message: "Choose the country your business is in." },
  currency: { label: "Currency", message: "Choose the currency your customers pay in." },
  phone: { label: "Phone number", message: "Check your phone number." },
  bank: { label: "Bank", message: "Select the bank you want payouts sent to." },
  account: { label: "Account number", message: "Enter your account number." },
  accountName: { label: "Account name", message: "Enter the account name exactly as your bank shows it." },
  rc: { label: "Business registration number", message: "Enter your RC or BN number from CAC." },
  tenures: { label: "Plan lengths", message: "Choose at least one plan length." },
  markup: { label: "Price increase", message: "Each price increase must be between 0% and 50%." },
  programName: { label: "Program name", message: "Give your affiliate program a name." },
  percent: { label: "Commission", message: "Enter a commission between 0.1% and 50%." },
  fixedNaira: { label: "Commission amount", message: "Enter how much affiliates earn per sale." },
  levelRates: { label: "Upline levels", message: "Enter what each upline level earns. All levels together can be up to 50% of the sale." },
  levels: { label: "Levels", message: "Choose 2 to 5 levels." },
  outlets: { label: "Where you sell", message: "Give every outlet a name, or remove the empty rows." },
  reportEmail: { label: "Report email", message: "Enter the email address for your weekly report." },
};
/** Fields that share one place on the page */
const FOCUS_ALIAS: Record<string, string> = { percent: "commission", fixedNaira: "commission" };
const issue = (k: string, message?: string): FieldIssue => ({
  field: FOCUS_ALIAS[k] ?? k,
  label: ISSUES[k]?.label ?? k,
  message: message || ISSUES[k]?.message || "Check this field.",
});

interface Bank {
  name: string;
  code: string;
}

/** API field names -> the names used by this wizard's inputs */
const FIELD_MAP: Record<string, string> = {
  businessName: "business",
  accountNumber: "account",
  rcNumber: "rc",
  allowedTenures: "tenures",
  markupBpsByTenure: "markup",
  commissionBps: "percent",
  commissionKobo: "fixedNaira",
  levelBps: "levelRates",
  levelKobo: "levelRates",
};

const sortProducts = (list: ProductKey[]) => PRODUCT_KEYS.filter((k) => list.includes(k));

export default function OnboardingWizard() {
  const params = useSearchParams();
  const wizRef = useRef<HTMLDivElement>(null);

  const [step, setStep] = useState<StepKey>("products");
  const [ready, setReady] = useState(false); // finished checking for an existing session
  const [merchant, setMerchant] = useState<Merchant | null>(null); // set once the account exists
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<Record<string, boolean>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  // products
  const [products, setProducts] = useState<ProductKey[]>(() => {
    const want = params.get("product") as ProductKey | null;
    return want && PRODUCT_KEYS.includes(want) ? [want] : [];
  });
  // business
  const [form, setForm] = useState({
    business: "",
    name: "",
    email: "",
    phone: "",
    password: "",
    confirm: "",
    industry: "",
    industryOther: "",
    country: "NG",
    currency: "NGN",
  });
  // payout
  const [banks, setBanks] = useState<Bank[]>([]);
  const [bankCode, setBankCode] = useState("");
  const [account, setAccount] = useState("");
  const [rc, setRc] = useState("");
  const [accountName, setAccountName] = useState<string | null>(null);
  // banks where Paystack can't look up the name (e.g. Kenya, South Africa): the merchant types it
  const [typeName, setTypeName] = useState(false);
  const [typedName, setTypedName] = useState("");
  const [resolving, setResolving] = useState(false);
  // country / currency lists
  const [picker, setPicker] = useState<null | "country" | "currency">(null);
  // product setup
  const [inst, setInst] = useState<InstallmentsForm>(installmentsDefaults);
  const [aff, setAff] = useState<AffiliatesForm>(() => affiliatesDefaults());
  const [harj, setHarj] = useState<HarjotaForm>(() => harjotaDefaults());
  const [saved, setSaved] = useState<ProductKey[]>([]); // set up in this visit, so the summary below is accurate
  // install
  const [publicKey, setPublicKey] = useState<string | null>(null);

  const needsBank = products.some((p) => p !== "harjota");
  const payCurrency = merchant?.currency ?? form.currency;
  const steps = useMemo<StepKey[]>(
    () => ["products", "business", ...(needsBank ? (["payout"] as const) : []), ...sortProducts(products), "install"],
    [needsBank, products],
  );
  const index = steps.indexOf(step);
  const total = steps.length;


  // ---------------------------------------------------------------- resume a half-finished signup
  useEffect(() => {
    api<Me>("/v1/auth/me")
      .then(({ merchant: m }) => {
        setMerchant(m);
        setProducts(sortProducts(m.enabledProducts as ProductKey[]));
        setForm((f) => ({ ...f, business: m.businessName, email: m.email, phone: m.phone ?? "", industry: m.industry ?? "", country: m.country, currency: m.currency }));
        setRc(m.rcNumber ?? "");
        setAff((a) => (a.programName ? a : affiliatesDefaults(m.businessName)));
        setHarj((h) => (h.reportEmail ? h : harjotaDefaults(m.email, m.enabledProducts.includes("installments"))));
        const o = m.onboarding;
        setStep(o.needsBank && !o.bankDone ? "payout" : (o.pendingSetup[0] ?? "install"));
      })
      .catch(() => {}) // not signed in: start at the first step
      .finally(() => setReady(true));
  }, []);

  // Bank list (needs the session, so only once the account exists)
  useEffect(() => {
    if (step !== "payout" || !merchant || banks.length) return;
    api<Bank[]>("/v1/merchant/banks")
      .then(setBanks)
      .catch((e: ApiError) => setError(e.message));
  }, [step, merchant, banks.length]);

  // Look up the account name as soon as bank + 10 digits are in, so the merchant can check it.
  // Called from the bank/account change handlers; only the latest lookup's answer is used.
  const lookupId = useRef(0);
  const lookupAccount = (code: string, number: string) => {
    const id = ++lookupId.current;
    setAccountName(null);
    setFieldErrors((f) => ({ ...f, account: "" }));
    if (!merchant || !code || !accountNumberOk(merchant.currency, number)) {
      setResolving(false);
      return;
    }
    setResolving(true);
    api<{ accountName: string | null; typeName?: boolean }>("/v1/merchant/bank/resolve", { body: { bankCode: code, accountNumber: number } })
      .then((r) => {
        if (id !== lookupId.current) return;
        setAccountName(r.accountName);
        setTypeName(Boolean(r.typeName));
      })
      .catch((e: ApiError) => id === lookupId.current && setFieldErrors((f) => ({ ...f, account: e.message })))
      .finally(() => id === lookupId.current && setResolving(false));
  };

  // The test public key for the final script tag
  useEffect(() => {
    if (step !== "install" || !merchant || publicKey) return;
    api<{ mode: string; publicKey: string }[]>("/v1/merchant/keys")
      .then((keys) => setPublicKey(keys.find((k) => k.mode === "test")?.publicKey ?? null))
      .catch(() => {});
  }, [step, merchant, publicKey]);

  // Scroll the card into view when the step changes (like the original)
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    const top = wizRef.current?.getBoundingClientRect().top ?? 0;
    if (top < 0) window.scrollTo({ top: top + window.scrollY - 120, behavior: "smooth" });
  }, [step]);

  // ---------------------------------------------------------------- helpers
  const clearField = (k: string) => {
    setInvalid((i) => ({ ...i, [k]: false }));
    setFieldErrors((fe) => ({ ...fe, [k]: "" }));
  };

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const value = e.target.value;
    setForm((f) => ({ ...f, [k]: value }));
    clearField(k);
  };

  /** A new country also switches the currency to that country's own (it can still be changed). */
  const pickCountry = (code: string) => {
    setForm((f) => ({ ...f, country: code, currency: countryByCode(code)?.currency ?? f.currency }));
    clearField("country");
    clearField("currency");
  };

  /** Setup panes report the whole form on each change; clear their red marks as the merchant edits. */
  const onSetupChange =
    <T,>(setter: (v: T) => void) =>
    (v: T) => {
      setter(v);
      setInvalid({});
      setFieldErrors({});
    };

  const toggleProduct = (p: ProductKey) => {
    if (merchant) return; // products are saved with the account
    setProducts((list) => (list.includes(p) ? list.filter((x) => x !== p) : [...list, p]));
    setInvalid((i) => ({ ...i, products: false }));
  };

  const go = (s: StepKey) => {
    setError(null);
    setInvalid({});
    setFieldErrors({});
    setStep(s);
  };

  const validate = (s: StepKey): boolean => {
    let bad: Record<string, boolean> = {};
    if (s === "products") bad = { products: products.length === 0 };
    if (s === "business")
      bad = {
        business: form.business.trim().length < 2,
        name: !form.name.trim(),
        email: !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim()),
        password: form.password.length < 10,
        confirm: form.password.length >= 10 && form.confirm !== form.password,
        industry: !form.industry,
        industryOther: form.industry === "Other" && form.industryOther.trim().length < 2,
        country: !countryByCode(form.country),
        currency: !currencyByCode(form.currency) || (needsBank && !isPaystackCurrency(form.currency)),
      };
    if (s === "payout") bad = { bank: !bankCode, account: !accountNumberOk(payCurrency, account), accountName: typeName && typedName.trim().length < 2, rc: rc.trim().length < 2 };
    if (s === "installments") bad = validateInstallments(inst);
    if (s === "affiliates") bad = validateAffiliates(aff);
    if (s === "harjota") bad = validateHarjota(harj);
    setInvalid(bad);
    const issues = Object.entries(bad)
      .filter(([, v]) => v)
      .map(([k]) => issue(k));
    void showFieldErrors(issues);
    return issues.length === 0;
  };

  /**
   * The step after this one, skipping product setups that are already saved (e.g. Harjota, when a
   * Harjota merchant turns on Installments from the dashboard and comes back to set it up).
   */
  const nextStep = (m: Merchant | null = merchant): StepKey =>
    steps.slice(index + 1).find((s) => !(m?.onboarding.setupDone.includes(s) && PRODUCT_KEYS.includes(s as ProductKey))) ?? "install";
  const isLastInput = nextStep() === "install";

  // ---------------------------------------------------------------- step actions
  const createAccount = async () => {
    const res = await api<Session>("/v1/auth/signup", {
      body: {
        businessName: form.business.trim(),
        name: form.name.trim(),
        email: form.email.trim(),
        password: form.password,
        phone: form.phone.trim() || null,
        industry: form.industry === "Other" ? form.industryOther.trim() : form.industry,
        country: form.country,
        currency: form.currency,
        products,
      },
    });
    setMerchant(res.merchant);
    setForm((f) => ({ ...f, password: "", confirm: "" }));
    // Sensible starting values that use what we now know about the business
    setAff((a) => (a.programName ? a : affiliatesDefaults(res.merchant.businessName)));
    setHarj((h) => (h.reportEmail ? h : harjotaDefaults(res.merchant.email, products.includes("installments"))));
    return res.merchant;
  };

  const savePayout = async () => {
    await api("/v1/merchant/profile", { method: "PUT", body: { rcNumber: rc.trim() } });
    const bankName = banks.find((b) => b.code === bankCode)?.name;
    const m = await api<Merchant>("/v1/merchant/bank", { body: { bankCode, accountNumber: account, bankName, ...(typeName ? { accountName: typedName.trim() } : {}) } });
    setMerchant(m);
    return m;
  };

  const saveSetup = async (s: ProductKey) => {
    const [path, body] =
      s === "installments"
        ? ["/v1/merchant/rules", installmentsPayload(inst)]
        : s === "affiliates"
          ? ["/v1/merchant/affiliates/program", affiliatesPayload(aff)]
          : ["/v1/merchant/harjota/setup", harjotaPayload(harj)];
    const res = await api<{ merchant: Merchant }>(path, { method: "PUT", body });
    setMerchant(res.merchant);
    setSaved((list) => (list.includes(s) ? list : [...list, s]));
    return res.merchant;
  };

  const next = async () => {
    if (!validate(step)) return;
    if (step === "products") return go("business");

    setBusy(true);
    setError(null);
    setFieldErrors({});
    try {
      let m = merchant;
      if (step === "business") m = await createAccount();
      else if (step === "payout") m = await savePayout();
      else if (step !== "install") m = await saveSetup(step);
      go(nextStep(m));
    } catch (err) {
      const e = err as ApiError;
      const mapped: Record<string, string> = {};
      for (const [k, v] of Object.entries(e.fieldErrors)) mapped[FIELD_MAP[k] ?? k] = v;
      if (e.code === "email_taken") mapped.email = e.message;
      if (e.code === "account_not_found") mapped.account = e.message;
      setFieldErrors(mapped);
      setInvalid(Object.fromEntries(Object.entries(mapped).map(([k, v]) => [k, Boolean(v)])));
      const issues = Object.entries(mapped)
        .filter(([, v]) => v)
        .map(([k, v]) => issue(k, v));
      if (issues.length) void showFieldErrors(issues);
      else setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  // Before the account exists you can go back to products. After it, only between the product setup
  // steps (each is saved again on Continue); the earlier answers are edited in dashboard settings.
  const prev = steps[index - 1];
  const canGoBack = Boolean(prev) && step !== "install" && (merchant ? PRODUCT_KEYS.includes(prev as ProductKey) : true);

  const snippet = useMemo(() => widgetSnippet(publicKey ?? "pk_test_..."), [publicKey]);
  const nextLabel = busy
    ? step === "business"
      ? "Creating account..."
      : "Saving..."
    : step === "business"
      ? "Create Account"
      : isLastInput
        ? "Finish"
        : "Continue";

  const errorFor = (k: string) => (fieldErrors[k] ? <div className="pv-field-error">{fieldErrors[k]}</div> : null);
  const stepLabel = <div className="pv-onb-step">Step {index + 1} of {total}</div>;

  // What each product is ready to do, for the last step
  const summary: Record<ProductKey, string> = {
    installments: `${inst.tenures.join(", ")} month plans, fee paid by ${inst.feePaidBy === "MERCHANT" ? "you" : "the customer"}`,
    affiliates:
      aff.commissionType === "FIXED"
        ? `${currencySymbol(merchant?.currency ?? form.currency)}${aff.fixedNaira || "0"} per sale, paid ${aff.payoutSchedule === "WEEKLY" ? "weekly" : "monthly"}`
        : `${aff.percent}% ${aff.commissionType === "PER_INSTALLMENT" ? "of each installment" : "per sale"}, paid ${aff.payoutSchedule === "WEEKLY" ? "weekly" : "monthly"}`,
    harjota: `${harj.outlets.length} outlet${harj.outlets.length === 1 ? "" : "s"}, report every ${WEEKDAYS[harj.weekStartsOn]}`,
  };

  const sideStep = (k: StepKey) =>
    k in STEP_META
      ? STEP_META[k as keyof typeof STEP_META]
      : { icon: PRODUCTS[k as ProductKey].icon, title: `${PRODUCTS[k as ProductKey].name} setup`, text: PRODUCTS[k as ProductKey].setup };

  return (
    <div className="row g-5" ref={wizRef}>
      {/* left: progress + reassurance */}
      <div className="col-lg-5">
        <div className="pv-onb-side">
          <div className="subtitle">Get Started</div>
          <h1>
            Set up your business in <span className="id-color">5 minutes</span>
          </h1>
          <p className="lead">Start in sandbox mode. Nothing goes live until you&apos;re ready.</p>

          <ol className="pv-steps pv-vsteps">
            {steps.map((k, i) => {
              const s = sideStep(k);
              const cls = [i === index && "active", i < index && "done"].filter(Boolean).join(" ");
              return (
                <li key={k} className={cls || undefined}>
                  <span className="pv-vs-icon">
                    <i className={`fa-regular ${s.icon}`}></i>
                  </span>
                  <div>
                    <b>{s.title}</b>
                    <span>{s.text}</span>
                  </div>
                </li>
              );
            })}
          </ol>

          <ul className="pv-checks mt-4">
            <li><i className="fa-regular fa-lock"></i>Bank details go securely to Paystack</li>
            <li><i className="fa-regular fa-flask"></i>Free sandbox to test everything first</li>
            <li><i className="fa-regular fa-sliders"></i>Change any setting later from your dashboard</li>
          </ul>
        </div>
      </div>

      {/* right: form */}
      <div className="col-lg-7">
        <div className="pv-onb-card">
          <div className="pv-onb-progress">
            <span style={{ width: `${((index + 1) / total) * 100}%` }}></span>
          </div>
          {/* hidden until we know whether this is a returning merchant, so the wrong step never flashes */}
          <form id="onboarding_form" className={ready ? "pv-ready" : "pv-checking"} noValidate onSubmit={(e) => { e.preventDefault(); void next(); }} aria-busy={!ready || busy}>
            <FormAlert message={error} />

            {/* products */}
            <div className={`pv-pane${step === "products" ? " active" : ""}`}>
              {stepLabel}
              <h3>What would you like to use?</h3>
              <p className="mb-4">Pick one or more. We&apos;ll set up each one with you, and you can turn on the others later.</p>
              <div className={`pvh-picks${invalid.products ? " is-invalid" : ""}`} data-field="products">
                {PRODUCT_KEYS.map((k) => (
                  <button key={k} type="button" className={products.includes(k) ? "active" : undefined} onClick={() => toggleProduct(k)} aria-pressed={products.includes(k)}>
                    <span className="pvh-product-icon"><i className={`fa-regular ${PRODUCTS[k].icon}`}></i></span>
                    <span className="pvh-pick-text">
                      <b>{PRODUCTS[k].name}</b>
                      <small>{PRODUCTS[k].blurb}</small>
                    </span>
                    <span className="pvh-pick-tick"><i className="fa-regular fa-check"></i></span>
                  </button>
                ))}
              </div>
              {/* hidden input kept so the template's ".pvh-picks + input + hint" rule still applies */}
              <input type="hidden" name="products" value={products.join(",")} />
              <div className="d-hint mt-2" data-picks-hint>Choose at least one product to continue.</div>
            </div>

            {/* business */}
            <div className={`pv-pane${step === "business" ? " active" : ""}`}>
              {stepLabel}
              <h3>Tell us about your business</h3>
              <p className="mb-4">This sets up your dashboard and the currency your customers see.</p>
              <div className="row g-3">
                <div className="col-12 d-field" data-field="business">
                  <label htmlFor="o-business">Business name</label>
                  <input id="o-business" name="business" className={`d-input${invalid.business ? " is-invalid" : ""}`} placeholder="e.g. Adeola Motors" value={form.business} onChange={set("business")} required />
                  {errorFor("business")}
                </div>
                <div className="col-md-6 d-field" data-field="name">
                  <label htmlFor="o-name">Your name</label>
                  <input id="o-name" name="name" autoComplete="name" className={`d-input${invalid.name ? " is-invalid" : ""}`} placeholder="e.g. Adeola Bello" value={form.name} onChange={set("name")} required />
                  {errorFor("name")}
                </div>
                <div className="col-md-6 d-field" data-field="email">
                  <label htmlFor="o-email">Work email</label>
                  <input id="o-email" name="email" type="email" autoComplete="email" className={`d-input${invalid.email ? " is-invalid" : ""}`} placeholder="you@business.com" value={form.email} onChange={set("email")} required />
                  {errorFor("email")}
                </div>
                <div className="col-md-6 d-field" data-field="password">
                  <label htmlFor="o-password">Password</label>
                  <PasswordInput id="o-password" name="password" autoComplete="new-password" className={`d-input${invalid.password ? " is-invalid" : ""}`} placeholder="At least 10 characters" value={form.password} onChange={set("password")} required />
                  {errorFor("password") ?? <div className="d-hint">At least 10 characters.</div>}
                </div>
                <div className="col-md-6 d-field" data-field="confirm">
                  <label htmlFor="o-confirm">Confirm password</label>
                  <PasswordInput
                    id="o-confirm"
                    name="confirm"
                    autoComplete="new-password"
                    className={`d-input${invalid.confirm || (form.confirm && form.confirm !== form.password) ? " is-invalid" : form.confirm ? " is-valid" : ""}`}
                    placeholder="Type it again"
                    value={form.confirm}
                    onChange={set("confirm")}
                    required
                  />
                  <PasswordMatch password={form.password} confirm={form.confirm} />
                </div>
                <div className="col-12 d-field" data-field="industry">
                  <label>Industry</label>
                  <div className={`pv-choices${invalid.industry ? " is-invalid" : ""}`}>
                    {INDUSTRIES.map((ind) => (
                      <button
                        key={ind.v}
                        type="button"
                        className={form.industry === ind.v ? "active" : undefined}
                        aria-pressed={form.industry === ind.v}
                        onClick={() => {
                          setForm((f) => ({ ...f, industry: ind.v }));
                          clearField("industry");
                        }}
                      >
                        <i className={`fa-regular ${ind.icon}`}></i>
                        {ind.v}
                      </button>
                    ))}
                  </div>
                  {errorFor("industry")}
                </div>
                {form.industry === "Other" && (
                  <div className="col-12 d-field" data-field="industryOther">
                    <label htmlFor="o-industry-other">What kind of business do you run?</label>
                    <input
                      id="o-industry-other"
                      name="industryOther"
                      autoFocus
                      maxLength={60}
                      className={`d-input${invalid.industryOther ? " is-invalid" : ""}`}
                      placeholder="e.g. Solar installation, Private school, Logistics"
                      value={form.industryOther}
                      onChange={set("industryOther")}
                      required
                    />
                    {errorFor("industryOther")}
                  </div>
                )}
                <div className="col-12 d-field" data-field="phone">
                  <label htmlFor="o-phone">Phone number</label>
                  <input id="o-phone" name="phone" autoComplete="tel" className="d-input" placeholder={`+${countryByCode(form.country)?.dial ?? "234"} 800 000 0000`} inputMode="tel" value={form.phone} onChange={set("phone")} />
                </div>
                <div className="col-md-6 d-field" data-field="country">
                  <label htmlFor="o-country">Country</label>
                  <button id="o-country" type="button" className={`d-input pv-select-btn${invalid.country ? " is-invalid" : ""}`} onClick={() => setPicker("country")} aria-haspopup="dialog">
                    <span className="pv-select-code">{form.country}</span>
                    <span className="pv-select-text">{countryByCode(form.country)?.name ?? "Choose your country"}</span>
                  </button>
                  {errorFor("country")}
                </div>
                <div className="col-md-6 d-field" data-field="currency">
                  <label htmlFor="o-currency">Currency</label>
                  <button id="o-currency" type="button" className={`d-input pv-select-btn${invalid.currency ? " is-invalid" : ""}`} onClick={() => setPicker("currency")} aria-haspopup="dialog">
                    <span className="pv-select-code">{form.currency}</span>
                    <span className="pv-select-text">{currencyByCode(form.currency)?.name ?? "Choose a currency"}</span>
                  </button>
                  {errorFor("currency") ??
                    (needsBank && !isPaystackCurrency(form.currency) ? (
                      <div className="d-hint text-danger">Installments and Affiliates work in {PAYSTACK_CURRENCIES.join(", ")}. Choose one of these.</div>
                    ) : (
                      <div className="d-hint">{needsBank ? `Installments and Affiliates work in ${PAYSTACK_CURRENCIES.join(", ")}.` : "Set from your country. Change it if you sell in another currency."}</div>
                    ))}
                </div>
              </div>
              <PickerModal
                open={picker === "country"}
                title="Choose your country"
                searchPlaceholder="Search countries"
                items={COUNTRY_ITEMS}
                value={form.country}
                onPick={pickCountry}
                onClose={() => setPicker(null)}
              />
              <PickerModal
                open={picker === "currency"}
                title="Choose your currency"
                searchPlaceholder="Search currencies or codes"
                items={needsBank ? PAYSTACK_CURRENCY_ITEMS : CURRENCY_ITEMS}
                value={form.currency}
                onPick={(v) => {
                  setForm((f) => ({ ...f, currency: v }));
                  clearField("currency");
                }}
                onClose={() => setPicker(null)}
              />
            </div>

            {/* payout (only when Installments or Affiliates is chosen) */}
            <div className={`pv-pane${step === "payout" ? " active" : ""}`}>
              {stepLabel}
              <h3>Where should we send your money?</h3>
              <p className="mb-4">
                We&apos;ll create a Paystack subaccount so customer payments settle straight to your bank
                {products.includes("affiliates") ? ", and affiliate commissions are paid from it" : ""}.
              </p>
              <div className="row g-3">
                <div className="col-md-6 d-field" data-field="bank">
                  <label htmlFor="o-bank">Bank</label>
                  <select
                    id="o-bank"
                    name="bank"
                    className={`d-input${invalid.bank ? " is-invalid" : ""}`}
                    value={bankCode}
                    onChange={(e) => {
                      setBankCode(e.target.value);
                      clearField("bank");
                      lookupAccount(e.target.value, account);
                    }}
                    required
                  >
                    <option value="">{banks.length ? "Select your bank" : "Loading banks..."}</option>
                    {banks.map((b) => (
                      <option key={b.code} value={b.code}>{b.name}</option>
                    ))}
                  </select>
                </div>
                <div className="col-md-6 d-field" data-field="account">
                  <label htmlFor="o-account">Account number</label>
                  <input
                    id="o-account"
                    name="account"
                    className={`d-input${invalid.account ? " is-invalid" : ""}`}
                    placeholder={tenDigitAccounts(payCurrency) ? "10 digits" : "Account number"}
                    inputMode={tenDigitAccounts(payCurrency) ? "numeric" : "text"}
                    maxLength={tenDigitAccounts(payCurrency) ? 10 : 20}
                    value={account}
                    onChange={(e) => {
                      const v = cleanAccountNumber(payCurrency, e.target.value);
                      setAccount(v);
                      clearField("account");
                      lookupAccount(bankCode, v);
                    }}
                    required
                  />
                  {errorFor("account") ??
                    (resolving ? (
                      <div className="d-hint"><i className="fa-regular fa-spinner fa-spin me-1"></i>Checking account...</div>
                    ) : accountName ? (
                      <div className="d-hint id-color"><i className="fa-regular fa-circle-check me-1"></i>{accountName}</div>
                    ) : null)}
                </div>
                {typeName && (
                  <div className="col-12 d-field" data-field="accountName">
                    <label htmlFor="o-account-name">Account name</label>
                    <input
                      id="o-account-name"
                      name="accountName"
                      className={`d-input${invalid.accountName ? " is-invalid" : ""}`}
                      maxLength={120}
                      value={typedName}
                      onChange={(e) => {
                        setTypedName(e.target.value);
                        clearField("accountName");
                      }}
                    />
                    {errorFor("accountName") ?? <div className="d-hint">Paystack can&apos;t look up account names for this bank. Type it exactly as your bank shows it.</div>}
                  </div>
                )}
                <div className="col-12 d-field" data-field="rc">
                  <label htmlFor="o-rc">Business registration number</label>
                  <input
                    id="o-rc"
                    name="rc"
                    className={`d-input${invalid.rc ? " is-invalid" : ""}`}
                    placeholder="RC or BN number from CAC"
                    value={rc}
                    onChange={(e) => {
                      setRc(e.target.value);
                      clearField("rc");
                    }}
                    required
                  />
                  {errorFor("rc") ?? <div className="d-hint">Used to verify your business with Paystack.</div>}
                </div>
              </div>
              <div className={`pv-status pv-onb-status${busy && step === "payout" ? " show" : ""}`}>
                <i className="fa-regular fa-spinner fa-spin id-color"></i>
                <div>
                  <b>Creating your Paystack subaccount</b>
                  <span>Verifying your bank details...</span>
                </div>
              </div>
            </div>

            {/* product setup */}
            {products.includes("installments") && (
              <div className={`pv-pane${step === "installments" ? " active" : ""}`}>
                {stepLabel}
                <h3>Set up Installments</h3>
                <p className="mb-4">Choose the payment plans your customers can pick at checkout.</p>
                <InstallmentsSetup value={inst} onChange={onSetupChange(setInst)} invalid={invalid} errors={fieldErrors} />
              </div>
            )}
            {products.includes("affiliates") && (
              <div className={`pv-pane${step === "affiliates" ? " active" : ""}`}>
                {stepLabel}
                <h3>Set up your affiliate program</h3>
                <p className="mb-4">Decide what affiliates earn and how they get paid. PennyVault works out who is owed what; you pay them from your own Paystack account in one click, or from your bank.</p>
                <AffiliatesSetup installments={products.includes("installments")} currency={merchant?.currency ?? form.currency} value={aff} onChange={onSetupChange(setAff)} invalid={invalid} errors={fieldErrors} />
              </div>
            )}
            {products.includes("harjota") && (
              <div className={`pv-pane${step === "harjota" ? " active" : ""}`}>
                {stepLabel}
                <h3>Set up Harjota</h3>
                <p className="mb-4">Tell us where you sell and what you spend on. Every week you get one profit and loss report across all of it.</p>
                <HarjotaSetup value={harj} onChange={onSetupChange(setHarj)} invalid={invalid} errors={fieldErrors} />
              </div>
            )}

            {/* install */}
            <div className={`pv-pane${step === "install" ? " active" : ""}`}>
              <div className="text-center">
                <div className="pv-onb-done"><i className="fa-regular fa-check"></i></div>
                <h3 className="mb-1">You&apos;re all set</h3>
                <p className="mb-4">
                  Paste this script tag before <code className="pv-inline">&lt;/body&gt;</code> on your website. It starts in sandbox mode and powers every PennyVault product you turn on.
                </p>
              </div>
              <CopyCode code={snippet} className="mb-4" />
              <ul className="pvh-onb-products mb-4">
                {products.map((k) => (
                  <li key={k}>
                    <span className="pvh-product-icon"><i className={`fa-regular ${PRODUCTS[k].icon}`}></i></span>
                    <div>
                      <b>{PRODUCTS[k].name}</b>
                      <span>{saved.includes(k) ? summary[k] : PRODUCTS[k].blurb}</span>
                    </div>
                    <em className="pvh-badge live">Ready</em>
                  </li>
                ))}
              </ul>
              <div className="row g-3">
                <div className="col-md-6">
                  <Link className="pv-onb-next" href="/dashboard">
                    <i className="fa-regular fa-house"></i>
                    <div><b>Go to dashboard</b><span>See your products and settings</span></div>
                  </Link>
                </div>
                <div className="col-md-6">
                  <Link className="pv-onb-next" href="/dashboard?mode=sandbox">
                    <i className="fa-regular fa-flask"></i>
                    <div><b>Test in sandbox</b><span>Try a test checkout first</span></div>
                  </Link>
                </div>
              </div>
            </div>

            {step !== "install" && (
              <div className="pv-onb-nav" style={{ display: "flex" }}>
                <button type="button" className="btn-main btn-outline" style={{ visibility: canGoBack ? "visible" : "hidden" }} onClick={() => prev && go(prev)}>
                  Back
                </button>
                <button type="submit" className="btn-main" disabled={busy || !ready}>
                  {nextLabel}
                </button>
              </div>
            )}
          </form>
        </div>
        {!merchant && (
          <p className="text-center mt-4 mb-0">
            Already have an account?{" "}
            <Link href="/login" className="id-color fw-bold">Sign in</Link>
          </p>
        )}
      </div>
    </div>
  );
}
