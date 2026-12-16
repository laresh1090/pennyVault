"use client";

import { useEffect, useState } from "react";
import { api, ApiError, type Merchant } from "@/lib/api";
import { showError, showFieldErrors, type FieldIssue } from "@/lib/alerts";
import { currencySymbol, fromMinor, groupDigits, toMinor } from "@/lib/money";
import {
  AffiliatesSetup,
  affiliatesFromProgram,
  affiliatesPayload,
  validateAffiliates,
  type AffiliateProgram,
  type AffiliatesForm,
} from "@/components/onboarding/product-setup";
import { useDashboard } from "./dashboard-context";

/*
 * Settings → Products → Affiliate program: everything set at onboarding (commission, direct or
 * nested levels, approval, payouts) plus the extras: minimum payout, which click gets the sale,
 * where short links land, the terms on the join page, and pausing the program.
 */

interface Extras {
  minPayout: string;
  attribution: AffiliateProgram["attribution"];
  landingUrl: string;
  terms: string;
  paused: boolean;
}

const extrasFrom = (p: AffiliateProgram): Extras => ({
  minPayout: p.minPayoutKobo === "0" ? "" : groupDigits(fromMinor(p.minPayoutKobo)),
  attribution: p.attribution,
  landingUrl: p.landingUrl ?? "",
  terms: p.terms ?? "",
  paused: p.paused,
});

const LABELS: Record<string, string> = {
  programName: "Program name",
  percent: "Commission",
  fixedNaira: "Commission amount",
  levelRates: "Upline levels",
  levels: "Levels",
  minPayout: "Smallest payout",
  landingUrl: "Where links go",
  terms: "Program terms",
};
const FIELD_FOR: Record<string, string> = { commissionBps: "percent", commissionKobo: "fixedNaira", levelBps: "levelRates", levelKobo: "levelRates", minPayoutKobo: "minPayout" };

