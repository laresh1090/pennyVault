"use client";

import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { moneyExact } from "@/lib/money";
import { api, ApiError } from "@/lib/api";

/*
 * A pretend Paystack page for development (the API only links here when PAYSTACK_MOCK=true).
 * "Pay" and "Decline card" first tell the API, which records the result the way Paystack would
 * and (for a payment) sends itself a signed charge.success webhook. Then, like Paystack, we go
 * back to the checkout with ?reference=...; "Cancel" goes to the cancel address. Both must be on this site, so it can't be used to
 * send anyone elsewhere.
 */
export default function MockPay() {
  const { ref } = useParams<{ ref: string }>();
  const q = useSearchParams();
  const [framed, setFramed] = useState(false);
  const [busy, setBusy] = useState<"success" | "failed" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const inFrame = window.self !== window.top;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- known only in the browser
    setFramed(inFrame);
    if (inFrame) document.documentElement.classList.add("pv-in-frame");
  }, []);

  const sameSite = (raw: string | null): URL | null => {
    if (!raw || typeof window === "undefined") return null;
    try {
      const u = new URL(raw, window.location.origin);
      return u.origin === window.location.origin ? u : null;
    } catch {
      return null;
    }
  };

  const go = async (outcome: "success" | "failed" | "cancelled") => {
    if (outcome !== "cancelled") {
      const back = sameSite(q.get("back"));
      if (!back) return;
      setBusy(outcome);
      setError(null);
      try {
        await api(`/v1/sandbox/mock-pay/${encodeURIComponent(ref)}`, { body: { outcome } });
      } catch (e) {
        setBusy(null);
        setError((e as ApiError).message);
        return;
      }
      back.searchParams.set("trxref", ref);
      back.searchParams.set("reference", ref);
      window.location.href = back.toString();
    } else {
      const cancel = sameSite(q.get("cancel"));
      if (cancel) window.location.href = cancel.toString();
    }
  };

  const amount = q.get("amount") ?? "0";
  const currency = q.get("currency") ?? "NGN";

  return (
    <div className="pv-co-wrap">
      <div className="pv-co-card pv-mockpay" data-framed={framed || undefined}>
        <div className="pv-co-head">
          <span className="pv-mockpay-logo">
            <i className="fa-regular fa-credit-card"></i>
          </span>
          <div className="pv-co-head-text">
            <b>
              Test payment<em className="pv-co-test">MOCK</em>
            </b>
            <span>No real money moves</span>
          </div>
        </div>
        <div className="pv-co-body">
          <p className="pv-mockpay-email">{q.get("email")}</p>
          <p className="pv-mockpay-amount">{moneyExact(amount, currency)}</p>
          <p className="pv-mockpay-ref">Reference {ref}</p>
          <div className="pv-mockpay-card">
            <span>Card</span>
            <b>4084 0840 8408 4081</b>
            <small>Paystack&apos;s test card. In real mode this page is Paystack&apos;s own.</small>
          </div>
          {error && <p className="pv-co-notice">{error}</p>}
        </div>
        <div className="pv-co-foot">
          <div className="pv-co-actions">
            <button type="button" className="pv-co-back pv-mockpay-cancel" onClick={() => void go("cancelled")} disabled={busy !== null}>
              Cancel
            </button>
            <button type="button" className="pv-co-back pv-mockpay-decline" onClick={() => void go("failed")} disabled={busy !== null} title="Pretend the bank declined the card">
              {busy === "failed" ? <i className="fa-regular fa-spinner fa-spin"></i> : "Decline card"}
            </button>
            <button type="button" className="btn-main pv-co-next-btn" onClick={() => void go("success")} disabled={busy !== null}>
              {busy === "success" ? <i className="fa-regular fa-spinner fa-spin"></i> : `Pay ${moneyExact(amount, currency)}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
