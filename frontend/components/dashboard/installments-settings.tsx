"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api, ApiError, type Agreement, type ApiKeyView, type DefaultAction, type Discovery, type Merchant, type PlanRules, type PriceSource } from "@/lib/api";
import { confirmAction, showError, showFieldErrors, type FieldIssue } from "@/lib/alerts";
import { currencySymbol, fromMinor, groupDigits, toMinor } from "@/lib/money";
import { widgetSnippet } from "@/lib/snippet";
import CopyCode from "@/components/ui/copy-code";
import Modal from "@/components/ui/modal";
import AgreementView from "@/components/checkout/agreement-view";
import { InstallmentsSetup, installmentsFromRules, installmentsPayload, validateInstallments, type InstallmentsForm } from "@/components/onboarding/product-setup";
import { useDashboard } from "./dashboard-context";

/*
 * Settings for Installments:
 *   Products tab     -> InstallmentsRulesCard (plan lengths, rates, fees, release + price limits, payoff, late fee, terms),
 *                       AgreementCard (what buyers agree to)
 *   Integration tab  -> DomainsCard, DiscoveryCard, PriceProtectionCard, KeysCard
 */

function useRules() {
  const [rules, setRules] = useState<PlanRules | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<PlanRules>("/v1/merchant/rules")
      .then((r) => live && setRules(r))
      .catch((e: ApiError) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, []);
  return { rules, setRules, error };
}

const pctText = (bps: number) => (bps ? String(bps / 100) : "");
const toBps = (s: string) => Math.round(Number(s || 0) * 100);
const isPct = (s: string, max: number) => s.trim() === "" || (/^\d+(\.\d{1,2})?$/.test(s.trim()) && Number(s) <= max);

// ==================================================================== plan rules

interface Advanced {
  minPrice: string;
  maxPrice: string;
  payoffPct: string;
  graceDays: string;
  lateFee: string;
  terms: string;
  defaultAction: DefaultAction;
  collectionsEmail: string;
}

const DEFAULT_ACTIONS: { id: DefaultAction; label: string; text: string; icon: string }[] = [
  { id: "KEEP_CHARGING", label: "Keep charging", text: "The plan stays open and the saved card is tried on each due date. Reminders continue.", icon: "fa-rotate" },
  { id: "STOP_CHARGING", label: "Stop charges", text: "No more automatic charges. The buyer can still pay from their link, and you can record payments made to you.", icon: "fa-circle-pause" },
  { id: "COLLECTIONS", label: "Send to collections", text: "Charges stop and we email your collections partner the buyer's details and what is owed.", icon: "fa-handshake" },
  { id: "WRITE_OFF", label: "Write it off", text: "The plan closes and what is unpaid is recorded as a loss. No more charges or reminders.", icon: "fa-ban" },
];

const advancedFrom = (r: PlanRules): Advanced => ({
  minPrice: r.minPriceKobo === "0" ? "" : groupDigits(fromMinor(r.minPriceKobo)),
  maxPrice: r.maxPriceKobo ? groupDigits(fromMinor(r.maxPriceKobo)) : "",
  payoffPct: pctText(r.earlyPayoffDiscountBps),
  graceDays: String(r.graceDays),
  lateFee: r.lateFeeKobo === "0" ? "" : groupDigits(fromMinor(r.lateFeeKobo)),
  terms: r.termsText ?? "",
  defaultAction: r.defaultAction ?? "KEEP_CHARGING",
  collectionsEmail: r.collectionsEmail ?? "",
});