export function AffiliatesProgramCard() {
  const { me, setMerchant, toast } = useDashboard();
  const currency = me.merchant.currency;
  const [program, setProgram] = useState<AffiliateProgram | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<AffiliatesForm | null>(null);
  const [extras, setExtras] = useState<Extras | null>(null);
  const [invalid, setInvalid] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api<AffiliateProgram | null>("/v1/merchant/affiliates/program")
      .then((p) => {
        if (!live || !p) return;
        setProgram(p);
        setForm(affiliatesFromProgram(p));
        setExtras(extrasFrom(p));
      })
      .catch((e: ApiError) => live && setLoadError(e.message));
    return () => {
      live = false;
    };
  }, []);

  if (loadError) return <div className="d-card d-card-body fs-14">{loadError}</div>;
  if (!program || !form || !extras) {
    return <div className="d-card d-card-body text-center fs-14"><i className="fa-regular fa-spinner fa-spin id-color me-2"></i>Loading...</div>;
  }

  const setX = <K extends keyof Extras>(k: K, v: Extras[K]) => {
    setExtras((x) => (x ? { ...x, [k]: v } : x));
    setInvalid((i) => ({ ...i, [k]: false }));
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const minPayoutKobo = extras.minPayout.trim() ? toMinor(extras.minPayout) : "0";
    const bad: Record<string, boolean> = {
      ...validateAffiliates(form),
      minPayout: minPayoutKobo === null,
      landingUrl: extras.landingUrl.trim() !== "" && !/^https?:\/\/\S+\.\S+/i.test(extras.landingUrl.trim()),
    };
    setInvalid(bad);
    const issues: FieldIssue[] = Object.entries(bad)
      .filter(([, v]) => v)
      .map(([k]) => ({
        field: k,
        label: LABELS[k] ?? k,
        message:
          k === "levelRates"
            ? "Enter what each upline level earns. All levels together can be up to 50% of the sale."
            : k === "minPayout"
              ? "Enter an amount like 5,000, or leave it empty."
              : k === "landingUrl"
                ? "Enter a full address like https://yourshop.com, or leave it empty."
                : k === "percent"
                  ? "Enter a commission between 0.1% and 50%."
                  : k === "fixedNaira"
                    ? "Enter how much affiliates earn per sale."
                    : "Give your program a name.",
      }));
    if (issues.length) return void showFieldErrors(issues);

    setBusy(true);
    setErrors({});
    try {
      const res = await api<{ settings: AffiliateProgram; merchant: Merchant }>("/v1/merchant/affiliates/program", {
        method: "PUT",
        body: {
          ...affiliatesPayload(form),
          minPayoutKobo: Number(minPayoutKobo),
          attribution: extras.attribution,
          landingUrl: extras.landingUrl.trim() || null,
          terms: extras.terms.trim() || null,
          paused: extras.paused,
        },
      });
      setProgram(res.settings);
      setMerchant(res.merchant);
      toast(extras.paused ? "Saved. Your program is paused." : "Affiliate program saved");
    } catch (err) {
      const ae = err as ApiError;
      const fe = Object.entries(ae.fieldErrors);
      if (!fe.length) return void showError(ae.message);
      const mapped = Object.fromEntries(fe.map(([k, v]) => [FIELD_FOR[k] ?? k, v]));
      setErrors(mapped);
      setInvalid(Object.fromEntries(Object.keys(mapped).map((k) => [k, true])));
      void showFieldErrors(Object.entries(mapped).map(([k, v]) => ({ field: k, label: LABELS[k] ?? k, message: v })));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="d-card d-card-body" noValidate onSubmit={save}>
      <h4 className="mb-1">Affiliate program</h4>
      <p className="fs-14">What affiliates earn, who can join and when they get paid.</p>

      <AffiliatesSetup
        value={form}
        onChange={(f) => {
          setForm(f);
          setInvalid((i) => ({ ...i, programName: false, percent: false, fixedNaira: false, levelRates: false }));
        }}
        invalid={invalid}
        errors={errors}
        currency={currency}
        installments={me.merchant.enabledProducts.includes("installments")}
      />

      <h5 className="d-subhead">More options</h5>
      <div className="row g-3">
        <div className="col-md-6 d-field mb-0" data-field="minPayout">
          <label htmlFor="a-min">Smallest payout <span className="d-optional">optional</span></label>
          <div className={`pv-affix${invalid.minPayout ? " is-invalid" : ""}`}>
            <span>{currencySymbol(currency)}</span>
            <input id="a-min" inputMode="decimal" placeholder="No minimum" value={extras.minPayout} onChange={(e) => setX("minPayout", groupDigits(e.target.value))} />
          </div>
          <div className="d-hint">Smaller balances wait for the next payout day.</div>
        </div>
        <div className="col-md-6 d-field mb-0">
          <label htmlFor="a-attr">When a buyer used more than one affiliate link</label>
          <select id="a-attr" className="d-input" value={extras.attribution} onChange={(e) => setX("attribution", e.target.value as Extras["attribution"])}>
            <option value="LAST_CLICK">The last link they used gets the sale</option>
            <option value="FIRST_CLICK">The first link they used keeps the sale</option>
          </select>
          <div className="d-hint">A coupon code typed at checkout always wins.</div>
        </div>
        <div className="col-12 d-field mb-0" data-field="landingUrl">
          <label htmlFor="a-landing">Where affiliate links go <span className="d-optional">optional</span></label>
          <input id="a-landing" className={`d-input${invalid.landingUrl ? " is-invalid" : ""}`} placeholder="https://yourshop.com" value={extras.landingUrl} onChange={(e) => setX("landingUrl", e.target.value)} />
          <div className="d-hint">The page short links open, for example a sale page. Empty: your website&apos;s home page.</div>
          {errors.landingUrl && <div className="pv-field-error">{errors.landingUrl}</div>}
        </div>
        <div className="col-12 d-field mb-0" data-field="terms">
          <label htmlFor="a-terms">Program terms <span className="d-optional">optional</span></label>
          <textarea id="a-terms" className="d-input" rows={4} maxLength={5000} placeholder="For example: no paid ads on our brand name, no spam, commission is not paid on cancelled orders." value={extras.terms} onChange={(e) => setX("terms", e.target.value)} />
          <div className="d-hint">Shown on your join page. Applicants agree to them.</div>
        </div>
        <div className="col-12">
          <label className="d-check">
            <input type="checkbox" checked={extras.paused} onChange={(e) => setX("paused", e.target.checked)} />
            Pause the program: no new applicants, and new sales are not credited. Links keep working.
          </label>
        </div>
      </div>

      <div className="d-form-actions">
        <button type="submit" className="d-btn primary" disabled={busy}>{busy ? "Saving..." : "Save affiliate program"}</button>
      </div>
    </form>
  );
}