export function InstallmentsRulesCard() {
  const { me, setMerchant, toast } = useDashboard();
  const currency = me.merchant.currency;
  const sym = currencySymbol(currency);
  const { rules, setRules, error } = useRules();
  const [form, setForm] = useState<InstallmentsForm | null>(null);
  const [adv, setAdv] = useState<Advanced | null>(null);
  const [invalid, setInvalid] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);

  // fill the form once the saved rules arrive
  useEffect(() => {
    if (!rules || form) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time copy of loaded data into an editable form
    setForm(installmentsFromRules(rules));
    setAdv(advancedFrom(rules));
  }, [rules, form]);

  if (error) return <div className="d-card d-card-body fs-14">{error}</div>;
  if (!form || !adv || !rules) {
    return <div className="d-card d-card-body text-center fs-14"><i className="fa-regular fa-spinner fa-spin id-color me-2"></i>Loading...</div>;
  }

  const setA = (k: keyof Advanced, v: string) => {
    setAdv((x) => (x ? { ...x, [k]: v } : x));
    setInvalid((i) => ({ ...i, [k]: false }));
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const base = validateInstallments(form);
    const minPriceKobo = adv.minPrice.trim() ? toMinor(adv.minPrice) : "0";
    const maxPriceKobo = adv.maxPrice.trim() ? toMinor(adv.maxPrice) : null;
    const lateFeeKobo = adv.lateFee.trim() ? toMinor(adv.lateFee) : "0";
    const grace = Number(adv.graceDays);
    const bad: Record<string, boolean> = {
      ...base,
      minPrice: minPriceKobo === null,
      maxPrice: (adv.maxPrice.trim() !== "" && (maxPriceKobo === null || maxPriceKobo === "0")) || (minPriceKobo !== null && maxPriceKobo !== null && BigInt(maxPriceKobo) < BigInt(minPriceKobo)),
      payoffPct: !isPct(adv.payoffPct, 50),
      graceDays: !/^\d{1,2}$/.test(adv.graceDays.trim()) || grace > 90,
      lateFee: lateFeeKobo === null,
      collectionsEmail: (adv.defaultAction === "COLLECTIONS" || adv.collectionsEmail.trim() !== "") && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adv.collectionsEmail.trim()),
    };
    if (rules.priceSource === "PAGE_PRICE_WITH_LIMITS" && maxPriceKobo === null) bad.maxPrice = true;
    setInvalid(bad);

    const issues: FieldIssue[] = [];
    if (bad.tenures) issues.push({ field: "tenures", label: "Plan lengths", message: "Pick at least one plan length." });
    if (bad.markup) issues.push({ field: "markup", label: "Price increase", message: "Each price increase must be between 0% and 50%." });
    if (bad.minPrice) issues.push({ field: "r-min", label: "Smallest price", message: "Enter an amount like 50,000, or leave it empty." });
    if (bad.maxPrice)
      issues.push({
        field: "r-max",
        label: "Largest price",
        message:
          rules.priceSource === "PAGE_PRICE_WITH_LIMITS" && maxPriceKobo === null
            ? "Needed because prices can come from your web pages (Settings → Integration)."
            : "Enter an amount above the smallest price, or leave it empty for no limit.",
      });
    if (bad.payoffPct) issues.push({ field: "r-payoff", label: "Early payoff discount", message: "Enter a percentage between 0 and 50." });
    if (bad.graceDays) issues.push({ field: "r-grace", label: "Grace period", message: "Enter a number of days from 0 to 90." });
    if (bad.lateFee) issues.push({ field: "r-late", label: "Late fee", message: "Enter an amount like 2,000, or leave it empty." });
    if (bad.collectionsEmail) issues.push({ field: "r-collections", label: "Collections partner", message: adv.collectionsEmail.trim() ? "Enter a valid email address." : "Needed to send defaulted plans to collections." });
    if (issues.length) return void showFieldErrors(issues);

    setBusy(true);
    try {
      const res = await api<{ settings: PlanRules; merchant: Merchant }>("/v1/merchant/rules", {
        method: "PUT",
        body: {
          ...installmentsPayload(form),
          minPriceKobo,
          maxPriceKobo,
          earlyPayoffDiscountBps: toBps(adv.payoffPct),
          graceDays: grace,
          lateFeeKobo,
          termsText: adv.terms,
          defaultAction: adv.defaultAction,
          collectionsEmail: adv.collectionsEmail.trim() || null,
        },
      });
      setRules(res.settings);
      setMerchant(res.merchant);
      toast("Installments settings saved");
    } catch (err) {
      const e = err as ApiError;
      const fe = Object.entries(e.fieldErrors);
      if (fe.length) void showFieldErrors(fe.map(([k, v]) => ({ field: k === "maxPriceKobo" ? "r-max" : k === "collectionsEmail" ? "r-collections" : k, label: k === "collectionsEmail" ? "Collections partner" : k, message: v })));
      else void showError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="d-card d-card-body" noValidate onSubmit={save}>
      <h4 className="mb-1">Installments</h4>
      <p className="fs-14">What customers see when they choose &quot;Pay in installments&quot;.</p>

      <InstallmentsSetup value={form} onChange={(f) => { setForm(f); setInvalid((i) => ({ ...i, tenures: false, markup: false })); }} invalid={invalid} errors={{}} laterHint={false} />

      <h5 className="d-subhead">Limits and extras</h5>
      <div className="row g-3">
        <div className="col-md-6 d-field mb-0" data-field="r-min">
          <label htmlFor="r-min">Smallest price for installments <span className="d-optional">optional</span></label>
          <div className={`pv-affix${invalid.minPrice ? " is-invalid" : ""}`}>
            <span>{sym}</span>
            <input id="r-min" inputMode="decimal" placeholder="No minimum" value={adv.minPrice} onChange={(e) => setA("minPrice", groupDigits(e.target.value))} />
          </div>
        </div>
        <div className="col-md-6 d-field mb-0" data-field="r-max">
          <label htmlFor="r-max">Largest price for installments <span className="d-optional">{rules.priceSource === "PAGE_PRICE_WITH_LIMITS" ? "required" : "optional"}</span></label>
          <div className={`pv-affix${invalid.maxPrice ? " is-invalid" : ""}`}>
            <span>{sym}</span>
            <input id="r-max" inputMode="decimal" placeholder="No maximum" value={adv.maxPrice} onChange={(e) => setA("maxPrice", groupDigits(e.target.value))} />
          </div>
        </div>
        <div className="col-md-4 d-field mb-0" data-field="r-payoff">
          <label htmlFor="r-payoff">Early payoff discount</label>
          <div className={`pv-affix${invalid.payoffPct ? " is-invalid" : ""}`}>
            <input id="r-payoff" inputMode="decimal" placeholder="0" value={adv.payoffPct} onChange={(e) => setA("payoffPct", e.target.value.replace(/[^0-9.]/g, ""))} />
            <span>%</span>
          </div>
          <div className="d-hint">Off the remaining balance when a customer pays everything early.</div>
        </div>
        <div className="col-md-4 d-field mb-0" data-field="r-grace">
          <label htmlFor="r-grace">Grace period</label>
          <div className={`pv-affix${invalid.graceDays ? " is-invalid" : ""}`}>
            <input id="r-grace" inputMode="numeric" value={adv.graceDays} onChange={(e) => setA("graceDays", e.target.value.replace(/\D/g, "").slice(0, 2))} />
            <span>days</span>
          </div>
          <div className="d-hint">How long a payment can stay overdue before the plan counts as defaulted.</div>
        </div>
        <div className="col-md-4 d-field mb-0" data-field="r-late">
          <label htmlFor="r-late">Late fee <span className="d-optional">optional</span></label>
          <div className={`pv-affix${invalid.lateFee ? " is-invalid" : ""}`}>
            <span>{sym}</span>
            <input id="r-late" inputMode="decimal" placeholder="None" value={adv.lateFee} onChange={(e) => setA("lateFee", groupDigits(e.target.value))} />
          </div>
          <div className="d-hint">Added once to an installment that goes overdue. Shown at checkout.</div>
        </div>
        <div className="col-12 d-field mb-0" data-field="r-terms">
          <label htmlFor="r-terms">Your terms for customers <span className="d-optional">optional</span></label>
          <textarea id="r-terms" className="d-input" rows={3} maxLength={5000} placeholder="e.g. Items are delivered within 3 days of the last payment. Cancellations are refunded minus a 5% fee." value={adv.terms} onChange={(e) => setA("terms", e.target.value)} />
          <div className="d-hint">Added to the buyer agreement as its own section. Buyers must accept it before paying.</div>
        </div>
      </div>

      <h5 className="d-subhead">When a plan defaults</h5>
      <p className="fs-14">A plan defaults when a payment stays unpaid past the grace period. You get an email either way, and you can still change what happens on each plan&apos;s page.</p>
      <div className="d-radio-cards mb-3" role="radiogroup" aria-label="When a plan defaults">
        {DEFAULT_ACTIONS.map((a) => (
          <button key={a.id} type="button" role="radio" aria-checked={adv.defaultAction === a.id} className={adv.defaultAction === a.id ? "active" : undefined} onClick={() => setAdv((x) => (x ? { ...x, defaultAction: a.id } : x))}>
            <i className={`fa-regular ${a.icon}`}></i>
            <span>
              <b>{a.label}</b>
              <small>{a.text}</small>
            </span>
          </button>
        ))}
      </div>
      <div className="d-field mb-0" data-field="r-collections">
        <label htmlFor="r-collections">Collections partner&apos;s email <span className="d-optional">{adv.defaultAction === "COLLECTIONS" ? "required" : "optional"}</span></label>
        <input id="r-collections" type="email" className={`d-input${invalid.collectionsEmail ? " is-invalid" : ""}`} placeholder="recoveries@agency.com" value={adv.collectionsEmail} onChange={(e) => setA("collectionsEmail", e.target.value)} />
        <div className="d-hint">The debt recovery company you work with. They get the buyer&apos;s name, contacts and what is owed. In test mode the email comes to you instead.</div>
      </div>

      <div className="d-form-actions">
        <button type="submit" className="d-btn primary" disabled={busy}>{busy ? "Saving..." : "Save installments settings"}</button>
      </div>
    </form>
  );
}

// ==================================================================== allowed websites

export function DomainsCard() {
  const { me, setMerchant, toast } = useDashboard();
  const [domains, setDomains] = useState<string[]>(me.merchant.allowedDomains ?? []);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);

  const save = async (next: string[], message: string) => {
    setBusy(true);
    try {
      const res = await api<{ domains: string[]; merchant: Merchant }>("/v1/merchant/domains", { method: "PUT", body: { domains: next } });
      setDomains(res.domains);
      setMerchant(res.merchant);
      toast(message);
      return true;
    } catch (err) {
      const e = err as ApiError;
      const details = (e.details ?? {}) as Record<string, string>;
      const firstBad = Object.values(details)[0];
      void showFieldErrors([{ field: "d-new", label: "Website", message: firstBad ?? e.message }]);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    const v = input.trim();
    if (!v) return void showFieldErrors([{ field: "d-new", label: "Website", message: "Enter your website, e.g. shop.com" }]);
    if (await save([...domains, v], "Website added")) setInput("");
  };

  const remove = async (d: string) => {
    const ok = await confirmAction(`Remove ${d}?`, "The installments button stops working on this website straight away.", "Remove website");
    if (ok) await save(domains.filter((x) => x !== d), "Website removed");
  };

  return (
    <div className="d-card d-card-body">
      <h4 className="mb-1">Your websites</h4>
      <p className="fs-14">The installments button only works on these websites, so nobody can use your key on theirs. Add each address customers use (with and without www).</p>
      {domains.length === 0 ? (
        <div className="d-note mb-3"><i className="fa-regular fa-circle-info"></i> No websites yet: the button won&apos;t show anywhere until you add one.</div>
      ) : (
        <ul className="d-domain-list">
          {domains.map((d) => (
            <li key={d}>
              <i className={`fa-regular ${d.startsWith("http://") ? "fa-laptop-code" : "fa-globe"}`}></i>
              <span>{d}</span>
              {d.startsWith("http://") && <span className="d-badge">testing only</span>}
              <button type="button" className="d-icon-btn sm" aria-label={`Remove ${d}`} disabled={busy} onClick={() => void remove(d)}>
                <i className="fa-regular fa-xmark"></i>
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="d-inline-add" noValidate onSubmit={add} data-field="d-new">
        <input id="d-new" className="d-input" placeholder="shop.com" aria-label="Website address" value={input} onChange={(e) => setInput(e.target.value)} disabled={busy || domains.length >= 10} />
        <button type="submit" className="d-btn" disabled={busy || domains.length >= 10}>Add</button>
      </form>
      <div className="d-hint">Testing locally? Add http://localhost:PORT (it only works with your sandbox key).</div>
    </div>
  );
}

// ==================================================================== price protection

const PRICE_SOURCES: { v: PriceSource; title: string; text: string; icon: string; tag?: string }[] = [
  { v: "CATALOG_ONLY", title: "Prices PennyVault checks", text: "From your Products list: read from your website by our server, or added by you. Shoppers can't change them.", icon: "fa-shield-check", tag: "Recommended" },
  { v: "SERVER_SESSION", title: "Only checkouts my server creates", text: "Your server sends each price with your secret key. Safest; needs a developer.", icon: "fa-server" },
  { v: "PAGE_PRICE_WITH_LIMITS", title: "Also prices written on my buttons", text: "For pages we can't read: uses data-price from the button, within your largest price. Shoppers could edit it, so check each new plan before handing over the item.", icon: "fa-triangle-exclamation" },
];

export function PriceProtectionCard() {
  const { toast } = useDashboard();
  const { rules, setRules, error } = useRules();
  const [busy, setBusy] = useState(false);

  const pick = async (v: PriceSource) => {
    if (!rules || v === rules.priceSource) return;
    if (v === "PAGE_PRICE_WITH_LIMITS") {
      const ok = await confirmAction(
        "Allow prices from your web pages?",
        "Anyone can edit a price in their browser. PennyVault limits it to your largest price, but you must check the price on every new plan before releasing the item.",
        "Allow page prices",
      );
      if (!ok) return;
    }
    setBusy(true);
    try {
      const res = await api<{ settings: PlanRules }>("/v1/merchant/rules", { method: "PUT", body: { priceSource: v } });
      setRules(res.settings);
      toast("Price protection updated");
    } catch (err) {
      void showError((err as ApiError).message, "Couldn't change price protection");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="d-card d-card-body">
      <h4 className="mb-1">Price protection</h4>
      <p className="fs-14">Where the installments button gets its price from.</p>
      {error && <p className="fs-14">{error}</p>}
      <div className="d-radio-cards" role="radiogroup" aria-label="Price protection">
        {PRICE_SOURCES.map((o) => (
          <button
            key={o.v}
            type="button"
            role="radio"
            aria-checked={rules?.priceSource === o.v}
            className={rules?.priceSource === o.v ? "active" : undefined}
            disabled={!rules || busy}
            onClick={() => void pick(o.v)}
          >
            <i className={`fa-regular ${o.icon}`}></i>
            <span>
              <b>
                {o.title} {o.tag && <span className="d-badge green ms-1">{o.tag}</span>}
              </b>
              <small>{o.text}</small>
            </span>
          </button>
        ))}
      </div>
      {rules?.priceSource === "PAGE_PRICE_WITH_LIMITS" && (
        <div className="d-hint mt-2">
          Largest price: set in <Link className="d-link" href="/dashboard/settings#products">Settings → Products</Link>.
        </div>
      )}
    </div>
  );
}

// ==================================================================== products found on the website

const DISCOVERY: { v: Discovery; title: string; text: string; icon: string; tag?: string }[] = [
  { v: "REVIEW", title: "Ask me first", text: "Products we find on your website wait in Products → Needs review until you choose to offer them.", icon: "fa-hand", tag: "Recommended" },
  { v: "AUTO", title: "Offer them straight away", text: "Every product we find is offered on installments, within your price limits. Big price drops still wait for you.", icon: "fa-bolt" },
  { v: "OFF", title: "Don't look for products", text: "Only items you add yourself in Products are offered.", icon: "fa-ban" },
];

export function DiscoveryCard() {
  const { toast } = useDashboard();
  const { rules, setRules, error } = useRules();
  const [busy, setBusy] = useState(false);

  const pick = async (v: Discovery) => {
    if (!rules || v === rules.discovery) return;
    setBusy(true);
    try {
      const res = await api<{ settings: PlanRules }>("/v1/merchant/rules", { method: "PUT", body: { discovery: v } });
      setRules(res.settings);
      toast("Saved");
    } catch (err) {
      void showError((err as ApiError).message, "Couldn't save");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="d-card d-card-body">
      <h4 className="mb-1">Products on your website</h4>
      <p className="fs-14">
        The script tag reads each product page your shoppers visit (name, price, picture), and our server checks the price. You don&apos;t type products in twice.
      </p>
      {error && <p className="fs-14">{error}</p>}
      <div className="d-radio-cards" role="radiogroup" aria-label="Products on your website">
        {DISCOVERY.map((o) => (
          <button key={o.v} type="button" role="radio" aria-checked={rules?.discovery === o.v} className={rules?.discovery === o.v ? "active" : undefined} disabled={!rules || busy} onClick={() => void pick(o.v)}>
            <i className={`fa-regular ${o.icon}`}></i>
            <span>
              <b>
                {o.title} {o.tag && <span className="d-badge green ms-1">{o.tag}</span>}
              </b>
              <small>{o.text}</small>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ==================================================================== buyer agreement

export function AgreementCard() {
  const [agreement, setAgreement] = useState<Agreement | null>(null);
  const [loading, setLoading] = useState(false);

  const open = async () => {
    setLoading(true);
    try {
      const res = await api<{ agreement: Agreement }>("/v1/merchant/agreement/preview");
      setAgreement(res.agreement);
    } catch (e) {
      void showError((e as ApiError).message, "Couldn't load the agreement");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="d-card d-card-body mt-3">
      <h4 className="mb-1">Buyer agreement</h4>
      <p className="fs-14">
        Before the first payment, buyers read and accept an installment agreement. PennyVault writes it from the plan they choose and your settings above: what they pay and when,
        automatic payments, late fees, when they get the item, paying early, refunds, and your own terms. We keep a copy of the exact text each buyer accepted.
      </p>
      <ul className="d-plain-list fs-14 mb-3">
        <li><i className="fa-regular fa-circle-check id-color"></i> Says clearly that the plan is with your business, and PennyVault collects the payments</li>
        <li><i className="fa-regular fa-circle-check id-color"></i> Buyers tick a box to accept it and allow automatic payments</li>
        <li><i className="fa-regular fa-circle-check id-color"></i> Updates by itself when you change your settings</li>
      </ul>
      <button type="button" className="d-btn" onClick={() => void open()} disabled={loading}>
        <i className={`fa-regular ${loading ? "fa-spinner fa-spin" : "fa-file-contract"}`}></i> Preview what buyers see
      </button>

      <Modal open={agreement !== null} title="Buyer agreement (preview)" width={720} onClose={() => setAgreement(null)} footer={<button type="button" className="d-btn primary" onClick={() => setAgreement(null)}>Close</button>}>
        {agreement && <AgreementView agreement={agreement} sample />}
      </Modal>
    </div>
  );
}

// ==================================================================== keys + script tag

export function KeysCard() {
  const { me, toast } = useDashboard();
  const [keys, setKeys] = useState<ApiKeyView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<{ publicKey: string; secretKey: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const canRoll = me.user.role === "OWNER" || me.user.role === "ADMIN" || me.user.role === "DEVELOPER";
  // The keys of the mode the dashboard is showing (Test / Live switch in the top bar).
  const mode = me.mode;
  const label = mode === "live" ? "live" : "sandbox";

  useEffect(() => {
    api<ApiKeyView[]>("/v1/merchant/keys")
      .then(setKeys)
      .catch((e: ApiError) => setError(e.message));
  }, []);
  const current = keys?.find((k) => k.mode === mode);
  // Live keys are made by the business after approval (the secret is shown to them once).
  const noLiveKeys = mode === "live" && keys !== null && !current;

  const roll = async () => {
    const ok = noLiveKeys
      ? await confirmAction(
          "Create your live keys?",
          "Live keys take real payments. Put the public key in your website's script tag and keep the secret key on your server only.",
          "Create live keys",
        )
      : await confirmAction(
          `Create new ${label} keys?`,
          `Your current ${label} keys stop working straight away. Update the script tag on your ${mode === "live" ? "website" : "test site"} and any server code that uses the secret key.`,
          "Create new keys",
        );
    if (!ok) return;
    setBusy(true);
    try {
      const res = await api<{ publicKey: string; secretKey: string }>("/v1/merchant/keys/roll", { body: { mode } });
      setKeys(await api<ApiKeyView[]>("/v1/merchant/keys"));
      setRevealed(res);
    } catch (e) {
      void showError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="d-card d-card-body mb-3">
        <h4 className="mb-1">Script tag</h4>
        <p className="fs-14">Paste before <code className="pv-inline">&lt;/body&gt;</code> on your website. It powers every PennyVault product you turn on.</p>
        <CopyCode code={widgetSnippet(current?.publicKey ?? `pk_${mode}_...`)} />
        <Link href="/docs#install" className="d-link fs-14 d-inline-block mt-3">Platform guides <i className="fa-regular fa-arrow-right"></i></Link>
      </div>
      <div className="d-card d-card-body">
        <div className="d-flex align-items-center justify-content-between gap-2 mb-3">
          <h4 className="mb-0">API keys</h4>
          {canRoll && (
            <button type="button" className={`d-btn sm${noLiveKeys ? " primary" : ""}`} onClick={() => void roll()} disabled={busy || keys === null}>
              <i className={`fa-regular ${noLiveKeys ? "fa-key" : "fa-rotate"}`}></i> {noLiveKeys ? "Create live keys" : "New keys"}
            </button>
          )}
        </div>
        {error && <p className="fs-14">{error}</p>}
        {noLiveKeys && <p className="fs-14">Your business is approved. Create live keys to start taking real payments.</p>}
        <div className="d-field">
          <label>Public key ({label})</label>
          <div className="d-key"><span>{current?.publicKey ?? (keys ? "Not created yet" : "Loading...")}</span></div>
        </div>
        <div className="d-field mb-0">
          <label>Secret key ({label})</label>
          <div className="d-key"><span>{current?.secretKeyHint ?? (keys ? "Not created yet" : "Loading...")}</span></div>
          <div className="d-hint"><i className="fa-regular fa-triangle-exclamation me-1" style={{ color: "var(--d-amber)" }}></i>Never put your secret key in website code.</div>
        </div>
      </div>

      <Modal
        open={revealed !== null}
        title={`Your new ${label} keys`}
        onClose={() => {
          setRevealed(null);
          toast("New keys are active");
        }}
        footer={
          <button type="button" className="d-btn primary" onClick={() => { setRevealed(null); toast("New keys are active"); }}>
            I&apos;ve saved my secret key
          </button>
        }
      >
        {revealed && (
          <>
            <div className="d-note warn mb-3"><i className="fa-regular fa-eye"></i> Copy the secret key now. For your safety we only show it once.</div>
            <div className="d-field">
              <label>Public key</label>
              <CopyCode code={revealed.publicKey} />
            </div>
            <div className="d-field mb-0">
              <label>Secret key</label>
              <CopyCode code={revealed.secretKey} />
            </div>
          </>
        )}
      </Modal>
    </>
  );
}
